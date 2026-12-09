import {
  addMonths,
  periodOf,
  shareAmountCents,
  validateProductInput,
  type ProductDetail,
  type ProductInput,
  type ProductListResponse,
  type ShareKind,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { all, get, run, tx, type Db } from '../db.ts';
import { badRequest, forbidden, HttpError, readJson, type Reply, type Router } from '../http.ts';
import { imageReply, readWebp } from '../images.ts';
import { loadVisibleProduct, productView, syncCharges, totalsFor } from '../ledger.ts';
import { findUser, nextVersion, PRODUCT_COLS, type ProductRow } from '../model.ts';

async function readProductInput(ctx: Ctx, ownerId: number): Promise<ProductInput> {
  const result = validateProductInput(await readJson(ctx.req), ownerId);
  if (!result.ok) throw badRequest(result.errors[0]!);
  result.value.shares.forEach((s, i) => {
    if (!findUser(ctx.app.db, s.userId)) throw new HttpError(400, 'unknown_user', 'El usuario no existe.', `shares[${i}]`);
  });
  return result.value;
}

/** Producto en el que el usuario puede escribir: 404 si no lo ve, 403 si no es el propietario. */
function loadOwnedProduct(ctx: Ctx, id: number, userId: number): ProductRow {
  const p = loadVisibleProduct(ctx.app.db, id, userId);
  if (p.owner_id !== userId) throw forbidden('Solo el propietario puede modificar el producto.');
  return p;
}

function detailReply(db: Db, id: number, viewerId: number, status = 200): Reply {
  const p = get<ProductRow>(db, `SELECT ${PRODUCT_COLS} FROM products WHERE id = ?`, id)!;
  const json: ProductDetail = productView(db, p, viewerId).detail;
  return { status, json };
}

/** Reemplaza nombre, coste y shares (regla 6: solo se recalculan cargos no pagados del mes en curso). */
function updateProduct(db: Db, p: ProductRow, input: ProductInput, now: Date): void {
  const current = periodOf(now);
  const startNew = current > p.start_period ? current : p.start_period;
  tx(db, () => {
    syncCharges(db, now);
    run(db, 'UPDATE products SET name = ?, monthly_cost_cents = ? WHERE id = ?', input.name, input.monthlyCostCents, p.id);
    const existing = new Map(
      all<{ id: number; user_id: number; kind: ShareKind; value: number; end_period: string | null }>(
        db, 'SELECT id, user_id, kind, value, end_period FROM shares WHERE product_id = ?', p.id,
      ).map((s) => [s.user_id, s]),
    );
    const wanted = new Set(input.shares.map((s) => s.userId));
    for (const s of input.shares) {
      const row = existing.get(s.userId);
      if (!row) {
        run(db, 'INSERT INTO shares (product_id, user_id, kind, value, start_period) VALUES (?, ?, ?, ?, ?)', p.id, s.userId, s.kind, s.value, startNew);
      } else if (row.end_period !== null) {
        // Reactivar: los meses en los que estuvo fuera no se facturan.
        run(db, 'UPDATE shares SET kind = ?, value = ?, start_period = ?, end_period = NULL WHERE id = ?', s.kind, s.value, startNew, row.id);
      } else if (row.kind !== s.kind || row.value !== s.value) {
        run(db, 'UPDATE shares SET kind = ?, value = ? WHERE id = ?', s.kind, s.value, row.id);
      }
    }
    for (const row of existing.values()) {
      if (row.end_period !== null || wanted.has(row.user_id)) continue;
      run(db, 'UPDATE shares SET end_period = ? WHERE id = ?', addMonths(current, -1), row.id);
      run(db, 'DELETE FROM charges WHERE share_id = ? AND period >= ? AND paid_at IS NULL', row.id, current);
    }
    for (const s of input.shares) {
      run(
        db,
        `UPDATE charges SET amount_cents = ? WHERE period = ? AND paid_at IS NULL
         AND share_id = (SELECT id FROM shares WHERE product_id = ? AND user_id = ?)`,
        shareAmountCents(input.monthlyCostCents, s.kind, s.value), current, p.id, s.userId,
      );
    }
    syncCharges(db, now);
  });
}

export function productRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/products', (ctx) => {
    const user = requireUser(ctx);
    const { db } = ctx.app;
    syncCharges(db, ctx.app.now());
    const rows = all<ProductRow>(
      db,
      `SELECT ${PRODUCT_COLS} FROM products
       WHERE owner_id = ? OR id IN (SELECT product_id FROM shares WHERE user_id = ?)
       ORDER BY name COLLATE NOCASE, id`,
      user.id, user.id,
    );
    const products = rows.map((p) => productView(db, p, user.id)).filter((v) => v.listed).map((v) => v.summary);
    return { json: { products, totals: totalsFor(db, user.id) } satisfies ProductListResponse };
  });

  router.add('POST', '/api/products', async (ctx) => {
    const user = requireUser(ctx);
    const input = await readProductInput(ctx, user.id);
    const { db } = ctx.app;
    const now = ctx.app.now();
    const period = periodOf(now);
    const id = tx(db, () => {
      const { lastId } = run(
        db, 'INSERT INTO products (owner_id, name, monthly_cost_cents, start_period, created_at) VALUES (?, ?, ?, ?, ?)',
        user.id, input.name, input.monthlyCostCents, period, now.toISOString(),
      );
      for (const s of input.shares) {
        run(db, 'INSERT INTO shares (product_id, user_id, kind, value, start_period) VALUES (?, ?, ?, ?, ?)', lastId, s.userId, s.kind, s.value, period);
      }
      syncCharges(db, now);
      return lastId;
    });
    return detailReply(db, id, user.id, 201);
  });

  router.add('GET', '/api/products/:id', (ctx, { id }) => {
    const user = requireUser(ctx);
    syncCharges(ctx.app.db, ctx.app.now());
    loadVisibleProduct(ctx.app.db, id!, user.id);
    return detailReply(ctx.app.db, id!, user.id);
  });

  router.add('PATCH', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at !== null) throw new HttpError(409, 'archived', 'El producto está archivado.');
    const input = await readProductInput(ctx, user.id);
    updateProduct(ctx.app.db, p, input, ctx.app.now());
    return detailReply(ctx.app.db, p.id, user.id);
  });

  router.add('DELETE', '/api/products/:id', (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = loadOwnedProduct(ctx, id!, user.id);
    const { db } = ctx.app;
    const now = ctx.app.now();
    if (p.archived_at === null) {
      tx(db, () => {
        syncCharges(db, now);
        run(db, 'UPDATE products SET archived_at = ? WHERE id = ?', now.toISOString(), p.id);
        // El mes del archivado ya no se factura (billablePeriods).
        run(
          db, 'DELETE FROM charges WHERE period >= ? AND paid_at IS NULL AND share_id IN (SELECT id FROM shares WHERE product_id = ?)',
          periodOf(now), p.id,
        );
      });
    }
    return { status: 204 };
  });

  router.add('GET', '/api/products/:id/image', (ctx, { id }) => {
    const user = requireUser(ctx);
    loadVisibleProduct(ctx.app.db, id!, user.id);
    const row = get<{ data: Uint8Array | null; mime: string | null; version: string | null }>(
      ctx.app.db, 'SELECT image AS data, image_mime AS mime, image_updated_at AS version FROM products WHERE id = ?', id!,
    );
    return imageReply(ctx.req, row);
  });

  router.add('PUT', '/api/products/:id/image', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = loadOwnedProduct(ctx, id!, user.id);
    const data = await readWebp(ctx.req);
    run(
      ctx.app.db, "UPDATE products SET image = ?, image_mime = 'image/webp', image_updated_at = ? WHERE id = ?",
      data, nextVersion(ctx.app.now(), p.image_updated_at), p.id,
    );
    return detailReply(ctx.app.db, p.id, user.id);
  });

  router.add('DELETE', '/api/products/:id/image', (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = loadOwnedProduct(ctx, id!, user.id);
    run(ctx.app.db, 'UPDATE products SET image = NULL, image_mime = NULL, image_updated_at = NULL WHERE id = ?', p.id);
    return detailReply(ctx.app.db, p.id, user.id);
  });
}
