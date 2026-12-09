import type { Charge, ChargeResponse, PayAllResponse } from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { first, stmt } from '../d1.ts';
import { forbidden, notFound, type Router } from '../http.ts';
import { after, chargesInsert, readSync, toCharge, type ChargeViewRow } from '../ledger.ts';
import { paymentEventsInsert } from '../payment-events.ts';
import { compact } from '../notify.ts';

type ChargeInfo = ChargeViewRow & { debtor_id: number; owner_id: number };

/** Cargo con quién lo marcó; lo mismo dentro de un batch tras el UPDATE (estado final). */
const CHARGE_SQL = `SELECT c.id, c.period, c.amount_cents, c.paid_at, c.paid_marked_by, m.username AS marker, m.avatar_updated_at AS marker_avatar,
            s.user_id AS debtor_id, p.owner_id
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
      stmt(db, 'SELECT id FROM charges WHERE share_id = ? AND paid_at IS NULL ORDER BY period', id!),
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
}
