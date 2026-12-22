// Cargos de todos los productos, avisos de día de pago (regla 15) desde las 08:00 de Madrid y avisos de pagos agrupados (regla 16).
import { type Text, sentences, moneyText, addMonths, localDate } from '@colegas/shared';
import { lastDuePeriod } from '@colegas/shared/subs';
import { madridHour } from '../../core/cron.ts';
import { stmt } from '../../core/d1.ts';
import type { ModuleEnv } from '../../core/module.ts';
import { compact, notificationsInsert } from '../../core/notify.ts';
import { readSync, syncWrites } from './ledger.ts';
import { digestRead, sendDigests, type EventRow } from './payment-events.ts';
import { productUrl } from './urls.ts';
import { msg } from './i18n.ts';

export const BILLING_NOTICE_HOUR = 8;

type DueRow = {
  id: number; period: string; amount_cents: number; user_id: number;
  product_id: number; product: string; billing_day: number; owner: string; previous: number;
  /** Regla 31: mes pagado por adelantado cuyo precio subió; amount_cents es solo la diferencia. */
  diff?: number;
};

/** `amount_cents` y `previous` son lo que falta por pagar (importe − pagado). */
export function billingDueText(r: Pick<DueRow, 'product' | 'owner' | 'amount_cents' | 'previous' | 'diff'>): { title: Text; body: Text } {
  const pay = { amount: moneyText(r.amount_cents), owner: r.owner };
  const body = sentences(
    r.diff ? msg('Envíalle {amount} a {owner} (diferenza por cambio de prezo).', pay) : msg('Envíalle {amount} a {owner}.', pay),
    r.previous > 0 && msg('Ademais debes {previous} de meses anteriores (total {total}).',
      { previous: moneyText(r.previous), total: moneyText(r.previous + r.amount_cents) }),
  );
  return { title: msg('Hoxe págase {product}', { product: r.product }), body };
}

export async function subsCron(env: ModuleEnv): Promise<{ billingDue: number; paymentDigests: number }> {
  const { db } = env;
  const now = env.now();
  const notify = madridHour(now) >= BILLING_NOTICE_HOUR;
  // El día de pago de cualquier producto cae en este mes o en el anterior.
  const minPeriod = addMonths(localDate(now).period, -1);
  const results = await db.batch([
    ...syncWrites(db, await readSync(db, null, now), now),
    ...(notify ? [stmt(
      db,
      `SELECT c.id, c.period, c.amount_cents - c.paid_cents AS amount_cents, s.user_id, p.id AS product_id, p.name AS product,
              p.billing_day, o.username AS owner, c.paid_cents > c.from_credit_cents AS diff,
              (SELECT coalesce(sum(c2.amount_cents - c2.paid_cents), 0) FROM charges c2
               WHERE c2.share_id = c.share_id AND c2.paid_at IS NULL AND c2.period < c.period) AS previous
       FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id JOIN users o ON o.id = p.owner_id
       WHERE c.notified_at IS NULL AND c.paid_at IS NULL AND c.period >= ?`,
      minPeriod,
    )] : []),
    // Al final del batch, después de generar los cargos.
    digestRead(db, now),
  ]);
  const events = results.at(-1)!.results as EventRow[];

  let billingDue = 0;
  if (notify) {
    // Solo el cargo del último día de pago ya llegado (hoy o, si el cron se saltó alguna hora o día, antes).
    const due = (results.at(-2)!.results as DueRow[]).filter((r) => r.period === lastDuePeriod(now, r.billing_day));
    if (due.length > 0) {
      const items = due.filter((r) => r.amount_cents > 0)
        .map((r) => ({ userId: r.user_id, kind: 'billing_due', url: productUrl(r.product_id), ref: r.id, ...billingDueText(r) }));
      // Aviso y marca en el mismo batch; la condición notified_at IS NULL evita duplicados con otra ejecución.
      await db.batch(compact([
        notificationsInsert(env, null, items, {
          where: "EXISTS (SELECT 1 FROM charges c WHERE c.id = j.value ->> '$.r' AND c.notified_at IS NULL AND c.paid_at IS NULL)",
        }),
        stmt(db, 'UPDATE charges SET notified_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND notified_at IS NULL',
          now.toISOString(), JSON.stringify(due.map((r) => r.id))),
      ]));
      billingDue = items.length;
    }
  }
  return { billingDue, paymentDigests: await sendDigests(env, events) };
}
