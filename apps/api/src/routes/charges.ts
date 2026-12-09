import type { Charge, ChargeResponse, PayAllResponse } from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { get, run, type Db } from '../db.ts';
import { forbidden, notFound, type Router } from '../http.ts';
import { syncCharges } from '../ledger.ts';

type ChargeRow = { id: number; period: string; amount_cents: number; paid_at: string | null; debtor_id: number; owner_id: number };

const CHARGE_SQL = `SELECT c.id, c.period, c.amount_cents, c.paid_at, s.user_id AS debtor_id, p.owner_id
  FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id WHERE c.id = ?`;

/** Cargo visible para el deudor o el propietario; 404 para cualquier otro. */
function loadCharge(db: Db, id: number, userId: number): ChargeRow {
  const c = get<ChargeRow>(db, CHARGE_SQL, id);
  if (!c || (c.debtor_id !== userId && c.owner_id !== userId)) throw notFound('Cargo no encontrado.');
  return c;
}

const toCharge = (c: ChargeRow): Charge => ({ id: c.id, period: c.period, amountCents: c.amount_cents, paidAt: c.paid_at });

export function chargeRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/charges/:id/pay', (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx.app;
    loadCharge(db, id!, user.id);
    run(db, 'UPDATE charges SET paid_at = ?, paid_marked_by = ? WHERE id = ? AND paid_at IS NULL', ctx.app.now().toISOString(), user.id, id!);
    return { json: { charge: toCharge(get<ChargeRow>(db, CHARGE_SQL, id!)!) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/charges/:id/unpay', (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx.app;
    const c = loadCharge(db, id!, user.id);
    if (c.owner_id !== user.id) throw forbidden('Solo el propietario puede desmarcar un pago.');
    run(db, 'UPDATE charges SET paid_at = NULL, paid_marked_by = NULL WHERE id = ?', id!);
    return { json: { charge: toCharge(get<ChargeRow>(db, CHARGE_SQL, id!)!) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/shares/:id/pay-all', (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx.app;
    const s = get<{ user_id: number; owner_id: number }>(
      db, 'SELECT s.user_id, p.owner_id FROM shares s JOIN products p ON p.id = s.product_id WHERE s.id = ?', id!,
    );
    if (!s || (s.user_id !== user.id && s.owner_id !== user.id)) throw notFound('Participación no encontrada.');
    const now = ctx.app.now();
    syncCharges(db, now);
    const { changes } = run(db, 'UPDATE charges SET paid_at = ?, paid_marked_by = ? WHERE share_id = ? AND paid_at IS NULL', now.toISOString(), user.id, id!);
    return { json: { paid: changes } satisfies PayAllResponse };
  });
}
