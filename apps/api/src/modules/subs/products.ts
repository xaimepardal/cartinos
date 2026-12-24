import { type Text, sentences, monthText, moneyText, addMonths, comparePeriods, normalizeUsername, periodOf, type Period } from '@colegas/shared';
import {
  firstPeriod,
  lastDuePeriod,
  priceAt,
  pricesFrom,
  samePrices,
  setPriceFrom,
  shareAmountCents,
  validateProductInput,
  validateSharesWithinPrices,
  type PricePoint,
  type ProductDetail,
  type ProductInput,
  type ProductListResponse,
  type PurgeProductRequest,
  type ShareKind,
} from '@colegas/shared/subs';
import { requireUser, type Ctx } from '../../core/context.ts';
import { all, first, stmt, type Stmt } from '../../core/d1.ts';
import { badRequest, forbidden, HttpError, notFound, readJson, type Reply, type Router } from '../../core/http.ts';
import { imageReply, readWebp, WEBP, type ImageRow } from '../../core/images.ts';
import { requireStorage } from '../../core/storage.ts';
import {
  creditApply,
  creditSql,
  detailView,
  dueParams,
  dueSql,
  findVisibleProduct,
  isProductAdmin,
  listViews,
  type LoadedProduct,
  type ProductRow,
  parsePrices,
  readSync,
  refundAheadStatements,
  repriceStatements,
  syncWrites,
  type ProductView,
  type SyncRow,
} from './ledger.ts';
import { nextVersion, type UserRow } from '../../core/model.ts';
import { compact, notificationsInsert, type NotificationItem } from '../../core/notify.ts';
import { productUrl } from './urls.ts';
import { blockedSql, INVITATIONS_URL, invitationsDelete, notInvitable } from '../../core/invitations.ts';
import { msg } from './i18n.ts';

const productNotFound = () => notFound(msg('Produto non atopado.'));

/**
 * Valida el cuerpo con las reglas del propietario `ownerId` (también cuando edita un admin: regla 2 intacta).
 * A quien aún no participa ni está invitado en `productId` se le invita: hace falta su nombre exacto (regla 35; con el id
 * solo se podría recorrer a todos los usuarios) y que admita invitaciones.
 */
async function readProductInput(ctx: Ctx, ownerId: number, productId = 0): Promise<ProductInput> {
  const result = validateProductInput(await readJson(ctx.req), ownerId);
  if (!result.ok) throw badRequest(result.errors[0]!);
  const { value } = result;
  const ids = value.shares.map((s) => s.userId);
  if (ids.length === 0) return value;
  const rows = (await ctx.db.prepare(
    `SELECT id, username, disabled_at IS NULL AND hidden = 0 AND NOT ${blockedSql('?3')} AS open,
       EXISTS (SELECT 1 FROM shares WHERE product_id = ?2 AND user_id = users.id AND end_period IS NULL)
         OR EXISTS (SELECT 1 FROM invitations WHERE kind = 'product' AND target_id = ?2 AND user_id = users.id) AS known
     FROM users WHERE id IN (SELECT value FROM json_each(?1))`,
  ).bind(JSON.stringify(ids), productId, ctx.user!.id).all<{ id: number; username: string; open: number; known: number }>()).results;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const missing = value.shares.findIndex((s) => {
    const u = byId.get(s.userId);
    return !u || !(u.known || (u.open && s.username !== undefined && normalizeUsername(s.username) === u.username));
  });
  if (missing >= 0) throw notInvitable(`shares[${missing}]`);
  return value;
}

/** Producto que el usuario administra (regla 36; el admin de la app, todos): 404 si no lo ve, 403 si no lo administra. */
async function loadOwnedProduct(ctx: Ctx, id: number, userId: number): Promise<LoadedProduct> {
  const p = await findVisibleProduct(ctx.db, id, userId, ctx.isAdmin);
  if (!p) throw productNotFound();
  if (!ctx.isAdmin && !isProductAdmin(p, userId)) throw forbidden(msg('Só un administrador da subscrición pode modificala.'));
  return p;
}

