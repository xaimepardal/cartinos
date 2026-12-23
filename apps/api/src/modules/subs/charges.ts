import { type Text, monthText, moneyText, comparePeriods, periodOf, periodRange } from '@colegas/shared';
import {
  lastDuePeriod,
  planAdvance,
  priceAt,
  shareAmountCents,
  validateAddCharges,
  validateAdvance,
  validateChargeAmount,
  type AddChargesResponse,
  type AdvanceResponse,
  type Charge,
  type ChargeResponse,
  type PayAllResponse,
  type RefundResponse,
  type ShareKind,
} from '@colegas/shared/subs';
import { requireUser, type Ctx } from '../../core/context.ts';
import { after, first, stmt } from '../../core/d1.ts';
import { badRequest, forbidden, HttpError, isUniqueViolation, notFound, readJson, type Router } from '../../core/http.ts';
import { adminsSql, creditApply, creditSql, isProductAdmin, parsePrices, pricesSql, readSync, syncWrites, toCharge, type ChargeViewRow } from './ledger.ts';
import { paymentEventsInsert, paymentRecipients } from './payment-events.ts';
import { compact, notificationsInsert } from '../../core/notify.ts';
import { productUrl } from './urls.ts';
import { msg } from './i18n.ts';

/** "novembro de 2026" ou "de novembro de 2026 a xaneiro de 2027". */
const rangeText = (periods: string[]): Text =>
  (periods.length === 1 ? monthText(periods[0]!) : msg('de {from} a {to}', { from: monthText(periods[0]!), to: monthText(periods.at(-1)!) }));

type ChargeInfo = ChargeViewRow & {
  debtor_id: number; owner_id: number; product_id: number; product: string; archived: number; billing_day: number; share_id: number;
  admins: string; held_by: string | null;
};

const held = (ctx: Ctx, by: string) =>
  new HttpError(409, 'held', msg('Este cargo está en {module}: desmárcase borrándoo de alí.', { module: ctx.modules.nameOf(by) }));

/** Regla 24: en un archivado no se añaden meses ni se corrigen importes (pagar y desmarcar sí). */
const archivedError = () => new HttpError(409, 'archived', msg('O produto está arquivado.'));

/** Cargo con quién lo marcó; lo mismo dentro de un batch tras el UPDATE (estado final). */
const CHARGE_SQL = `SELECT c.id, c.period, c.amount_cents, c.paid_cents, c.from_credit_cents, c.paid_at, c.paid_marked_by,
            m.username AS marker, m.avatar_updated_at AS marker_avatar, c.share_id, c.held_by,
            s.user_id AS debtor_id, p.owner_id, p.id AS product_id, p.name AS product, p.archived_at IS NOT NULL AS archived, p.billing_day,
            ${adminsSql('p')} AS admins
     FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
     LEFT JOIN users m ON m.id = c.paid_marked_by WHERE c.id = ?`;

/** Propietario, administrador de la suscripción (regla 36) o admin de la app (regla 19). */
const manages = (ctx: Ctx, p: { owner_id: number; admins: string }, userId: number) => ctx.isAdmin || isProductAdmin(p, userId);

/** Cargo visible para el deudor, el propietario o un admin; 404 para cualquier otro. */
async function loadCharge(ctx: Ctx, id: number, userId: number): Promise<ChargeInfo> {
  const c = await first<ChargeInfo>(ctx.db, CHARGE_SQL, id);
  if (!c || (c.debtor_id !== userId && !manages(ctx, c, userId))) throw notFound(msg('Cargo non atopado.'));
  return c;
}

const reply = (ctx: Ctx, c: ChargeInfo, userId: number): Charge => toCharge(c, manages(ctx, c, userId), userId);

/** Share visible para el deudor, el propietario o un admin; 404 para cualquier otro (también otro participante). */
type ShareInfo = {
  user_id: number; owner_id: number; product_id: number; product: string; archived: number; kind: ShareKind; value: number;
  start_period: string; end_period: string | null; billing_day: number; prices: string; admins: string;
};
async function loadShare(ctx: Ctx, id: number, userId: number): Promise<ShareInfo> {
  const s = await first<ShareInfo>(
    ctx.db,
    `SELECT s.user_id, p.owner_id, p.id AS product_id, p.name AS product, p.archived_at IS NOT NULL AS archived,
            s.kind, s.value, s.start_period, s.end_period, p.billing_day, ${pricesSql('p')} AS prices, ${adminsSql('p')} AS admins
     FROM shares s JOIN products p ON p.id = s.product_id WHERE s.id = ?`,
    id,
  );
  if (!s || (s.user_id !== userId && !manages(ctx, s, userId))) throw notFound(msg('Participación non atopada.'));
  return s;
}

