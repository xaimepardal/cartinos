// Cron Trigger (cada 5 min): cargos de todos los productos, avisos de día de pago (regla 15) desde las 08:00 de Madrid,
// avisos de pagos agrupados (regla 16) y envío de los push pendientes. 2–7 consultas en total. Todo es idempotente:
// varias ejecuciones (o dos a la vez) no duplican cargos ni avisos.
import { addMonths, formatCents, lastDuePeriod, localDate, TIME_ZONE } from '@colegas/shared';
import { stmt, type Db } from './d1.ts';
import { readSync, syncWrites } from './ledger.ts';
import { clampNotice, productUrl } from './notify.ts';
import { sessionCutoff } from './auth.ts';
import { CODE_RETENTION_MS } from './email-login.ts';
import { digestRead, sendDigests, type EventRow } from './payment-events.ts';
import { deliverPending, type DeliveryStats } from './push.ts';
import type { FetchFn, Vapid } from './webpush.ts';

export const BILLING_NOTICE_HOUR = 8;

export function madridHour(now: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(now));
}

type DueRow = {
  id: number; period: string; amount_cents: number; user_id: number;
  product_id: number; product: string; billing_day: number; owner: string; previous: number;
  /** Regla 31: mes pagado por adelantado cuyo precio subió; amount_cents es solo la diferencia. */
  diff?: number;
};

/** `amount_cents` y `previous` son lo que falta por pagar (importe − pagado). */
export function billingDueText(r: Pick<DueRow, 'product' | 'owner' | 'amount_cents' | 'previous' | 'diff'>): { title: string; body: string } {
  let body = `Envíalle ${formatCents(r.amount_cents)} a ${r.owner}${r.diff ? ' (diferenza por cambio de prezo)' : ''}.`;
  if (r.previous > 0) {
    body += ` Ademais debes ${formatCents(r.previous)} de meses anteriores (total ${formatCents(r.previous + r.amount_cents)}).`;
  }
  return clampNotice(`Hoxe págase ${r.product}`, body);
}

export type CronResult = { billingDue: number; paymentDigests: number; purged: number; push: DeliveryStats | null };

/** Avisos que se conservan por usuario (los más recientes) y antigüedad máxima de los ya leídos (H10). */
export const MAX_NOTIFICATIONS_PER_USER = 500;
export const READ_NOTIFICATION_MAX_AGE_MS = 180 * 24 * 3600 * 1000;

/** /privacidade promete 180 días. */
export const RESOLVED_REPORT_MAX_AGE_MS = 180 * 24 * 3600 * 1000;

/**
 * H5/H10: purga de sesiones cuya cookie ya no existe (400 días sin uso) y de avisos (leídos de más de 180 días y, por usuario, los que
 * pasen de los 500 más recientes). Un batch; el cron lo ejecuta una vez por hora (primer pase de cada hora).
 */
export async function purge(db: Db, now: Date): Promise<number> {
  const results = await db.batch([
    stmt(db, 'DELETE FROM sessions WHERE last_seen_at <= ?', sessionCutoff(now)),
    stmt(db, 'DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL)'),
    stmt(db, 'DELETE FROM login_codes WHERE created_at <= ?', new Date(now.getTime() - CODE_RETENTION_MS).toISOString()),
    stmt(db, 'DELETE FROM reports WHERE resolved_at < ?', new Date(now.getTime() - RESOLVED_REPORT_MAX_AGE_MS).toISOString()),
    stmt(db, 'DELETE FROM passkey_challenges WHERE expires_at <= ?', now.toISOString()),
    stmt(db, 'DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at < ?',
      new Date(now.getTime() - READ_NOTIFICATION_MAX_AGE_MS).toISOString()),
    stmt(db, `DELETE FROM notifications WHERE id IN (
                SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY id DESC) AS rn FROM notifications
                                WHERE user_id IN (SELECT user_id FROM notifications GROUP BY user_id HAVING count(*) > ?1))
                WHERE rn > ?1)`, MAX_NOTIFICATIONS_PER_USER),
  ]);
  return results.reduce((n, r) => n + r.meta.changes, 0);
}

export async function runCron(db: Db, now: Date, vapid: Vapid | null, fetchFn: FetchFn, timeoutMs?: number): Promise<CronResult> {
  const nowIso = now.toISOString();
  const pending = syncWrites(db, await readSync(db, null, now), now);
  const notify = madridHour(now) >= BILLING_NOTICE_HOUR;
  // El día de pago de cualquier producto cae en este mes o en el anterior.
  const minPeriod = addMonths(localDate(now).period, -1);
  const reads = [
    ...pending,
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
  ];
  // Lectura de los avisos de pagos listos (al final del batch, después de generar los cargos).
  const results = await db.batch([...reads, digestRead(db, now)]);
  const events = results.at(-1)!.results as EventRow[];

  let billingDue = 0;
  if (notify) {
    // Solo el cargo del último día de pago ya llegado (hoy o, si el cron se saltó alguna hora o día, antes).
    const due = (results.at(-2)!.results as DueRow[]).filter((r) => r.period === lastDuePeriod(now, r.billing_day));
    if (due.length > 0) {
      const items = due.filter((r) => r.amount_cents > 0).map((r) => ({ c: r.id, u: r.user_id, url: productUrl(r.product_id), ...billingDueText(r) }));
      // Aviso y marca en el mismo batch; la condición notified_at IS NULL evita duplicados con otra ejecución.
      await db.batch([
        stmt(
          db,
          `INSERT INTO notifications (user_id, kind, title, body, url, created_at)
           SELECT j.value ->> '$.u', 'billing_due', j.value ->> '$.title', j.value ->> '$.body', j.value ->> '$.url', ?2
           FROM json_each(?1) j JOIN charges c ON c.id = j.value ->> '$.c' WHERE c.notified_at IS NULL AND c.paid_at IS NULL`,
          JSON.stringify(items), nowIso,
        ),
        stmt(db, 'UPDATE charges SET notified_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND notified_at IS NULL',
          nowIso, JSON.stringify(due.map((r) => r.id))),
      ]);
      billingDue = items.length;
    }
  }

  const paymentDigests = await sendDigests(db, events, now);
  const purged = now.getUTCMinutes() < 5 ? await purge(db, now) : 0;

  if (!vapid) {
    // Sin claves no hay envío: los avisos quedan solo en el historial.
    await stmt(db, 'UPDATE notifications SET pushed_at = ? WHERE pushed_at IS NULL', nowIso).run();
    return { billingDue, paymentDigests, purged, push: null };
  }
  return { billingDue, paymentDigests, purged, push: await deliverPending(db, vapid, fetchFn, now, timeoutMs ? { timeoutMs } : {}) };
}
