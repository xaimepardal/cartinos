import {
  addMonths,
  periodOf,
  shareAmountCents,
  validateProductInput,
  type ProductDetail,
  type ProductInput,
  type ProductListResponse,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { all, first, stmt, type Stmt } from '../d1.ts';
import { badRequest, forbidden, HttpError, notFound, readJson, type Reply, type Router } from '../http.ts';
import { imageReply, readWebp, type ImageRow } from '../images.ts';
import { chargesInsert, detailView, findVisibleProduct, listViews, readSync, type ProductView } from '../ledger.ts';
import { nextVersion, type ProductRow } from '../model.ts';

const productNotFound = () => notFound('Producto no encontrado.');

async function readProductInput(ctx: Ctx, ownerId: number): Promise<ProductInput> {
  const result = validateProductInput(await readJson(ctx.req), ownerId);
  if (!result.ok) throw badRequest(result.errors[0]!);
  const ids = result.value.shares.map((s) => s.userId);
  if (ids.length > 0) {
    const found = new Set(
      (await all<{ id: number }>(ctx.db, 'SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))).map((r) => r.id),
    );
    const missing = ids.findIndex((id) => !found.has(id));
    if (missing >= 0) throw new HttpError(400, 'unknown_user', 'El usuario no existe.', `shares[${missing}]`);
  }
  return result.value;
}

/** Producto en el que el usuario puede escribir: 404 si no lo ve, 403 si no es el propietario. */
async function loadOwnedProduct(ctx: Ctx, id: number, userId: number): Promise<ProductRow> {
  const p = await findVisibleProduct(ctx.db, id, userId);
  if (!p) throw productNotFound();
  if (p.owner_id !== userId) throw forbidden('Solo el propietario puede modificar el producto.');
  return p;
}

function detailReply(view: ProductView | null, status = 200): Reply {
  if (!view) throw productNotFound();
  return { status, json: view.detail satisfies ProductDetail };
}

/**
 * Escrituras de un PATCH, para un único batch (regla 6: solo se recalculan cargos no pagados del mes en curso).
 * Empieza por los cargos pendientes calculados con los datos de antes del cambio.
 */
async function updateStatements(ctx: Ctx, p: ProductRow, input: ProductInput, now: Date): Promise<Stmt[]> {
  const { db } = ctx;
  const current = periodOf(now);
  const startNew = current > p.start_period ? current : p.start_period;
  const synced = await readSync(db, p.owner_id);
  const existing = new Map(synced.filter((s) => s.product_id === p.id).map((s) => [s.user_id, s]));
  const wanted = new Set(input.shares.map((s) => s.userId));

  const writes: Stmt[] = [];
  const pending = chargesInsert(db, synced, now);
  if (pending) writes.push(pending);
  writes.push(stmt(db, 'UPDATE products SET name = ?, monthly_cost_cents = ? WHERE id = ?', input.name, input.monthlyCostCents, p.id));
  for (const s of input.shares) {
    const row = existing.get(s.userId);
    if (!row) {
      writes.push(stmt(db, 'INSERT INTO shares (product_id, user_id, kind, value, start_period) VALUES (?, ?, ?, ?, ?)', p.id, s.userId, s.kind, s.value, startNew));
    } else if (row.end_period !== null) {
      // Reactivar: los meses en los que estuvo fuera no se facturan.
      writes.push(stmt(db, 'UPDATE shares SET kind = ?, value = ?, start_period = ?, end_period = NULL WHERE id = ?', s.kind, s.value, startNew, row.id));
    } else if (row.kind !== s.kind || row.value !== s.value) {
      writes.push(stmt(db, 'UPDATE shares SET kind = ?, value = ? WHERE id = ?', s.kind, s.value, row.id));
    }
  }
  for (const row of existing.values()) {
    if (row.end_period !== null || wanted.has(row.user_id)) continue;
    writes.push(
      stmt(db, 'UPDATE shares SET end_period = ? WHERE id = ?', addMonths(current, -1), row.id),
      stmt(db, 'DELETE FROM charges WHERE share_id = ? AND period >= ? AND paid_at IS NULL', row.id, current),
    );
  }
  // Cargo del mes en curso: se crea (shares nuevas o reactivadas) o se recalcula si no está pagado.
  if (input.shares.length > 0) {
    writes.push(stmt(
      db,
      `INSERT INTO charges (share_id, period, amount_cents)
       SELECT s.id, ?1, j.value ->> '$.amount' FROM json_each(?2) j
       JOIN shares s ON s.product_id = ?3 AND s.user_id = j.value ->> '$.userId'
       WHERE s.start_period <= ?1
       ON CONFLICT (share_id, period) DO UPDATE SET amount_cents = excluded.amount_cents WHERE paid_at IS NULL`,
      current,
      JSON.stringify(input.shares.map((s) => ({ userId: s.userId, amount: shareAmountCents(input.monthlyCostCents, s.kind, s.value) }))),
      p.id,
    ));
  }
  return writes;
}

export function productRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/products', async (ctx) => {
    const user = requireUser(ctx);
    const pending = chargesInsert(ctx.db, await readSync(ctx.db, user.id), ctx.now());
    const { views, totals } = await listViews(ctx.db, user.id, pending ? [pending] : []);
    const products = views.filter((v) => v.listed).map((v) => v.summary);
    return { json: { products, totals } satisfies ProductListResponse };
  });

  router.add('POST', '/api/products', async (ctx) => {
    const user = requireUser(ctx);
    const input = await readProductInput(ctx, user.id);
    const { db } = ctx;
    const now = ctx.now();
    const period = periodOf(now);
    const shares = JSON.stringify(input.shares.map((s) => ({ ...s, amount: shareAmountCents(input.monthlyCostCents, s.kind, s.value) })));
    // Dentro del batch (una transacción) el producto recién insertado es el de id máximo.
    const newId = '(SELECT max(id) FROM products)';
    const [created] = await db.batch([
      stmt(db, 'INSERT INTO products (owner_id, name, monthly_cost_cents, start_period, created_at) VALUES (?, ?, ?, ?, ?)',
        user.id, input.name, input.monthlyCostCents, period, now.toISOString()),
      stmt(db, `INSERT INTO shares (product_id, user_id, kind, value, start_period)
                SELECT ${newId}, j.value ->> '$.userId', j.value ->> '$.kind', j.value ->> '$.value', ? FROM json_each(?) j`,
        period, shares),
      stmt(db, `INSERT INTO charges (share_id, period, amount_cents)
                SELECT s.id, ?, j.value ->> '$.amount' FROM json_each(?) j
                JOIN shares s ON s.product_id = ${newId} AND s.user_id = j.value ->> '$.userId'`,
        period, shares),
    ]);
    return detailReply(await detailView(db, user.id, created!.meta.last_row_id), 201);
  });

  router.add('GET', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const pending = chargesInsert(ctx.db, await readSync(ctx.db, user.id), ctx.now());
    return detailReply(await detailView(ctx.db, user.id, id!, pending ? [pending] : []));
  });

  router.add('PATCH', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at !== null) throw new HttpError(409, 'archived', 'El producto está archivado.');
    const input = await readProductInput(ctx, user.id);
    const writes = await updateStatements(ctx, p, input, ctx.now());
    return detailReply(await detailView(ctx.db, user.id, p.id, writes));
  });

  router.add('DELETE', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at === null) {
      const { db } = ctx;
      const now = ctx.now();
      const pending = chargesInsert(db, await readSync(db, user.id), now);
      await db.batch([
        ...(pending ? [pending] : []),
        stmt(db, 'UPDATE products SET archived_at = ? WHERE id = ?', now.toISOString(), p.id),
        // El mes del archivado ya no se factura (billablePeriods).
        stmt(db, 'DELETE FROM charges WHERE period >= ? AND paid_at IS NULL AND share_id IN (SELECT id FROM shares WHERE product_id = ?)',
          periodOf(now), p.id),
      ]);
    }
    return { status: 204 };
  });

  router.add('GET', '/api/products/:id/image', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const row = await first<ImageRow>(
      ctx.db,
      `SELECT image AS data, image_mime AS mime, image_updated_at AS version FROM products p
       WHERE p.id = ?2 AND (p.owner_id = ?1 OR EXISTS (SELECT 1 FROM shares v WHERE v.product_id = p.id AND v.user_id = ?1))`,
      user.id, id!,
    );
    if (!row) throw productNotFound();
    return imageReply(ctx.req, row);
  });

  router.add('PUT', '/api/products/:id/image', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    const data = await readWebp(ctx.req);
    const update = stmt(ctx.db, "UPDATE products SET image = ?, image_mime = 'image/webp', image_updated_at = ? WHERE id = ?",
      data, nextVersion(ctx.now(), p.image_updated_at), p.id);
    return detailReply(await detailView(ctx.db, user.id, p.id, [update]));
  });

  router.add('DELETE', '/api/products/:id/image', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    const update = stmt(ctx.db, 'UPDATE products SET image = NULL, image_mime = NULL, image_updated_at = NULL WHERE id = ?', p.id);
    return detailReply(await detailView(ctx.db, user.id, p.id, [update]));
  });
}
