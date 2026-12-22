import { lastDuePeriod } from '@colegas/shared/subs';
import type { ChargesPort } from '../../contracts/charges.ts';
import { all, stmt } from '../../core/d1.ts';
import { readSync, syncWrites } from './ledger.ts';

export const chargesPort: ChargesPort = {
  async pending(env, ownerId, debtorIds) {
    const { db } = env;
    const now = env.now();
    const pre = syncWrites(db, await readSync(db, ownerId, now), now);
    if (pre.length > 0) await db.batch(pre);
    const rows = await all<{ id: number; product: string; period: string; debtor: number; owed: number; billing_day: number }>(db,
      `SELECT c.id, p.name AS product, c.period, s.user_id AS debtor, c.amount_cents - c.paid_cents AS owed, p.billing_day
       FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
       WHERE p.owner_id = ?1 AND c.paid_at IS NULL AND c.amount_cents > c.paid_cents AND s.user_id IN (SELECT value FROM json_each(?2))
       ORDER BY p.name COLLATE NOCASE, c.period, s.user_id`, ownerId, JSON.stringify(debtorIds));
    return rows.filter((r) => r.period <= lastDuePeriod(now, r.billing_day))
      .map((r) => ({ id: r.id, product: r.product, period: r.period, debtorId: r.debtor, amountCents: r.owed }));
  },

  settle: ({ db, now }, holder, userId, charges) => [
    // paid_cents es NOT NULL: si un cargo se pagó o cambió de importe entre medias, el NULL hace fallar el batch entero.
    stmt(db, `UPDATE charges SET paid_at = ?1, paid_marked_by = ?2, held_by = ?3,
                paid_cents = CASE WHEN charges.paid_at IS NULL AND charges.amount_cents - charges.paid_cents = j.value ->> '$.amountCents'
                  THEN charges.amount_cents END
              FROM json_each(?4) j WHERE charges.id = j.value ->> '$.id'`, now().toISOString(), userId, holder, JSON.stringify(charges)),
  ],

  release: ({ db }, holder, { sql, params = [] }) => [
    stmt(db, `UPDATE charges SET held_by = NULL, paid_at = NULL, paid_marked_by = NULL, paid_cents = from_credit_cents
              WHERE id IN (${sql}) AND held_by = ?`, ...params, holder),
  ],
};
