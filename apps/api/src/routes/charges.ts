import { formatCents, type Charge, type ChargeResponse, type PayAllResponse } from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { first, stmt } from '../d1.ts';
import { forbidden, notFound, type Router } from '../http.ts';
import { after, chargesInsert, readSync } from '../ledger.ts';
import { compact, monthLabel, notificationsInsert, productUrl, type NotificationItem } from '../notify.ts';

type ChargeRow = { id: number; period: string; amount_cents: number; paid_at: string | null };
type ChargeInfo = ChargeRow & { debtor_id: number; debtor: string; owner_id: number; owner: string; product_id: number; product: string };
const CHARGE_COLS = 'id, period, amount_cents, paid_at';

/** Cargo visible para el deudor, el propietario o un admin; 404 para cualquier otro. */
async function loadCharge(ctx: Ctx, id: number, userId: number): Promise<ChargeInfo> {
  const c = await first<ChargeInfo>(
    ctx.db,
    `SELECT c.id, c.period, c.amount_cents, c.paid_at, s.user_id AS debtor_id, d.username AS debtor,
            p.owner_id, o.username AS owner, p.id AS product_id, p.name AS product
     FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
     JOIN users d ON d.id = s.user_id JOIN users o ON o.id = p.owner_id WHERE c.id = ?`,
    id,
  );
  if (!c || (c.debtor_id !== userId && c.owner_id !== userId && !ctx.isAdmin)) throw notFound('Cargo no encontrado.');
  return c;
}

const toCharge = (c: ChargeRow): Charge => ({ id: c.id, period: c.period, amountCents: c.amount_cents, paidAt: c.paid_at });

type Parties = { debtor_id: number; debtor: string; owner_id: number; owner: string; product_id: number; product: string };

/**
 * Regla 16: deudor marca → propietario; propietario marca → deudor.
 * Un admin que no es ninguno de los dos (regla 19) avisa a ambos. `what` describe lo pagado.
 */
function paidNotices(actor: { id: number; username: string }, c: Parties, what: string): NotificationItem[] {
  const url = productUrl(c.product_id);
  if (actor.id === c.debtor_id) {
    return [{ userId: c.owner_id, kind: 'payment_marked', url, title: `${c.debtor} ha pagado ${c.product}`, body: `Ha marcado como pagado ${what}.` }];
  }
  if (actor.id === c.owner_id) {
    return [{ userId: c.debtor_id, kind: 'payment_confirmed', url, title: `${c.owner} ha confirmado tu pago de ${c.product}`, body: `Marcado como pagado: ${what}.` }];
  }
  return [
    { userId: c.owner_id, kind: 'payment_marked', url, title: `${actor.username} ha marcado el pago de ${c.debtor} en ${c.product}`, body: `Marcado como pagado: ${what}.` },
    { userId: c.debtor_id, kind: 'payment_confirmed', url, title: `${actor.username} ha confirmado tu pago de ${c.product}`, body: `Marcado como pagado: ${what}.` },
  ];
}

export function chargeRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/charges/:id/pay', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    const { db } = ctx;
    const what = `${formatCents(c.amount_cents)} de ${monthLabel(c.period)}`;
    // El aviso va antes del UPDATE en el mismo batch y solo se inserta si el cargo seguía pendiente.
    const results = await db.batch(compact([
      notificationsInsert(ctx, user.id, paidNotices(user, c, what), {
        where: 'EXISTS (SELECT 1 FROM charges WHERE id = ?3 AND paid_at IS NULL)', params: [id!],
      }),
      stmt(db, `UPDATE charges SET paid_at = ?, paid_marked_by = ? WHERE id = ? AND paid_at IS NULL RETURNING ${CHARGE_COLS}`,
        ctx.now().toISOString(), user.id, id!),
    ]));
    const updated = results.at(-1)!.results[0] as ChargeRow | undefined;
    return { json: { charge: toCharge(updated ?? c) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/charges/:id/unpay', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    if (c.owner_id !== user.id && !ctx.isAdmin) throw forbidden('Solo el propietario puede desmarcar un pago.');
    const { db } = ctx;
    const pending = `${monthLabel(c.period)} vuelve a estar pendiente: ${formatCents(c.amount_cents)}.`;
    const url = productUrl(c.product_id);
    const results = await db.batch(compact([
      notificationsInsert(ctx, user.id, [
        { userId: c.debtor_id, kind: 'payment_unmarked', url, title: `${user.username} ha desmarcado tu pago de ${c.product}`, body: pending },
        // Si lo hace un admin, también se entera el propietario.
        ...(user.id !== c.owner_id ? [{
          userId: c.owner_id, kind: 'payment_unmarked' as const, url,
          title: `${user.username} ha desmarcado el pago de ${c.debtor} en ${c.product}`, body: pending,
        }] : []),
      ], { where: 'EXISTS (SELECT 1 FROM charges WHERE id = ?3 AND paid_at IS NOT NULL)', params: [id!] }),
      stmt(db, `UPDATE charges SET paid_at = NULL, paid_marked_by = NULL WHERE id = ? RETURNING ${CHARGE_COLS}`, id!),
    ]));
    return { json: { charge: toCharge(results.at(-1)!.results[0] as ChargeRow) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/shares/:id/pay-all', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const s = await first<{ user_id: number; debtor: string; owner_id: number; owner: string; product_id: number; product: string }>(
      db,
      `SELECT s.user_id, d.username AS debtor, p.owner_id, o.username AS owner, p.id AS product_id, p.name AS product
       FROM shares s JOIN products p ON p.id = s.product_id JOIN users d ON d.id = s.user_id JOIN users o ON o.id = p.owner_id
       WHERE s.id = ?`,
      id!,
    );
    if (!s || (s.user_id !== user.id && s.owner_id !== user.id && !ctx.isAdmin)) throw notFound('Participación no encontrada.');
    const now = ctx.now();
    // 1) Cargos pendientes al día y lista de lo que se va a pagar; 2) pago + aviso con ese detalle.
    const pre = compact([chargesInsert(db, await readSync(db, s.owner_id), now)]);
    const [unpaid] = after(await db.batch([
      ...pre,
      stmt(db, 'SELECT id, period, amount_cents FROM charges WHERE share_id = ? AND paid_at IS NULL ORDER BY period', id!),
    ]), pre) as [{ id: number; period: string; amount_cents: number }[]];
    if (unpaid.length === 0) return { json: { paid: 0 } satisfies PayAllResponse };
    const ids = JSON.stringify(unpaid.map((c) => c.id));
    const total = unpaid.reduce((n, c) => n + c.amount_cents, 0);
    const what = unpaid.length === 1
      ? `${formatCents(total)} de ${monthLabel(unpaid[0]!.period)}`
      : `${formatCents(total)} de ${unpaid.length} meses (${monthLabel(unpaid[0]!.period)} a ${monthLabel(unpaid.at(-1)!.period)})`;
    const results = await db.batch(compact([
      notificationsInsert(ctx, user.id, paidNotices(user, { ...s, debtor_id: s.user_id }, what), {
        where: 'EXISTS (SELECT 1 FROM charges WHERE id IN (SELECT value FROM json_each(?3)) AND paid_at IS NULL)', params: [ids],
      }),
      stmt(db, 'UPDATE charges SET paid_at = ?, paid_marked_by = ? WHERE id IN (SELECT value FROM json_each(?)) AND paid_at IS NULL',
        now.toISOString(), user.id, ids),
    ]));
    return { json: { paid: results.at(-1)!.meta.changes } satisfies PayAllResponse };
  });
}
