import {
  addMonths,
  comparePeriods,
  firstPeriod,
  formatCents,
  lastDuePeriod,
  periodOf,
  shareAmountCents,
  validateProductInput,
  type ProductDetail,
  type ProductInput,
  type ProductListResponse,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { first, stmt, type Stmt } from '../d1.ts';
import { badRequest, forbidden, HttpError, notFound, readJson, type Reply, type Router } from '../http.ts';
import { imageReply, readWebp, type ImageRow } from '../images.ts';
import { chargesInsert, detailView, findVisibleProduct, listViews, readSync, type ProductView } from '../ledger.ts';
import { nextVersion, type ProductRow, type UserRow } from '../model.ts';
import { compact, monthLabel, notificationsInsert, productUrl, type NotificationItem } from '../notify.ts';

const productNotFound = () => notFound('Producto no encontrado.');

/**
 * Valida el cuerpo con las reglas del propietario `ownerId` (también cuando edita un admin: regla 2 y 11 intactas).
 * Los usuarios desactivados no pueden entrar como participantes nuevos; los que ya lo son (`productId`) se mantienen.
 */
async function readProductInput(ctx: Ctx, ownerId: number, productId = 0): Promise<ProductInput> {
  const result = validateProductInput(await readJson(ctx.req), ownerId);
  if (!result.ok) throw badRequest(result.errors[0]!);
  const { value } = result;
  const ids = value.shares.map((s) => s.userId);
  if (ids.length === 0 && value.groupId === null) return value;
  // Usuarios y pertenencia al grupo en una sola consulta.
  const [users, member] = await ctx.db.batch([
    stmt(ctx.db, `SELECT id, disabled_at IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM shares WHERE product_id = ?2 AND user_id = users.id AND end_period IS NULL) AS blocked
                  FROM users WHERE id IN (SELECT value FROM json_each(?1))`, JSON.stringify(ids), productId),
    stmt(ctx.db, 'SELECT 1 AS ok FROM group_members WHERE group_id = ? AND user_id = ?', value.groupId ?? 0, ownerId),
  ]);
  const rows = users!.results as { id: number; blocked: number }[];
  const found = new Set(rows.map((r) => r.id));
  const missing = ids.findIndex((id) => !found.has(id));
  if (missing >= 0) throw new HttpError(400, 'unknown_user', 'El usuario no existe.', `shares[${missing}]`);
  const blocked = ids.findIndex((id) => rows.some((r) => r.id === id && r.blocked));
  if (blocked >= 0) throw new HttpError(400, 'user_disabled', 'Ese usuario está desactivado.', `shares[${blocked}]`);
  if (value.groupId !== null && member!.results.length === 0) {
    throw new HttpError(400, 'invalid_group', 'No eres miembro de ese grupo.', 'groupId');
  }
  return value;
}

/** Producto en el que el usuario puede escribir: 404 si no lo ve, 403 si no es el propietario (el admin siempre puede). */
async function loadOwnedProduct(ctx: Ctx, id: number, userId: number): Promise<ProductRow> {
  const p = await findVisibleProduct(ctx.db, id, userId, ctx.isAdmin);
  if (!p) throw productNotFound();
  if (p.owner_id !== userId && !ctx.isAdmin) throw forbidden('Solo el propietario puede modificar el producto.');
  return p;
}

function detailReply(view: ProductView | null, status = 200): Reply {
  if (!view) throw productNotFound();
  return { status, json: view.detail satisfies ProductDetail };
}

function addedNotice(owner: Pick<UserRow, 'username'>, productId: number, name: string, amount: number, billingDay: number, start: string): Omit<NotificationItem, 'userId'> {
  return {
    kind: 'share_added',
    title: `${owner.username} te ha añadido a ${name}`,
    body: `Tu parte es ${formatCents(amount)} al mes y se paga el día ${billingDay}. Primer cargo: ${monthLabel(start)}.`,
    url: productUrl(productId),
  };
}

/**
 * Escrituras de un PATCH, para un único batch (regla 6: solo se recalculan cargos no pagados del mes en curso,
 * es decir, el del último día de pago ya llegado). Empieza por los cargos pendientes con los datos de antes del cambio.
 * Cambiar el día de pago no toca cargos existentes: solo afecta a los siguientes.
 */
async function updateStatements(ctx: Ctx, owner: UserRow, p: ProductRow, input: ProductInput, now: Date): Promise<Stmt[]> {
  // `owner` es quien hace el cambio: el propietario o un admin (regla 19), que firma los avisos.
  const { db } = ctx;
  const current = lastDuePeriod(now, p.billing_day);
  const first = firstPeriod(now, input.billingDay);
  const startNew = comparePeriods(first, p.start_period) > 0 ? first : p.start_period;
  const synced = await readSync(db, p.owner_id);
  const existing = new Map(synced.filter((s) => s.product_id === p.id).map((s) => [s.user_id, s]));
  const wanted = new Set(input.shares.map((s) => s.userId));
  const amountOf = (cost: number, s: { kind: ProductInput['shares'][number]['kind']; value: number }) => shareAmountCents(cost, s.kind, s.value);
  const url = productUrl(p.id);
  const notices: NotificationItem[] = [];
  const started: number[] = [];

  const writes: Stmt[] = [];
  const pending = chargesInsert(db, synced, now);
  if (pending) writes.push(pending);
  writes.push(stmt(db, 'UPDATE products SET name = ?, monthly_cost_cents = ?, billing_day = ?, group_id = ? WHERE id = ?',
    input.name, input.monthlyCostCents, input.billingDay, input.groupId, p.id));
  for (const s of input.shares) {
    const row = existing.get(s.userId);
    const amount = amountOf(input.monthlyCostCents, s);
    if (!row || row.end_period !== null) {
      writes.push(row
        // Reactivar: los meses en los que estuvo fuera no se facturan.
        ? stmt(db, 'UPDATE shares SET kind = ?, value = ?, start_period = ?, end_period = NULL WHERE id = ?', s.kind, s.value, startNew, row.id)
        : stmt(db, 'INSERT INTO shares (product_id, user_id, kind, value, start_period) VALUES (?, ?, ?, ?, ?)', p.id, s.userId, s.kind, s.value, startNew));
      started.push(s.userId);
      notices.push({ userId: s.userId, ...addedNotice(owner, p.id, input.name, amount, input.billingDay, startNew) });
      continue;
    }
    if (row.kind !== s.kind || row.value !== s.value) {
      writes.push(stmt(db, 'UPDATE shares SET kind = ?, value = ? WHERE id = ?', s.kind, s.value, row.id));
    }
    const before = amountOf(p.monthly_cost_cents, row);
    if (p.monthly_cost_cents !== input.monthlyCostCents) {
      notices.push({
        userId: s.userId, kind: 'share_changed', url,
        title: `${input.name} cambia de precio`,
        body: `Pasa de ${formatCents(p.monthly_cost_cents)} a ${formatCents(input.monthlyCostCents)} al mes. ` +
          (before === amount ? `Tu parte sigue siendo ${formatCents(amount)}.` : `Tu parte: ${formatCents(amount)} (antes ${formatCents(before)}).`),
      });
    } else if (before !== amount) {
      notices.push({
        userId: s.userId, kind: 'share_changed', url,
        title: `Tu parte de ${input.name} ha cambiado`,
        body: `Ahora pagas ${formatCents(amount)} al mes (antes ${formatCents(before)}).`,
      });
    }
  }
  for (const row of existing.values()) {
    if (row.end_period !== null || wanted.has(row.user_id)) continue;
    writes.push(
      stmt(db, 'UPDATE shares SET end_period = ? WHERE id = ?', addMonths(current, -1), row.id),
      stmt(db, 'DELETE FROM charges WHERE share_id = ? AND period >= ? AND paid_at IS NULL', row.id, current),
    );
    notices.push({
      userId: row.user_id, kind: 'share_removed', url,
      title: `${owner.username} te ha quitado de ${input.name}`,
      body: `Ya no se te cobrará a partir de ${monthLabel(current)}.`,
    });
  }
  if (owner.id !== p.owner_id) {
    notices.push({
      userId: p.owner_id, kind: 'share_changed', url,
      title: `${owner.username} ha modificado ${input.name}`,
      body: 'Un administrador ha cambiado tu producto. Revisa el precio y las partes.',
    });
  }
  const amounts = JSON.stringify(input.shares.map((s) => ({ userId: s.userId, amount: amountOf(input.monthlyCostCents, s) })));
  // Recalcula el cargo no pagado del mes en curso de las shares que siguen.
  if (input.shares.length > 0) {
    writes.push(stmt(
      db,
      `UPDATE charges SET amount_cents = j.value ->> '$.amount'
       FROM json_each(?2) j JOIN shares s ON s.product_id = ?3 AND s.user_id = j.value ->> '$.userId'
       WHERE charges.share_id = s.id AND charges.period = ?1 AND charges.paid_at IS NULL`,
      current, amounts, p.id,
    ));
  }
  // Shares nuevas o reactivadas: si hoy es su día de pago, el primer cargo ya toca.
  if (started.length > 0 && comparePeriods(lastDuePeriod(now, input.billingDay), startNew) >= 0) {
    writes.push(stmt(
      db,
      `INSERT OR IGNORE INTO charges (share_id, period, amount_cents)
       SELECT s.id, ?1, j.value ->> '$.amount' FROM json_each(?2) j
       JOIN shares s ON s.product_id = ?3 AND s.user_id = j.value ->> '$.userId'
       WHERE s.user_id IN (SELECT value FROM json_each(?4))`,
      startNew, amounts, p.id, JSON.stringify(started),
    ));
  }
  writes.push(...compact([notificationsInsert(ctx, owner.id, notices)]));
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
    const period = firstPeriod(now, input.billingDay);
    const amounts = input.shares.map((s) => ({ ...s, amount: shareAmountCents(input.monthlyCostCents, s.kind, s.value) }));
    const shares = JSON.stringify(amounts);
    // Dentro del batch (una transacción) el producto recién insertado es el de id máximo.
    const newId = '(SELECT max(id) FROM products)';
    // Solo hay cargo inmediato si hoy es el día de pago (firstPeriod = lastDuePeriod).
    const dueNow = comparePeriods(lastDuePeriod(now, input.billingDay), period) >= 0;
    const [created] = await db.batch(compact([
      stmt(db, 'INSERT INTO products (owner_id, name, monthly_cost_cents, billing_day, group_id, start_period, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        user.id, input.name, input.monthlyCostCents, input.billingDay, input.groupId, period, now.toISOString()),
      stmt(db, `INSERT INTO shares (product_id, user_id, kind, value, start_period)
                SELECT ${newId}, j.value ->> '$.userId', j.value ->> '$.kind', j.value ->> '$.value', ? FROM json_each(?) j`,
        period, shares),
      dueNow && stmt(db, `INSERT INTO charges (share_id, period, amount_cents)
                SELECT s.id, ?, j.value ->> '$.amount' FROM json_each(?) j
                JOIN shares s ON s.product_id = ${newId} AND s.user_id = j.value ->> '$.userId'`,
        period, shares),
      notificationsInsert(
        ctx, user.id,
        amounts.map((s) => ({ userId: s.userId, ...addedNotice(user, 0, input.name, s.amount, input.billingDay, period) })),
        { urlSql: `'/product?id=' || ${newId}` },
      ),
    ]));
    return detailReply(await detailView(db, user.id, created!.meta.last_row_id, [], ctx.isAdmin), 201);
  });

  router.add('GET', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const sync = await readSync(ctx.db, user.id, ctx.isAdmin ? { productId: id! } : {});
    const pending = chargesInsert(ctx.db, sync, ctx.now());
    return detailReply(await detailView(ctx.db, user.id, id!, pending ? [pending] : [], ctx.isAdmin));
  });

  router.add('PATCH', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at !== null) throw new HttpError(409, 'archived', 'El producto está archivado.');
    const input = await readProductInput(ctx, p.owner_id, p.id);
    const writes = await updateStatements(ctx, user, p, input, ctx.now());
    return detailReply(await detailView(ctx.db, user.id, p.id, writes, ctx.isAdmin));
  });

  router.add('DELETE', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at === null) {
      const { db } = ctx;
      const now = ctx.now();
      const synced = await readSync(db, p.owner_id);
      const month = periodOf(now);
      const participants = synced.filter((s) => s.product_id === p.id && s.end_period === null);
      await db.batch(compact([
        chargesInsert(db, synced, now),
        stmt(db, 'UPDATE products SET archived_at = ? WHERE id = ?', now.toISOString(), p.id),
        // El mes del archivado ya no se factura (billablePeriods).
        stmt(db, 'DELETE FROM charges WHERE period >= ? AND paid_at IS NULL AND share_id IN (SELECT id FROM shares WHERE product_id = ?)',
          month, p.id),
        notificationsInsert(ctx, user.id, [...participants.map((s) => s.user_id), p.owner_id].map((userId) => ({
          userId, kind: 'product_archived', url: productUrl(p.id),
          title: `${user.username} ha archivado ${p.name}`,
          body: `No se generarán más cargos desde ${monthLabel(month)}.`,
        }))),
      ]));
    }
    return { status: 204 };
  });

  router.add('GET', '/api/products/:id/image', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const row = await first<ImageRow>(
      ctx.db,
      `SELECT image AS data, image_mime AS mime, image_updated_at AS version FROM products p
       WHERE p.id = ?2 AND (?3 OR p.owner_id = ?1 OR EXISTS (SELECT 1 FROM shares v WHERE v.product_id = p.id AND v.user_id = ?1))`,
      user.id, id!, ctx.isAdmin ? 1 : 0,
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
    return detailReply(await detailView(ctx.db, user.id, p.id, [update], ctx.isAdmin));
  });

  router.add('DELETE', '/api/products/:id/image', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    const update = stmt(ctx.db, 'UPDATE products SET image = NULL, image_mime = NULL, image_updated_at = NULL WHERE id = ?', p.id);
    return detailReply(await detailView(ctx.db, user.id, p.id, [update], ctx.isAdmin));
  });
}
