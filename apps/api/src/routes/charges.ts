import {
  formatCents,
  periodOf,
  periodRange,
  validateAddCharges,
  validateChargeAmount,
  type AddChargesResponse,
  type Charge,
  type ChargeResponse,
  type PayAllResponse,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { first, stmt } from '../d1.ts';
import { badRequest, forbidden, HttpError, isUniqueViolation, notFound, readJson, type Router } from '../http.ts';
import { after, chargesInsert, readSync, toCharge, type ChargeViewRow } from '../ledger.ts';
import { paymentEventsInsert } from '../payment-events.ts';
import { compact, monthLabel, notificationsInsert, productUrl } from '../notify.ts';

/** "noviembre 2026" o "de noviembre 2026 a enero 2027". */
const rangeLabel = (periods: string[]) =>
  periods.length === 1 ? monthLabel(periods[0]!) : `de ${monthLabel(periods[0]!)} a ${monthLabel(periods.at(-1)!)}`;

type ChargeInfo = ChargeViewRow & { debtor_id: number; owner_id: number; product_id: number; product: string; archived: number };

/** Regla 24: en un archivado no se añaden meses ni se corrigen importes (pagar y desmarcar sí). */
const archivedError = () => new HttpError(409, 'archived', 'El producto está archivado.');

/** Cargo con quién lo marcó; lo mismo dentro de un batch tras el UPDATE (estado final). */
const CHARGE_SQL = `SELECT c.id, c.period, c.amount_cents, c.paid_at, c.paid_marked_by, m.username AS marker, m.avatar_updated_at AS marker_avatar,
            s.user_id AS debtor_id, p.owner_id, p.id AS product_id, p.name AS product, p.archived_at IS NOT NULL AS archived
     FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
     LEFT JOIN users m ON m.id = c.paid_marked_by WHERE c.id = ?`;

/** Cargo visible para el deudor, el propietario o un admin; 404 para cualquier otro. */
async function loadCharge(ctx: Ctx, id: number, userId: number): Promise<ChargeInfo> {
  const c = await first<ChargeInfo>(ctx.db, CHARGE_SQL, id);
  if (!c || (c.debtor_id !== userId && c.owner_id !== userId && !ctx.isAdmin)) throw notFound('Cargo no encontrado.');
  return c;
}

/** Regla 8: el propietario y el admin desmarcan siempre; el deudor, solo lo que marcó él. */
const canUnpayAny = (ctx: Ctx, c: ChargeInfo, userId: number) => c.owner_id === userId || ctx.isAdmin;
const reply = (ctx: Ctx, c: ChargeInfo, userId: number): Charge => toCharge(c, canUnpayAny(ctx, c, userId), userId);

export function chargeRoutes(router: Router<Ctx>): void {
  // Regla 16: los avisos de pagos no salen aquí; los eventos van a la cola y el cron los agrupa (payment-events.ts).
  router.add('POST', '/api/charges/:id/pay', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    const { db } = ctx;
    const now = ctx.now();
    const results = await db.batch(compact([
      paymentEventsInsert(db, user.id, 'pay', [id!], { debtorId: c.debtor_id, ownerId: c.owner_id }, now),
      stmt(db, 'UPDATE charges SET paid_at = ?, paid_marked_by = ? WHERE id = ? AND paid_at IS NULL', now.toISOString(), user.id, id!),
      stmt(db, CHARGE_SQL, id!),
    ]));
    return { json: { charge: reply(ctx, results.at(-1)!.results[0] as ChargeInfo, user.id) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/charges/:id/unpay', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    const any = canUnpayAny(ctx, c, user.id);
    if (c.paid_at === null) return { json: { charge: reply(ctx, c, user.id) } satisfies ChargeResponse };
    if (!any && c.paid_marked_by !== user.id) throw forbidden('Solo puedes desmarcar los pagos que marcaste tú.');
    const { db } = ctx;
    // La misma condición en el evento y en el UPDATE: si entre medias otro lo volvió a marcar, el deudor no lo desmarca.
    const results = await db.batch(compact([
      paymentEventsInsert(db, user.id, 'unpay', [id!], { debtorId: c.debtor_id, ownerId: c.owner_id }, ctx.now(), any),
      stmt(db, 'UPDATE charges SET paid_at = NULL, paid_marked_by = NULL WHERE id = ?1 AND paid_at IS NOT NULL AND (?2 OR paid_marked_by = ?3)',
        id!, any ? 1 : 0, user.id),
      stmt(db, CHARGE_SQL, id!),
    ]));
    return { json: { charge: reply(ctx, results.at(-1)!.results[0] as ChargeInfo, user.id) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/shares/:id/pay-all', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const s = await first<{ user_id: number; owner_id: number }>(
      db,
      'SELECT s.user_id, p.owner_id FROM shares s JOIN products p ON p.id = s.product_id WHERE s.id = ?',
      id!,
    );
    if (!s || (s.user_id !== user.id && s.owner_id !== user.id && !ctx.isAdmin)) throw notFound('Participación no encontrada.');
    const now = ctx.now();
    // 1) Cargos pendientes al día y lista de lo que se va a pagar; 2) pago + eventos de esos cargos.
    const pre = compact([chargesInsert(db, await readSync(db, s.owner_id), now)]);
    const [unpaid] = after(await db.batch([
      ...pre,
      // Los condonados (importe 0) no son pendientes (regla 23).
      stmt(db, 'SELECT id FROM charges WHERE share_id = ? AND paid_at IS NULL AND amount_cents > 0 ORDER BY period', id!),
    ]), pre) as [{ id: number }[]];
    if (unpaid.length === 0) return { json: { paid: 0 } satisfies PayAllResponse };
    const ids = unpaid.map((c) => c.id);
    const results = await db.batch(compact([
      paymentEventsInsert(db, user.id, 'pay', ids, { debtorId: s.user_id, ownerId: s.owner_id }, now),
      stmt(db, 'UPDATE charges SET paid_at = ?, paid_marked_by = ? WHERE id IN (SELECT value FROM json_each(?)) AND paid_at IS NULL',
        now.toISOString(), user.id, JSON.stringify(ids)),
    ]));
    return { json: { paid: results.at(-1)!.meta.changes } satisfies PayAllResponse };
  });

  /**
   * Regla 23: alta de meses anteriores sin pagar (propietario o admin). Los meses que ya tienen cargo (también los que
   * genera la sincronización en este mismo batch) se omiten. Los nuevos se marcan como ajustados y como ya avisados
   * (el aviso es el 'charges_added', no el del día de pago). Un único aviso al deudor.
   */
  router.add('POST', '/api/shares/:id/charges', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const s = await first<{ user_id: number; owner_id: number; product_id: number; product: string; archived: number }>(
      db,
      `SELECT s.user_id, p.owner_id, p.id AS product_id, p.name AS product, p.archived_at IS NOT NULL AS archived
       FROM shares s JOIN products p ON p.id = s.product_id WHERE s.id = ?`,
      id!,
    );
    if (!s || (s.user_id !== user.id && s.owner_id !== user.id && !ctx.isAdmin)) throw notFound('Participación no encontrada.');
    if (s.owner_id !== user.id && !ctx.isAdmin) throw forbidden('Solo el propietario puede dar de alta cargos.');
    if (s.archived) throw archivedError();
    const now = ctx.now();
    const result = validateAddCharges(await readJson(ctx.req), periodOf(now));
    if (!result.ok) throw badRequest(result.errors[0]!);
    const { from, to, amountCents } = result.value;
    const pre = compact([chargesInsert(db, await readSync(db, s.owner_id), now)]);
    const [existing] = after(await db.batch([
      ...pre,
      stmt(db, 'SELECT period FROM charges WHERE share_id = ? AND period BETWEEN ? AND ?', id!, from, to),
    ]), pre) as [{ period: string }[]];
    const taken = new Set(existing.map((r) => r.period));
    const all = periodRange(from, to);
    const fresh = all.filter((p) => !taken.has(p));
    const skipped = all.filter((p) => taken.has(p));
    if (fresh.length === 0) return { status: 200, json: { created: [], skipped } satisfies AddChargesResponse };
    const ts = now.toISOString();
    let results;
    try {
      // INSERT sin OR IGNORE: si otro creó uno de esos meses entre la lectura y aquí, falla todo el batch (409) y el
      // aviso no queda con un número de meses o un total que no corresponden.
      results = await db.batch(compact([
        stmt(db, `INSERT INTO charges (share_id, period, amount_cents, notified_at, adjusted_at)
                  SELECT ?1, value, ?2, ?3, ?3 FROM json_each(?4)`, id!, amountCents, ts, JSON.stringify(fresh)),
        notificationsInsert(ctx, user.id, [{
          userId: s.user_id, kind: 'charges_added', url: productUrl(s.product_id),
          title: `${user.username} ha añadido ${fresh.length === 1 ? 'un mes pendiente' : `${fresh.length} meses pendientes`} en ${s.product}`,
          body: `${formatCents(amountCents)} al mes, ${rangeLabel(fresh)}. Total ${formatCents(amountCents * fresh.length)}.`,
        }]),
        stmt(db, `SELECT c.id, c.period, c.amount_cents, c.paid_at, c.paid_marked_by, NULL AS marker, NULL AS marker_avatar
                  FROM charges c WHERE c.share_id = ? AND c.period IN (SELECT value FROM json_each(?)) ORDER BY c.period`, id!, JSON.stringify(fresh)),
      ]));
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'conflict', 'Los cargos han cambiado mientras tanto. Vuelve a intentarlo.');
      throw err;
    }
    const created = (results.at(-1)!.results as ChargeViewRow[]).map((c) => toCharge(c, true, user.id));
    return { status: 201, json: { created, skipped } satisfies AddChargesResponse };
  });

  /** Regla 23: corrige el importe de un cargo no pagado (0 = condonado). Propietario o admin; aviso al deudor. */
  router.add('PATCH', '/api/charges/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    if (c.owner_id !== user.id && !ctx.isAdmin) throw forbidden('Solo el propietario puede corregir cargos.');
    if (c.archived) throw archivedError();
    const body = await readJson(ctx.req);
    const invalid = validateChargeAmount(body);
    if (invalid) throw badRequest(invalid);
    const amount = body.amountCents as number;
    if (c.paid_at !== null) throw new HttpError(409, 'already_paid', 'El cargo ya está pagado: desmárcalo antes de corregirlo.');
    if (amount === c.amount_cents) return { json: { charge: reply(ctx, c, user.id) } satisfies ChargeResponse };
    const { db } = ctx;
    const month = monthLabel(c.period);
    const unpaid = 'EXISTS (SELECT 1 FROM charges WHERE id = ?3 AND paid_at IS NULL)';
    const results = await db.batch(compact([
      // El aviso va antes y con la misma condición que el UPDATE: si alguien lo ha pagado entre medias, ni aviso ni cambio.
      notificationsInsert(ctx, user.id, [{
        userId: c.debtor_id, kind: 'charge_changed', url: productUrl(c.product_id),
        title: amount === 0 ? `${user.username} te ha condonado ${c.product} (${month})` : `${user.username} ha corregido tu cargo de ${c.product}`,
        body: amount === 0
          ? `Ya no debes los ${formatCents(c.amount_cents)} de ${month}.`
          : `${month}: ahora ${formatCents(amount)} (antes ${formatCents(c.amount_cents)}).`,
      }], { where: unpaid, params: [id!] }),
      stmt(db, 'UPDATE charges SET amount_cents = ?, adjusted_at = ? WHERE id = ? AND paid_at IS NULL', amount, ctx.now().toISOString(), id!),
      stmt(db, CHARGE_SQL, id!),
    ]));
    const updated = results.at(-1)!.results[0] as ChargeInfo;
    if (updated.paid_at !== null) throw new HttpError(409, 'already_paid', 'El cargo ya está pagado: desmárcalo antes de corregirlo.');
    return { json: { charge: reply(ctx, updated, user.id) } satisfies ChargeResponse };
  });
}