function detailReply(view: ProductView | null, status = 200): Reply {
  if (!view) throw productNotFound();
  return { status, json: view.detail satisfies ProductDetail };
}

type NewInvite = { userId: number; kind: ShareKind; value: number; amount: number };
/** Invitaciones a un producto con su aviso (regla 35). `idSql`: id del producto, también recién insertado en el batch. */
function inviteStatements(ctx: Ctx, actor: UserRow, idSql: string, name: string, billingDay: number, invites: NewInvite[]): Stmt[] {
  if (invites.length === 0) return [];
  return compact([
    stmt(ctx.db, `INSERT INTO invitations (user_id, invited_by, kind, target_id, data, created_at)
      SELECT j.value ->> '$.userId', ?1, 'product', ${idSql}, json_object('kind', j.value ->> '$.kind', 'value', j.value ->> '$.value'), ?2 FROM json_each(?3) j`,
      actor.id, ctx.now().toISOString(), JSON.stringify(invites)),
    notificationsInsert(ctx, actor.id, invites.map((i) => ({
      userId: i.userId, kind: 'invitation', title: msg('{user} invítate a {name}', { user: actor.username, name }), url: INVITATIONS_URL,
      body: msg('A túa parte sería {amount} ao mes, a pagar o día {day}. Acepta ou rexeita a invitación en Avisos.', { amount: moneyText(i.amount), day: billingDay }),
    }))),
  ]);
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
      throw new HttpError(400, 'invalid_period', msg('O prezo só pode cambiar dende {month} en diante.', { month: monthText(current) }), 'priceFrom');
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
  // `owner` es quien hace el cambio: el propietario o un admin (reglas 19 y 36), que firma los avisos.
  const { db } = ctx;
  const current = lastDuePeriod(now, p.billing_day);
  const first = firstPeriod(now, input.billingDay);
  const startNew = comparePeriods(first, p.start_period) > 0 ? first : p.start_period;
  const oldPrices = parsePrices(p.prices);
  const { prices, from: priceFrom } = nextPrices(p, input, now);
  const over = validateSharesWithinPrices(input.shares, pricesFrom(prices, current));
  if (over) throw badRequest(over);

  const synced = await readSync(db, p.owner_id, now);
  const existing = new Map(synced.filter((s) => s.product_id === p.id).map((s) => [s.user_id, s]));
  // Regla 31: meses futuros pagados por adelantado (todos tienen cargo pagado), para recalcularlos con el precio o la
  // parte nuevos conservando lo pagado.
  const ahead = (await db.prepare(
    `SELECT c.share_id, c.period, c.amount_cents, c.paid_cents FROM charges c JOIN shares s ON s.id = c.share_id
     WHERE s.product_id = ? AND c.period > ? AND c.adjusted_at IS NULL ORDER BY c.period`,
  ).bind(p.id, current).all<{ share_id: number; period: string; amount_cents: number; paid_cents: number }>()).results;
  const aheadOf = Map.groupBy(ahead, (c) => c.share_id);
  const wanted = new Set(input.shares.map((s) => s.userId));
  type ShareLike = { kind: ProductInput['shares'][number]['kind']; value: number };
  const amountOf = (cost: number, s: ShareLike) => shareAmountCents(cost, s.kind, s.value);
  const costNow = priceAt(prices, current);
  const costNowOf = (s: ShareLike) => shareAmountCents(costNow, s.kind, s.value);
  const costStart = priceAt(prices, startNew);
  const url = productUrl(p.id);
  const notices: NotificationItem[] = [];
  // Regla 35: invitaciones sin responder; cambiarles la parte o el importe es invitar de nuevo (se acepta lo que se vio).
  const pending = new Map((await db.prepare("SELECT id, user_id, data ->> '$.kind' AS kind, data ->> '$.value' AS value FROM invitations WHERE kind = 'product' AND target_id = ?")
    .bind(p.id).all<{ id: number; user_id: number; kind: ShareKind; value: number }>()).results.map((i) => [i.user_id, i]));
  const invites: NewInvite[] = [];
  const dropped = [...pending.values()].filter((i) => !wanted.has(i.user_id)).map((i) => i.id);

  const writes: Stmt[] = [...syncWrites(db, synced, now)];
  const repriced: { s: number; p: Period; a: number }[] = [];
  /** Texto del aviso sobre los meses ya pagados por adelantado de una share tras el cambio (regla 31). */
  const aheadNote = (shareId: number, next: (period: Period) => number): Text | false => {
    let before = 0;
    let after = 0;
    let favor = 0;
    for (const c of aheadOf.get(shareId) ?? []) {
      const a = next(c.period);
      before += Math.max(0, c.amount_cents - c.paid_cents);
      after += Math.max(0, a - c.paid_cents);
      favor += Math.max(0, c.paid_cents - a);
    }
    const parts: Text[] = [];
    if (after > before) parts.push(msg('Nos meses xa pagados por adiantado hai unha diferenza de +{amount}.', { amount: moneyText(after - before) }));
    else if (after < before) parts.push(after === 0 ? msg('Xa non hai diferenza nos meses pagados por adiantado.')
      : msg('A diferenza nos meses pagados por adiantado queda en {amount}.', { amount: moneyText(after) }));
    if (favor > 0) parts.push(msg('Pasan ao teu saldo a favor {amount}.', { amount: moneyText(favor) }));
    return parts.length > 0 && sentences(...parts);
  };
  writes.push(stmt(db, 'UPDATE products SET name = ?, monthly_cost_cents = ?, billing_day = ? WHERE id = ?',
    input.name, prices.at(-1)!.monthlyCostCents, input.billingDay, p.id));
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
      const amount = amountOf(costStart, s);
      const invited = pending.get(s.userId);
      if (invited) {
        if (invited.kind === s.kind && invited.value === s.value && amountOf(priceAt(oldPrices, startNew), invited) === amount) continue;
        dropped.push(invited.id);
      }
      invites.push({ userId: s.userId, kind: s.kind, value: s.value, amount });
      continue;
    }
    const settingChanged = row.kind !== s.kind || row.value !== s.value;
    if (settingChanged) writes.push(stmt(db, 'UPDATE shares SET kind = ?, value = ? WHERE id = ?', s.kind, s.value, row.id));
    // Regla 6 (pendiente del mes en curso) y regla 31 (meses adelantados): importe nuevo conservando lo pagado.
    const next = (period: Period) => amountOf(priceAt(prices, period), s);
    repriced.push({ s: row.id, p: current, a: costNowOf(s) });
    for (const c of aheadOf.get(row.id) ?? []) repriced.push({ s: row.id, p: c.period, a: next(c.period) });
    const note = aheadNote(row.id, next);
    let noted = false;
    const before = amountOf(priceAt(oldPrices, current), row);
    const after = amountOf(costNow, s);
    if (settingChanged && before !== after) {
      notices.push({
        userId: s.userId, kind: 'share_changed', url,
        title: msg('A túa parte de {name} cambiou', { name: input.name }),
        body: sentences(msg('Agora pagas {after} ao mes (antes {before}).', { after: moneyText(after), before: moneyText(before) }), note),
      });
      noted = true;
    }
    // Regla 25: solo a quien le cambia la parte en el mes del cambio (las fijas no cambian con el precio).
    if (priceFrom !== null) {
      const partBefore = amountOf(priceAt(oldPrices, priceFrom), s);
      const partAfter = amountOf(priceAt(prices, priceFrom), s);
      if (partBefore !== partAfter) {
        notices.push({
          userId: s.userId, kind: 'price_changed', url,
          title: msg('{name} cambia de prezo', { name: input.name }),
          body: sentences(
            msg('Dende {month} custa {amount} ao mes.', { month: monthText(priceFrom), amount: moneyText(priceAt(prices, priceFrom)) }),
            msg('A túa parte: {after} (antes {before}).', { after: moneyText(partAfter), before: moneyText(partBefore) }),
            !noted && note,
          ),
        });
        noted = true;
      }
    }
    // Cambio que solo afecta a meses ya adelantados (p. ej. cancelar un cambio de precio programado sin cambiar la parte
    // del mes del cambio): aviso propio para que el participante sepa cómo queda su saldo.
    if (!noted && note) notices.push({ userId: s.userId, kind: 'price_changed', url, title: msg('{name}: meses pagados por adiantado', { name: input.name }), body: note });
  }
  for (const row of existing.values()) {
    if (row.end_period !== null || wanted.has(row.user_id)) continue;
    // Regla 31: lo pagado por adelantado queda a favor ("a devolver"); lo que viniera del saldo vuelve a él.
    const refund = (aheadOf.get(row.id) ?? []).reduce((n, c) => n + c.paid_cents, 0);
    writes.push(
      ...refundAheadStatements(db, [row.id], now),
      stmt(db, 'UPDATE shares SET end_period = ? WHERE id = ?', addMonths(current, -1), row.id),
      stmt(db, 'DELETE FROM charges WHERE share_id = ? AND period >= ? AND paid_at IS NULL', row.id, current),
      // Regla 36: al salir deja de administrarla y pierde su VPN.
      stmt(db, 'DELETE FROM product_admins WHERE product_id = ? AND user_id = ?', p.id, row.user_id),
      stmt(db, 'DELETE FROM product_vpns WHERE product_id = ? AND user_id = ?', p.id, row.user_id),
    );
    notices.push({
      userId: row.user_id, kind: 'share_removed', url,
      title: msg('{user} quitoute de {name}', { user: owner.username, name: input.name }),
      body: sentences(
        msg('Xa non se che cobrará a partir de {month}.', { month: monthText(current) }),
        refund > 0 && msg('O que pagaches por adiantado ({amount}) queda a devolver.', { amount: moneyText(refund) }),
      ),
    });
  }
  // Lo que ven todos los participantes; el precio y las partes, arriba, solo a quien le afectan (regla 9).
  const visibleChanges = [
    input.name !== p.name && msg('Antes chamábase «{name}».', { name: p.name }),
    input.billingDay !== p.billing_day && msg('Agora págase o día {day} (antes o {before}).', { day: input.billingDay, before: p.billing_day }),
  ].filter((t) => t !== false);
  if (visibleChanges.length > 0) {
    notices.push(...input.shares.filter((s) => existing.get(s.userId)?.end_period === null).map((s) => ({
      userId: s.userId, kind: 'product_changed', url, title: msg('{user} modificou {name}', { user: owner.username, name: input.name }), body: sentences(...visibleChanges),
    })));
  }
  if (owner.id !== p.owner_id) {
    notices.push({
      userId: p.owner_id, kind: 'share_changed', url,
      title: msg('{user} modificou {name}', { user: owner.username, name: input.name }),
      body: msg('Un administrador cambiou o teu produto. Revisa o prezo e as partes.'),
    });
  }
  // Recalcula, salvo los ajustados a mano (regla 23), el cargo no pagado del mes en curso de las shares que siguen y sus
  // meses pagados por adelantado (con el precio de cada mes tras el cambio); después, el saldo a favor cubre lo pendiente.
  writes.push(...repriceStatements(db, repriced, current, now));
  const affected = [...existing.values()].map((r) => r.id);
  if (affected.length > 0) writes.push(creditApply(db, affected, now));
  if (dropped.length > 0) writes.push(stmt(db, 'DELETE FROM invitations WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(dropped)));
  writes.push(...inviteStatements(ctx, owner, String(p.id), input.name, input.billingDay, invites));
  writes.push(...compact([notificationsInsert(ctx, owner.id, notices)]));
  return writes;
}

/** Participantes activos de un producto, para avisos (y el propietario si actúa un admin). */
const activeParticipants = (synced: SyncRow[], productId: number) => synced.filter((s) => s.product_id === productId && s.end_period === null);

export function productRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/products', async (ctx) => {
    const user = requireUser(ctx);
    const now = ctx.now();
    const pending = syncWrites(ctx.db, await readSync(ctx.db, user.id, now), now);
    const { views, totals } = await listViews(ctx.db, user.id, now, pending);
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
    // Dentro del batch (una transacción) el producto recién insertado es el de id máximo.
    const newId = '(SELECT max(id) FROM products)';
    // Al crear no hay cambio de precio: `priceFrom` se ignora y el primer tramo empieza en start_period.
    const [created] = await db.batch([
      stmt(db, 'INSERT INTO products (owner_id, name, monthly_cost_cents, billing_day, start_period, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        user.id, input.name, input.monthlyCostCents, input.billingDay, period, now.toISOString()),
      stmt(db, `INSERT INTO product_prices (product_id, from_period, monthly_cost_cents) VALUES (${newId}, ?, ?)`, period, input.monthlyCostCents),
      ...inviteStatements(ctx, user, newId, input.name, input.billingDay, amounts),
    ]);
    return detailReply(await detailView(db, user.id, created!.meta.last_row_id, now, [], ctx.isAdmin), 201);
  });

  router.add('GET', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const now = ctx.now();
    const sync = await readSync(ctx.db, user.id, now, ctx.isAdmin ? { productId: id! } : {});
    return detailReply(await detailView(ctx.db, user.id, id!, now, syncWrites(ctx.db, sync, now), ctx.isAdmin));
  });

  router.add('PATCH', '/api/products/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    if (p.archived_at !== null) throw new HttpError(409, 'archived', msg('O produto está arquivado.'));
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
      const synced = await readSync(db, p.owner_id, now);
      const month = periodOf(now);
      const participants = activeParticipants(synced, p.id);
      const shareIds = synced.filter((s) => s.product_id === p.id).map((s) => s.id);
      // Regla 31: lo pagado por adelantado de cada participante pasa a su saldo a favor ("a devolver").
      const ahead = new Map((await db.prepare(
        `SELECT s.user_id, sum(c.paid_cents) AS cents FROM charges c JOIN shares s ON s.id = c.share_id
         JOIN products p ON p.id = s.product_id WHERE s.product_id = ?1 AND c.period > ${dueSql('p', 2)} GROUP BY s.user_id`,
      ).bind(p.id, ...dueParams(now)).all<{ user_id: number; cents: number }>()).results.map((r) => [r.user_id, r.cents]));
      await db.batch(compact([
        ...syncWrites(db, synced, now),
        ...refundAheadStatements(db, shareIds, now),
        stmt(db, 'UPDATE products SET archived_at = ? WHERE id = ?', now.toISOString(), p.id),
        // El mes del archivado ya no se factura (billablePeriods).
        stmt(db, 'DELETE FROM charges WHERE period >= ? AND paid_at IS NULL AND share_id IN (SELECT id FROM shares WHERE product_id = ?)',
          month, p.id),
        ...invitationsDelete(db, 'product', '(?)', p.id),
        // El saldo a favor resultante cubre primero la deuda que quede (lo que sobre, a devolver).
        shareIds.length > 0 && creditApply(db, shareIds, now),
        notificationsInsert(ctx, user.id, [...participants.map((s) => s.user_id), p.owner_id].map((userId) => ({
          userId, kind: 'product_archived', url: productUrl(p.id),
          title: msg('{user} arquivou {name}', { user: user.username, name: p.name }),
          body: sentences(
            msg('Non se xerarán máis cargos dende {month}.', { month: monthText(month) }),
            (ahead.get(userId) ?? 0) > 0 && msg('O que pagaches por adiantado ({amount}) pasa ao teu saldo a favor, a devolver.', { amount: moneyText(ahead.get(userId)!) }),
          ),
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
    if (p.archived_at === null) throw new HttpError(409, 'not_archived', msg('O produto non está arquivado.'));
    const { db } = ctx;
    const now = ctx.now();
    const first = firstPeriod(now, p.billing_day);
    const pauseFrom = periodOf(new Date(p.archived_at));
    const pauseTo = addMonths(first, -1);
    const synced = await readSync(db, p.owner_id, now);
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
          userId: s.user_id, kind: 'product_unarchived', url: productUrl(p.id),
          title: msg('{user} reactivou {name}', { user: user.username, name: p.name }),
          body: msg('Vólvese cobrar dende {month}. A túa parte: {amount} ao mes.', { month: monthText(first), amount: moneyText(shareAmountCents(cost, s.kind, s.value)) }),
        })),
        {
          userId: p.owner_id, kind: 'product_unarchived', url: productUrl(p.id),
          title: msg('{user} reactivou {name}', { user: user.username, name: p.name }),
          body: msg('Un administrador reactivou o teu produto. Vólvese cobrar dende {month}.', { month: monthText(first) }),
        },
      ]),
    ]);
    const [done] = await db.batch(writes);
    if (done!.meta.changes === 0) throw new HttpError(409, 'not_archived', msg('O produto non está arquivado.'));
    const sync = await readSync(db, user.id, now, ctx.isAdmin ? { productId: p.id } : {});
    return detailReply(await detailView(db, user.id, p.id, now, syncWrites(db, sync, now), ctx.isAdmin));
  });

  /** Regla 24: borrado definitivo de un archivado sin deuda (cargos no pagados con importe > 0), confirmando el nombre. */
  router.add('POST', '/api/products/:id/purge', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    const body = (await readJson(ctx.req)) as Partial<PurgeProductRequest>;
    if (p.archived_at === null) throw new HttpError(409, 'not_archived', msg('Só se poden eliminar produtos arquivados.'));
    if (body.name !== p.name) throw new HttpError(400, 'name_mismatch', msg('Escribe o nome exacto do produto para confirmalo.'), 'name');
    const debt = `EXISTS (SELECT 1 FROM charges c JOIN shares s ON s.id = c.share_id WHERE s.product_id = ?1 AND c.paid_at IS NULL AND c.amount_cents > c.paid_cents)`;
    // Regla 31: tampoco si queda saldo a favor por devolver a algún participante.
    const refund = `EXISTS (SELECT 1 FROM shares s WHERE s.product_id = ?1 AND ${creditSql('s')} > 0)`;
    const { db } = ctx;
    const people = await all<{ user_id: number }>(db, 'SELECT user_id FROM shares WHERE product_id = ?1 AND end_period IS NULL UNION SELECT owner_id FROM products WHERE id = ?1', p.id);
    const gone = 'NOT EXISTS (SELECT 1 FROM products WHERE id = ?3)';
    // Todo depende del DELETE del producto (misma condición dentro de la transacción). Shares, cargos, tramos de precio,
    // pausas y eventos de pagos se borran en cascada (FK ON DELETE CASCADE); los avisos que apuntan al producto, aquí.
    const [deleted] = await db.batch(compact([
      stmt(db, `DELETE FROM products WHERE id = ?1 AND archived_at IS NOT NULL AND NOT ${debt} AND NOT ${refund}`, p.id),
      ...invitationsDelete(db, 'product', '(SELECT ?1 WHERE NOT EXISTS (SELECT 1 FROM products WHERE id = ?1))', p.id),
      stmt(db, 'DELETE FROM notifications WHERE url = ?2 AND NOT EXISTS (SELECT 1 FROM products WHERE id = ?1)', p.id, productUrl(p.id)),
      notificationsInsert(ctx, user.id, people.map((r) => ({
        userId: r.user_id, kind: 'product_deleted', url: '/', title: msg('{user} eliminou {name}', { user: user.username, name: p.name }),
        body: msg('Bórrase tamén o seu historial.'),
      })), { where: gone, params: [p.id] }),
    ]));
    if (deleted!.meta.changes === 0) {
      const still = await first<{ archived: number; debt: number; refund: number }>(
        db, `SELECT archived_at IS NOT NULL AS archived, ${debt} AS debt, ${refund} AS refund FROM products WHERE id = ?1`, p.id);
      if (still && !still.archived) throw new HttpError(409, 'not_archived', msg('Só se poden eliminar produtos arquivados.'));
      if (still?.debt) throw new HttpError(409, 'has_debt', msg('Aínda hai débeda pendente neste produto.'));
      if (still?.refund) throw new HttpError(409, 'has_refund', msg('Aínda hai saldo a favor por devolver neste produto.'));
    }
    return { status: 204 };
  });

  /** Regla 36: nombra o quita administradores entre los participantes activos. El propietario lo es siempre. */
  router.add('PATCH', '/api/products/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    const { isAdmin } = await readJson(ctx.req);
    if (typeof isAdmin !== 'boolean') throw new HttpError(400, 'invalid_admin', msg('isAdmin debe ser true ou false.'), 'isAdmin');
    if (userId === p.owner_id) throw new HttpError(409, 'owner', msg('Quen creou a subscrición é sempre administrador.'));
    const { db } = ctx;
    const member = await first(db, 'SELECT 1 FROM shares WHERE product_id = ? AND user_id = ? AND end_period IS NULL', p.id, userId!);
    if (!member) throw notFound(msg('Esa persoa non participa na subscrición.'));
    // Repite la condición: si lo quitan entre medias, no queda de administrador.
    const write = isAdmin
      ? stmt(db, `INSERT OR IGNORE INTO product_admins (product_id, user_id, added_at)
                  SELECT product_id, user_id, ?3 FROM shares WHERE product_id = ?1 AND user_id = ?2 AND end_period IS NULL`,
        p.id, userId!, ctx.now().toISOString())
      : stmt(db, 'DELETE FROM product_admins WHERE product_id = ? AND user_id = ?', p.id, userId!);
    // Va antes del cambio: solo avisa si de verdad cambia.
    const notice = notificationsInsert(ctx, user.id, [{
      userId: userId!, kind: 'product_admin', url: productUrl(p.id),
      title: isAdmin ? msg('{user} nomeoute administrador de {name}', { user: user.username, name: p.name })
        : msg('{user} quitouche a administración de {name}', { user: user.username, name: p.name }),
      body: isAdmin ? msg('Podes editala e ver o que debe cada un.') : msg('Segues participando como antes.'),
    }], { where: `${isAdmin ? 'NOT ' : ''}EXISTS (SELECT 1 FROM product_admins WHERE product_id = ?3 AND user_id = ?4)`, params: [p.id, userId!] });
    return detailReply(await detailView(db, user.id, p.id, ctx.now(), compact([notice, write]), ctx.isAdmin));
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
    const old = await first<{ bytes: number | null }>(ctx.db, 'SELECT length(image) AS bytes FROM products WHERE id = ?', p.id);
    await requireStorage(ctx, p.owner_id, data.length, old?.bytes ?? 0);
    const update = stmt(ctx.db, "UPDATE products SET image = ?, image_mime = 'image/webp', image_updated_at = ? WHERE id = ?",
      data, nextVersion(ctx.now(), p.image_updated_at), p.id);
    return detailReply(await detailView(ctx.db, user.id, p.id, ctx.now(), [update], ctx.isAdmin));
  }, { accept: WEBP });

  router.add('DELETE', '/api/products/:id/image', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const p = await loadOwnedProduct(ctx, id!, user.id);
    const update = stmt(ctx.db, 'UPDATE products SET image = NULL, image_mime = NULL, image_updated_at = NULL WHERE id = ?', p.id);
    return detailReply(await detailView(ctx.db, user.id, p.id, ctx.now(), [update], ctx.isAdmin));
  });
}
