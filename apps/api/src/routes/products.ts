import {
  addMonths,
  comparePeriods,
  firstPeriod,
  formatCents,
  lastDuePeriod,
  periodOf,
  priceAt,
  pricesFrom,
  samePrices,
  setPriceFrom,
  shareAmountCents,
  validateProductInput,
  validateSharesWithinPrices,
  type Period,
  type PricePoint,
  type ProductDetail,
  type ProductInput,
  type ProductListResponse,
  type PurgeProductRequest,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { first, stmt, type Stmt } from '../d1.ts';
import { badRequest, forbidden, HttpError, notFound, readJson, type Reply, type Router } from '../http.ts';
import { imageReply, readWebp, type ImageRow } from '../images.ts';
import { chargesInsert, detailView, findVisibleProduct, listViews, parsePrices, readSync, type ProductView, type SyncRow } from '../ledger.ts';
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
async function loadOwnedProduct(ctx: Ctx, id: number, userId: number): Promise<ProductRow & { prices: string }> {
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
 * Regla 25: tramos de precio tras el PATCH y mes desde el que cambian (null si no cambian).
 * - Sin `priceFrom`: si el precio es el vigente no se toca nada (tampoco un cambio programado); si no, rige desde el
 *   próximo mes con día de pago pendiente (el siguiente al último ya llegado, con el día de pago antiguo y el nuevo).
 * - Con `priceFrom` (mes en curso = último día de pago llegado, o futuro): el precio rige desde ese mes y sustituye a los
 *   tramos posteriores. Guardar el precio anterior desde el mes de un cambio programado lo cancela (se fusionan tramos).
 */
export function nextPrices(p: ProductRow & { prices: string }, input: ProductInput, now: Date): { prices: PricePoint[]; from: Period | null } {
  const old = parsePrices(p.prices);
  const current = lastDuePeriod(now, p.billing_day);
  let from: Period;
  if (input.priceFrom === undefined) {
    if (input.monthlyCostCents === priceAt(old, current)) return { prices: old, from: null };
    const lastNew = lastDuePeriod(now, input.billingDay);
    from = addMonths(comparePeriods(lastNew, current) > 0 ? lastNew : current, 1);
  } else {
    from = input.priceFrom;
    if (comparePeriods(from, current) < 0) {
      throw new HttpError(400, 'invalid_period', `El precio solo puede cambiar desde ${monthLabel(current)} en adelante.`, 'priceFrom');
    }
  }
  const prices = setPriceFrom(old, from, input.monthlyCostCents);
  return samePrices(old, prices) ? { prices: old, from: null } : { prices, from };
}

/**
 * Escrituras de un PATCH, para un único batch (regla 6: solo se recalculan cargos no pagados del mes en curso,
 * es decir, el del último día de pago ya llegado, y nunca los ajustados a mano de la regla 23). Empieza por los cargos
 * pendientes con los datos de antes del cambio. Cambiar el día de pago no toca cargos existentes: solo afecta a los siguientes.
 */
async function updateStatements(ctx: Ctx, owner: UserRow, p: ProductRow & { prices: string }, input: ProductInput, now: Date): Promise<Stmt[]> {
  // `owner` es quien hace el cambio: el propietario o un admin (regla 19), que firma los avisos.
  const { db } = ctx;
  const current = lastDuePeriod(now, p.billing_day);
  const first = firstPeriod(now, input.billingDay);
  const startNew = comparePeriods(first, p.start_period) > 0 ? first : p.start_period;
  const oldPrices = parsePrices(p.prices);
  const { prices, from: priceFrom } = nextPrices(p, input, now);
  const over = validateSharesWithinPrices(input.shares, pricesFrom(prices, current));
  if (over) throw badRequest(over);

  const synced = await readSync(db, p.owner_id);
  const existing = new Map(synced.filter((s) => s.product_id === p.id).map((s) => [s.user_id, s]));
  const wanted = new Set(input.shares.map((s) => s.userId));
  type ShareLike = { kind: ProductInput['shares'][number]['kind']; value: number };
  const amountOf = (cost: number, s: ShareLike) => shareAmountCents(cost, s.kind, s.value);
  const costNow = priceAt(prices, current);
  const costStart = priceAt(prices, startNew);
  const url = productUrl(p.id);
  const notices: NotificationItem[] = [];
  const started: number[] = [];

  const writes: Stmt[] = [];
  const pending = chargesInsert(db, synced, now);
  if (pending) writes.push(pending);
  writes.push(stmt(db, 'UPDATE products SET name = ?, monthly_cost_cents = ?, billing_day = ?, group_id = ? WHERE id = ?',
    input.name, prices.at(-1)!.monthlyCostCents, input.billingDay, input.groupId, p.id));
  if (priceFrom !== null) {
    writes.push(
      stmt(db, 'DELETE FROM product_prices WHERE product_id = ?', p.id),
      stmt(db, `INSERT INTO product_prices (product_id, from_period, monthly_cost_cents)
                SELECT ?, j.value ->> '$.from', j.value ->> '$.monthlyCostCents' FROM json_each(?) j`, p.id, JSON.stringify(prices)),
    );
  }
  for (const s of input.shares) {
    const row = existing.get(s.userId);
    if (!row || row.end_period !== null) {
      writes.push(row
        // Reactivar: los meses en los que estuvo fuera no se facturan.
        ? stmt(db, 'UPDATE shares SET kind = ?, value = ?, start_period = ?, end_period = NULL WHERE id = ?', s.kind, s.value, startNew, row.id)
        : stmt(db, 'INSERT INTO shares (product_id, user_id, kind, value, start_period) VALUES (?, ?, ?, ?, ?)', p.id, s.userId, s.kind, s.value, startNew));
      started.push(s.userId);
      notices.push({ userId: s.userId, ...addedNotice(owner, p.id, input.name, amountOf(costStart, s), input.billingDay, startNew) });
      continue;
    }
    const settingChanged = row.kind !== s.kind || row.value !== s.value;
    if (settingChanged) writes.push(stmt(db, 'UPDATE shares SET kind = ?, value = ? WHERE id = ?', s.kind, s.value, row.id));
    const before = amountOf(priceAt(oldPrices, current), row);
    const after = amountOf(costNow, s);
    if (settingChanged && before !== after) {
      notices.push({
        userId: s.userId, kind: 'share_changed', url,
        title: `Tu parte de ${input.name} ha cambiado`,
        body: `Ahora pagas ${formatCents(after)} al mes (antes ${formatCents(before)}).`,
      });
    }
    // Regla 25: solo a quien le cambia la parte en el mes del cambio (las fijas no cambian con el precio).
    if (priceFrom !== null) {
      const partBefore = amountOf(priceAt(oldPrices, priceFrom), s);
      const partAfter = amountOf(priceAt(prices, priceFrom), s);
      if (partBefore !== partAfter) {
        notices.push({
          userId: s.userId, kind: 'price_changed', url,
          title: `${input.name} cambia de precio`,
          body: `Desde ${monthLabel(priceFrom)} cuesta ${formatCents(priceAt(prices, priceFrom))} al mes. ` +
            `Tu parte: ${formatCents(partAfter)} (antes ${formatCents(partBefore)}).`,
        });
      }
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
  // Recalcula el cargo no pagado del mes en curso de las shares que siguen (con el precio de ese mes tras el cambio),
  // salvo los ajustados a mano (regla 23).
  if (input.shares.length > 0) {
    writes.push(stmt(
      db,
      `UPDATE charges SET amount_cents = j.value ->> '$.amount'
       FROM json_each(?2) j JOIN shares s ON s.product_id = ?3 AND s.user_id = j.value ->> '$.userId'
       WHERE charges.share_id = s.id AND charges.period = ?1 AND charges.paid_at IS NULL AND charges.adjusted_at IS NULL`,
      current, JSON.stringify(input.shares.map((s) => ({ userId: s.userId, amount: amountOf(costNow, s) }))), p.id,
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
      startNew, JSON.stringify(input.shares.map((s) => ({ userId: s.userId, amount: amountOf(costStart, s) }))), p.id, JSON.stringify(started),
    ));
  }
  writes.push(...compact([notificationsInsert(ctx, owner.id, notices)]));
  return writes;
}

/** Participantes activos de un producto, para avisos (y el propietario si actúa un admin). */
const activeParticipants = (synced: SyncRow[], productId: number) => synced.filter((s) => s.product_id === productId && s.end_period === null);

export function productRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/products', async (ctx) => {
    const user = requireUser(ctx);
    const now = ctx.now();
    const pending = chargesInsert(ctx.db, await readSync(ctx.db, user.id), now);
    const { views, totals } = await listViews(ctx.db, user.id, now, pending ? [pending] : []);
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
    // Al crear no hay cambio de precio: `priceFrom` se ignora y el primer tramo empieza en start_period.
    const [created] = await db.batch(compact([
      stmt(db, 'INSERT INTO products (owner_id, name, monthly_cost_cents, billing_day, group_id, start_period, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        user.id, input.name, input.monthlyCostCents, input.billingDay, input.groupId, period, now.toISOString()),
      stmt(db, `INSERT INTO product_prices (product_id, from_period, monthly_cost_cents) VALUES (${newId}, ?, ?)`, period, input.monthlyCostCents),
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
    return detailReply(await detailView(db, user.id, created!.meta.last_row_id, now, [], ctx.isAdmin), 201);
  });

  router.add('GET', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const now = ctx.now();
    const sync = await readSync(ctx.db, user.id, ctx.isAdmin ? { productId: id! } : {});
    const pending = chargesInsert(ctx.db, sync, now);
    return detailReply(await detailView(ctx.db, user.id, id!, now, pending ? [pending] : [], ctx.isAdmin));
  });

  router.add('PATCH', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at !== null) throw new HttpError(409, 'archived', 'El producto está archivado.');
    const input = await readProductInput(ctx, p.owner_id, p.id);
    const now = ctx.now();
    const writes = await updateStatements(ctx, user, p, input, now);
    return detailReply(await detailView(ctx.db, user.id, p.id, now, writes, ctx.isAdmin));
  });

  router.add('DELETE', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at === null) {
      const { db } = ctx;
      const now = ctx.now();
      const synced = await readSync(db, p.owner_id);
      const month = periodOf(now);
      const participants = activeParticipants(synced, p.id);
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

  /**
   * Regla 24: desarchivar. Vuelve a cobrar desde firstPeriod(hoy) sin cobrar los meses archivados: el start_period de
   * las shares activas pasa a ese mes (la sincronización perezosa solo rellena desde ahí) y el hueco se guarda en
   * product_pauses para que el resumen (regla 26) no lo cuente como coste del propietario.
   */
  router.add('POST', '/api/products/:id/unarchive', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at === null) throw new HttpError(409, 'not_archived', 'El producto no está archivado.');
    const { db } = ctx;
    const now = ctx.now();
    const first = firstPeriod(now, p.billing_day);
    const pauseFrom = periodOf(new Date(p.archived_at));
    const pauseTo = addMonths(first, -1);
    const synced = await readSync(db, p.owner_id);
    const prices = parsePrices(p.prices);
    const cost = priceAt(prices, first);
    const participants = activeParticipants(synced, p.id);
    const writes = compact([
      // Condición en el UPDATE: si otro lo desarchivó entre medias, no se repite nada (las demás sentencias dependen de él).
      stmt(db, 'UPDATE products SET archived_at = NULL WHERE id = ? AND archived_at = ?', p.id, p.archived_at),
      stmt(db, `UPDATE shares SET start_period = ?1 WHERE product_id = ?2 AND end_period IS NULL AND start_period < ?1
                AND EXISTS (SELECT 1 FROM products WHERE id = ?2 AND archived_at IS NULL)`, first, p.id),
      comparePeriods(pauseFrom, pauseTo) <= 0 && stmt(db, `INSERT OR REPLACE INTO product_pauses (product_id, from_period, to_period) VALUES (?, ?, ?)`,
        p.id, pauseFrom, pauseTo),
      notificationsInsert(ctx, user.id, [
        ...participants.map((s) => ({
          userId: s.user_id, kind: 'product_unarchived' as const, url: productUrl(p.id),
          title: `${user.username} ha reactivado ${p.name}`,
          body: `Se vuelve a cobrar desde ${monthLabel(first)}. Tu parte: ${formatCents(shareAmountCents(cost, s.kind, s.value))} al mes.`,
        })),
        {
          userId: p.owner_id, kind: 'product_unarchived', url: productUrl(p.id),
          title: `${user.username} ha reactivado ${p.name}`,
          body: `Un administrador ha reactivado tu producto. Se vuelve a cobrar desde ${monthLabel(first)}.`,
        },
      ]),
    ]);
    const [done] = await db.batch(writes);
    if (done!.meta.changes === 0) throw new HttpError(409, 'not_archived', 'El producto no está archivado.');
    const sync = await readSync(db, user.id, ctx.isAdmin ? { productId: p.id } : {});
    return detailReply(await detailView(db, user.id, p.id, now, compact([chargesInsert(db, sync, now)]), ctx.isAdmin));
  });

  /** Regla 24: borrado definitivo de un archivado sin deuda (cargos no pagados con importe > 0), confirmando el nombre. */
  router.add('POST', '/api/products/:id/purge', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    const body = (await readJson(ctx.req)) as Partial<PurgeProductRequest>;
    if (p.archived_at === null) throw new HttpError(409, 'not_archived', 'Solo se pueden borrar productos archivados.');
    if (body.name !== p.name) throw new HttpError(400, 'name_mismatch', 'Escribe el nombre exacto del producto para confirmarlo.', 'name');
    const debt = `EXISTS (SELECT 1 FROM charges c JOIN shares s ON s.id = c.share_id WHERE s.product_id = ?1 AND c.paid_at IS NULL AND c.amount_cents > 0)`;
    const { db } = ctx;
    // Todo depende del DELETE del producto (misma condición dentro de la transacción). Shares, cargos, tramos de precio,
    // pausas y eventos de pagos se borran en cascada (FK ON DELETE CASCADE); los avisos que apuntan al producto, aquí.
    const [deleted] = await db.batch([
      stmt(db, `DELETE FROM products WHERE id = ?1 AND archived_at IS NOT NULL AND NOT ${debt}`, p.id),
      stmt(db, 'DELETE FROM notifications WHERE url = ?2 AND NOT EXISTS (SELECT 1 FROM products WHERE id = ?1)', p.id, productUrl(p.id)),
    ]);
    if (deleted!.meta.changes === 0) {
      const still = await first<{ archived: number; debt: number }>(db, `SELECT archived_at IS NOT NULL AS archived, ${debt} AS debt FROM products WHERE id = ?1`, p.id);
      if (still && !still.archived) throw new HttpError(409, 'not_archived', 'Solo se pueden borrar productos archivados.');
      if (still?.debt) throw new HttpError(409, 'has_debt', 'Aún hay deuda pendiente en este producto.');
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
    return detailReply(await detailView(ctx.db, user.id, p.id, ctx.now(), [update], ctx.isAdmin));
  });

  router.add('DELETE', '/api/products/:id/image', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    const update = stmt(ctx.db, 'UPDATE products SET image = NULL, image_mime = NULL, image_updated_at = NULL WHERE id = ?', p.id);
    return detailReply(await detailView(ctx.db, user.id, p.id, ctx.now(), [update], ctx.isAdmin));
  });
}
