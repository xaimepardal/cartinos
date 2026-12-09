import type { Charge, ChargeResponse, PayAllResponse } from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { first, stmt } from '../d1.ts';
import { forbidden, notFound, type Router } from '../http.ts';
import { chargesInsert, readSync } from '../ledger.ts';

type ChargeRow = { id: number; period: string; amount_cents: number; paid_at: string | null };
const CHARGE_COLS = 'id, period, amount_cents, paid_at';

/** Cargo visible para el deudor o el propietario; 404 para cualquier otro. */
async function loadCharge(ctx: Ctx, id: number, userId: number): Promise<ChargeRow & { debtor_id: number; owner_id: number }> {
  const c = await first<ChargeRow & { debtor_id: number; owner_id: number }>(
    ctx.db,
    `SELECT c.id, c.period, c.amount_cents, c.paid_at, s.user_id AS debtor_id, p.owner_id
     FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id WHERE c.id = ?`,
    id,
  );
  if (!c || (c.debtor_id !== userId && c.owner_id !== userId)) throw notFound('Cargo no encontrado.');
  return c;
}

const toCharge = (c: ChargeRow): Charge => ({ id: c.id, period: c.period, amountCents: c.amount_cents, paidAt: c.paid_at });

export function chargeRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/charges/:id/pay', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    const updated = await first<ChargeRow>(
      ctx.db, `UPDATE charges SET paid_at = ?, paid_marked_by = ? WHERE id = ? AND paid_at IS NULL RETURNING ${CHARGE_COLS}`,
      ctx.now().toISOString(), user.id, id!,
    );
    return { json: { charge: toCharge(updated ?? c) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/charges/:id/unpay', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const c = await loadCharge(ctx, id!, user.id);
    if (c.owner_id !== user.id) throw forbidden('Solo el propietario puede desmarcar un pago.');
    const updated = await first<ChargeRow>(
      ctx.db, `UPDATE charges SET paid_at = NULL, paid_marked_by = NULL WHERE id = ? RETURNING ${CHARGE_COLS}`, id!,
    );
    return { json: { charge: toCharge(updated!) } satisfies ChargeResponse };
  });

  router.add('POST', '/api/shares/:id/pay-all', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const s = await first<{ user_id: number; owner_id: number }>(
      db, 'SELECT s.user_id, p.owner_id FROM shares s JOIN products p ON p.id = s.product_id WHERE s.id = ?', id!,
    );
    if (!s || (s.user_id !== user.id && s.owner_id !== user.id)) throw notFound('Participación no encontrada.');
    const now = ctx.now();
    const pending = chargesInsert(db, await readSync(db, user.id), now);
    const results = await db.batch([
      ...(pending ? [pending] : []),
      stmt(db, 'UPDATE charges SET paid_at = ?, paid_marked_by = ? WHERE share_id = ? AND paid_at IS NULL', now.toISOString(), user.id, id!),
    ]);
    return { json: { paid: results.at(-1)!.meta.changes } satisfies PayAllResponse };
  });
}