export function chargeRoutes(router: Router<Ctx>): void {
  // Regla 16: los avisos de pagos no salen aquí; los eventos van a la cola y el cron los agrupa (payment-events.ts).
  router.add('POST', '/api/charges/:id/pay', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    const { db } = ctx;
    const now = ctx.now();
    const results = await db.batch(compact([
      paymentEventsInsert(db, user.id, 'pay', [id!], { debtorId: c.debtor_id, ownerId: c.owner_id, admins: c.admins }, now),
      stmt(db, 'UPDATE charges SET paid_at = ?, paid_marked_by = ?, paid_cents = amount_cents WHERE id = ? AND paid_at IS NULL',
        now.toISOString(), user.id, id!),
      stmt(db, CHARGE_SQL, id!),
    ]));
    return { json: { charge: reply(ctx, results.at(-1)!.results[0] as ChargeInfo, user.id) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/charges/:id/unpay', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    // Regla 8: quien administra desmarca siempre; el deudor, solo lo que marcó él.
    const any = manages(ctx, c, user.id);
    if (c.paid_at === null) return { json: { charge: reply(ctx, c, user.id) } satisfies ChargeResponse };
    if (!any && c.paid_marked_by !== user.id) throw forbidden(msg('Só podes desmarcar os pagamentos que marcaches ti.'));
    if (c.paid_marked_by === null && c.from_credit_cents > 0) throw new HttpError(409, 'paid_by_credit', msg('Pagouse co saldo a favor: non se pode desmarcar.'));
    // Otro módulo asumió la deuda (p. ej. un bote, regla 33): se desmarca desde él.
    if (c.held_by !== null) throw held(ctx, c.held_by);
    const { db } = ctx;
    const now = ctx.now();
    const parties = { debtorId: c.debtor_id, ownerId: c.owner_id, admins: c.admins };
    const cond = 'id = ?1 AND paid_at IS NOT NULL AND held_by IS NULL AND (?2 OR paid_marked_by = ?3)';
    // Regla 31: un mes futuro (pagado por adelantado) desmarcado se borra (no hay cargos futuros sin pagar); la parte
    // pagada con saldo a favor vuelve al saldo. Uno ya vencido queda pendiente con lo que cubrió el saldo.
    if (comparePeriods(c.period, lastDuePeriod(now, c.billing_day)) > 0) {
      const [, deleted] = await db.batch(compact([
        paymentEventsInsert(db, user.id, 'unadvance', [id!], parties, now, any) ?? stmt(db, 'SELECT 1'),
        stmt(db, `DELETE FROM charges WHERE ${cond}`, id!, any ? 1 : 0, user.id),
      ]));
      const removed = deleted!.meta.changes > 0;
      const charge = toCharge(removed ? { ...c, paid_at: null, paid_cents: 0, from_credit_cents: 0 } : c, any, user.id);
      return { json: { charge, removed } satisfies ChargeResponse };
    }
    // La misma condición en el evento y en el UPDATE: si entre medias otro lo volvió a marcar, el deudor no lo desmarca.
    const results = await db.batch(compact([
      paymentEventsInsert(db, user.id, 'unpay', [id!], parties, now, any),
      stmt(db, `UPDATE charges SET paid_at = NULL, paid_marked_by = NULL, paid_cents = from_credit_cents WHERE ${cond}`, id!, any ? 1 : 0, user.id),
      stmt(db, CHARGE_SQL, id!),
    ]));
    return { json: { charge: reply(ctx, results.at(-1)!.results[0] as ChargeInfo, user.id) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/shares/:id/pay-all', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const s = await loadShare(ctx, id!, user.id);
    const now = ctx.now();
    // 1) Cargos pendientes al día y lista de lo que se va a pagar; 2) pago + eventos de esos cargos.
    const pre = syncWrites(db, await readSync(db, s.owner_id, now), now);
    const [unpaid] = after(await db.batch([
      ...pre,
      // Los condonados (importe 0) no son pendientes (regla 23).
      stmt(db, 'SELECT id FROM charges WHERE share_id = ? AND paid_at IS NULL AND amount_cents > paid_cents ORDER BY period', id!),
    ]), pre) as [{ id: number }[]];
    if (unpaid.length === 0) return { json: { paid: 0 } satisfies PayAllResponse };
    const ids = unpaid.map((c) => c.id);
    const results = await db.batch(compact([
      paymentEventsInsert(db, user.id, 'pay', ids, { debtorId: s.user_id, ownerId: s.owner_id, admins: s.admins }, now),
      stmt(db, `UPDATE charges SET paid_at = ?, paid_marked_by = ?, paid_cents = amount_cents
                WHERE id IN (SELECT value FROM json_each(?)) AND paid_at IS NULL`,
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
    const s = await loadShare(ctx, id!, user.id);
    if (!manages(ctx, s, user.id)) throw forbidden(msg('Só un administrador da subscrición pode dar de alta cargos.'));
    if (s.archived) throw archivedError();
    const now = ctx.now();
    const result = validateAddCharges(await readJson(ctx.req), periodOf(now));
    if (!result.ok) throw badRequest(result.errors[0]!);
    const { from, to, amountCents } = result.value;
    const pre = syncWrites(db, await readSync(db, s.owner_id, now), now);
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
          title: fresh.length === 1 ? msg('{user} engadiu un mes pendente en {product}', { user: user.username, product: s.product })
            : msg('{user} engadiu {n} meses pendentes en {product}', { user: user.username, n: fresh.length, product: s.product }),
          body: msg('{amount} ao mes, {months}. Total {total}.', { amount: moneyText(amountCents), months: rangeText(fresh), total: moneyText(amountCents * fresh.length) }),
        }]),
        stmt(db, `SELECT c.id, c.period, c.amount_cents, c.paid_cents, c.from_credit_cents, c.paid_at, c.paid_marked_by, NULL AS marker, NULL AS marker_avatar
                  FROM charges c WHERE c.share_id = ? AND c.period IN (SELECT value FROM json_each(?)) ORDER BY c.period`, id!, JSON.stringify(fresh)),
      ]));
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'conflict', msg('Os cargos cambiaron mentres tanto. Téntao de novo.'));
      throw err;
    }
    const created = (results.at(-1)!.results as ChargeViewRow[]).map((c) => toCharge(c, true, user.id));
    return { status: 201, json: { created, skipped } satisfies AddChargesResponse };
  });

  /** Regla 23: corrige el importe de un cargo no pagado (0 = condonado). Propietario o admin; aviso al deudor. */
  router.add('PATCH', '/api/charges/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    if (!manages(ctx, c, user.id)) throw forbidden(msg('Só un administrador da subscrición pode corrixir cargos.'));
    if (c.archived) throw archivedError();
    const body = await readJson(ctx.req);
    const invalid = validateChargeAmount(body);
    if (invalid) throw badRequest(invalid);
    const amount = body.amountCents as number;
    if (c.paid_at !== null) throw new HttpError(409, 'already_paid', msg('O cargo xa está pagado: desmárcao antes de corrixilo.'));
    if (amount === c.amount_cents) return { json: { charge: reply(ctx, c, user.id) } satisfies ChargeResponse };
    const { db } = ctx;
    const month = monthText(c.period);
    const unpaid = 'EXISTS (SELECT 1 FROM charges WHERE id = ?3 AND paid_at IS NULL)';
    const results = await db.batch(compact([
      // El aviso va antes y con la misma condición que el UPDATE: si alguien lo ha pagado entre medias, ni aviso ni cambio.
      notificationsInsert(ctx, user.id, [{
        userId: c.debtor_id, kind: 'charge_changed', url: productUrl(c.product_id),
        title: amount === 0 ? msg('{user} condonouche {product} ({month})', { user: user.username, product: c.product, month })
          : msg('{user} corrixiu o teu cargo de {product}', { user: user.username, product: c.product }),
        body: amount === 0
          ? msg('Xa non debes os {amount} de {month}.', { amount: moneyText(c.amount_cents), month })
          : msg('{month}: agora {after} (antes {before}).', { month, after: moneyText(amount), before: moneyText(c.amount_cents) }),
      }], { where: unpaid, params: [id!] }),
      // Regla 31: si ya estaba cubierto en parte (saldo a favor o diferencia de un mes adelantado) y el importe nuevo es
      // menor que lo pagado, el exceso pagado a mano pasa al saldo a favor y el cargo queda pagado.
      stmt(db, `UPDATE shares SET credit_cents = shares.credit_cents + (c.paid_cents - c.from_credit_cents)
                  - (min(c.paid_cents, ?1) - min(c.from_credit_cents, c.paid_cents, ?1))
                FROM charges c WHERE c.id = ?2 AND c.paid_at IS NULL AND shares.id = c.share_id`, amount, id!),
      stmt(db, `UPDATE charges SET amount_cents = ?1, adjusted_at = ?2, paid_cents = min(paid_cents, ?1),
                  from_credit_cents = min(from_credit_cents, paid_cents, ?1),
                  paid_at = CASE WHEN ?1 > 0 AND paid_cents >= ?1 THEN ?2 END
                WHERE id = ?3 AND paid_at IS NULL`, amount, ctx.now().toISOString(), id!),
      stmt(db, CHARGE_SQL, id!),
    ]));
    const updated = results.at(-1)!.results[0] as ChargeInfo;
    if (updated.paid_at !== null && updated.amount_cents !== amount) throw new HttpError(409, 'already_paid', msg('O cargo xa está pagado: desmárcao antes de corrixilo.'));
    return { json: { charge: reply(ctx, updated, user.id) } satisfies ChargeResponse };
  });

  /**
   * Regla 31: pago por adelantado (deudor, propietario o admin). Meses: los N primeros meses futuros sin pagar (o hasta
   * `to`). Importe: deuda más antigua, meses futuros completos y el resto a favor. Un único batch: el resto a favor se
   * calcula con el estado de la transacción (si otro pagó parte de esa deuda entre medias, también queda a favor) y los
   * meses se insertan sin OR IGNORE (si otro los pagó entre medias, 409 y no cambia nada).
   */
  router.add('POST', '/api/shares/:id/advance', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const s = await loadShare(ctx, id!, user.id);
    if (s.archived) throw archivedError();
    if (s.end_period !== null) throw new HttpError(409, 'share_ended', msg('Esta persoa xa non participa no produto.'));
    const now = ctx.now();
    const current = lastDuePeriod(now, s.billing_day);
    const v = validateAdvance(await readJson(ctx.req), current);
    if (!v.ok) throw badRequest(v.error);
    const pre = syncWrites(db, await readSync(db, s.owner_id, now), now);
    const [debts, taken] = after(await db.batch([
      ...pre,
      stmt(db, `SELECT id, period, amount_cents - paid_cents AS cents FROM charges
                WHERE share_id = ? AND paid_at IS NULL AND amount_cents > paid_cents ORDER BY period, id`, id!),
      stmt(db, 'SELECT period FROM charges WHERE share_id = ? AND period > ?', id!, current),
    ]), pre) as [{ id: number; period: string; cents: number }[], { period: string }[]];
    const prices = parsePrices(s.prices);
    const plan = planAdvance({
      current, start: s.start_period, debts, taken: taken.map((r) => r.period),
      monthly: (p) => shareAmountCents(priceAt(prices, p), s.kind, s.value),
    }, v.value);
    if (!plan) throw new HttpError(409, 'nothing_to_pay', msg('Non queda ningún mes por pagar ata ese mes.'));

    const ts = now.toISOString();
    const parties = { debtorId: s.user_id, ownerId: s.owner_id, admins: s.admins };
    const recipients = JSON.stringify(paymentRecipients(user.id, parties));
    const debtIds = JSON.stringify(plan.debtIds);
    const months = JSON.stringify(plan.months.map((m) => ({ p: m.period, a: m.cents })));
    const byAmount = 'amountCents' in v.value;
    // Resto a favor real: importe − meses − lo que de verdad se cubre de deuda (estado de la transacción).
    const credit = `(?1 - ?2 - (SELECT coalesce(sum(amount_cents - paid_cents), 0) FROM charges
                      WHERE id IN (SELECT value FROM json_each(?3)) AND paid_at IS NULL))`;
    const creditArgs = [byAmount ? (v.value as { amountCents: number }).amountCents : 0, plan.monthsCents, debtIds];
    let results;
    try {
      results = await db.batch(compact([
        stmt(db, `SELECT ${byAmount ? credit : '0'} AS credit`, ...(byAmount ? creditArgs : [])),
        byAmount && stmt(db, `INSERT INTO payment_events (recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at, debtor_id)
                              SELECT r.value, ?4, ?5, 0, 'credit', ${credit}, ?6, ?7, ?9 FROM json_each(?8) r WHERE ${credit} > 0`,
          ...creditArgs, user.id, s.product_id, current, ts, recipients, s.user_id),
        byAmount && stmt(db, `UPDATE shares SET credit_cents = credit_cents + ${credit} WHERE id = ?4 AND ${credit} > 0`, ...creditArgs, id!),
        paymentEventsInsert(db, user.id, 'pay', plan.debtIds, parties, now),
        plan.debtIds.length > 0 && stmt(db, `UPDATE charges SET paid_at = ?1, paid_marked_by = ?2, paid_cents = amount_cents
                                             WHERE id IN (SELECT value FROM json_each(?3)) AND paid_at IS NULL`, ts, user.id, debtIds),
        plan.months.length > 0 && stmt(db, `INSERT INTO charges (share_id, period, amount_cents, paid_cents, paid_at, paid_marked_by)
                                            SELECT ?1, j.value ->> '$.p', j.value ->> '$.a', j.value ->> '$.a', ?2, ?3 FROM json_each(?4) j`,
          id!, ts, user.id, months),
        plan.months.length > 0 && stmt(db, `INSERT INTO payment_events (recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at, debtor_id)
                                            SELECT r.value, ?1, ?2, c.id, 'advance', c.paid_cents, c.period, ?3, ?7
                                            FROM charges c JOIN json_each(?4) r
                                            WHERE c.share_id = ?5 AND c.period IN (SELECT j.value ->> '$.p' FROM json_each(?6) j)`,
          user.id, s.product_id, ts, recipients, id!, months, s.user_id),
        // El resto a favor cubre al momento lo que quede pendiente (p. ej. parte de la deuda que no alcanzó a pagar entera).
        byAmount && creditApply(db, [id!], now),
      ]));
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'conflict', msg('Os pagamentos cambiaron mentres tanto. Téntao de novo.'));
      throw err;
    }
    const creditCents = (results[0]!.results[0] as { credit: number }).credit;
    return {
      json: {
        debtPeriods: plan.debtPeriods, debtCents: plan.debtCents,
        months: plan.months.map((m) => m.period), monthsCents: plan.monthsCents, creditCents: Math.max(0, creditCents),
      } satisfies AdvanceResponse,
    };
  });

  /** Regla 31: el propietario (o el admin) marca como devuelto el saldo a favor de una share; aviso al deudor. */
  router.add('POST', '/api/shares/:id/refund', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const s = await loadShare(ctx, id!, user.id);
    if (!manages(ctx, s, user.id)) throw forbidden(msg('Só un administrador da subscrición pode devolver o saldo.'));
    const { db } = ctx;
    const avail = (await first<{ credit: number }>(db, `SELECT ${creditSql('s')} AS credit FROM shares s WHERE s.id = ?`, id!))!.credit;
    if (avail <= 0) return { json: { refundedCents: 0 } satisfies RefundResponse };
    // Solo si el saldo no cambió entre medias (aviso y cambio con la misma condición).
    const same = `(SELECT ${creditSql('s')} FROM shares s WHERE s.id = ?3) = ?4`;
    const [, done] = await db.batch(compact([
      notificationsInsert(ctx, user.id, [{
        userId: s.user_id, kind: 'credit_refunded', url: productUrl(s.product_id),
        title: msg('{user} devolveuche {amount} de {product}', { user: user.username, amount: moneyText(avail), product: s.product }),
        body: msg('O teu saldo a favor en {product} queda a 0.', { product: s.product }),
      }], { where: same, params: [id!, avail] }) ?? stmt(db, 'SELECT 1'),
      stmt(db, `UPDATE shares SET credit_cents = credit_cents - ?1 WHERE id = ?2 AND ${creditSql('shares')} = ?1`, avail, id!),
    ]));
    if (done!.meta.changes === 0) throw new HttpError(409, 'conflict', msg('O saldo cambiou mentres tanto. Téntao de novo.'));
    return { json: { refundedCents: avail } satisfies RefundResponse };
  });
}
