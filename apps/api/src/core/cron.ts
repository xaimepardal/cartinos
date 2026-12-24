// Cron Trigger (cada 5 min): el trabajo de cada módulo, limpieza y envío de los push pendientes. Todo es idempotente: varias
// ejecuciones (o dos a la vez) no duplican nada.
import { addDays, TIME_ZONE, todayOf, USAGE_RETENTION_DAYS } from '@colegas/shared';
import { activityCron } from './activity.ts';
import { sessionCutoff } from './auth.ts';
import { stmt, type Db } from './d1.ts';
import { CODE_RETENTION_MS } from './email-login.ts';
import { limitAlerts } from './limits.ts';
import { usageTotals } from './usage.ts';
import type { ModuleEnv } from './module.ts';
import { deliverPending, type DeliveryStats } from './push.ts';
import type { FetchFn, Vapid } from './webpush.ts';

export function madridHour(now: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(now));
}

/** `counts`: lo que cuenta cada módulo (avisos creados). */
export type CronResult = { counts: Record<string, number>; purged: number; push: DeliveryStats | null };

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
  const usageFrom = addDays(todayOf(now), -USAGE_RETENTION_DAYS);
  const results = await db.batch([
    // Antes de borrar.
    usageTotals(db),
    stmt(db, 'DELETE FROM sessions WHERE last_seen_at <= ?', sessionCutoff(now)),
    stmt(db, 'DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL)'),
    stmt(db, 'DELETE FROM login_codes WHERE created_at <= ?', new Date(now.getTime() - CODE_RETENTION_MS).toISOString()),
    stmt(db, 'DELETE FROM reports WHERE resolved_at < ?', new Date(now.getTime() - RESOLVED_REPORT_MAX_AGE_MS).toISOString()),
    stmt(db, 'DELETE FROM usage_days WHERE day < ?', usageFrom),
    // Por id, que sigue el orden de llegada: así solo lee lo que borra.
    stmt(db, `DELETE FROM usage_events WHERE id < coalesce((SELECT id FROM usage_events WHERE at >= ? ORDER BY id LIMIT 1), ${Number.MAX_SAFE_INTEGER})`, usageFrom),
    stmt(db, 'DELETE FROM passkey_challenges WHERE expires_at <= ?', now.toISOString()),
    stmt(db, 'DELETE FROM invite_links WHERE expires_at <= ?', now.toISOString()),
    stmt(db, 'DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at < ?',
      new Date(now.getTime() - READ_NOTIFICATION_MAX_AGE_MS).toISOString()),
    stmt(db, `DELETE FROM notifications WHERE id IN (
                SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY id DESC) AS rn FROM notifications
                                WHERE user_id IN (SELECT user_id FROM notifications GROUP BY user_id HAVING count(*) > ?1))
                WHERE rn > ?1)`, MAX_NOTIFICATIONS_PER_USER),
  ]);
  return results.slice(1).reduce((n, r) => n + r.meta.changes, 0);
}

/** El fallo de un módulo no impide que corran los demás ni el envío; al final se relanza para que la ejecución conste como fallida. */
export async function runCron(env: ModuleEnv, vapid: Vapid | null, fetchFn: FetchFn, timeoutMs?: number): Promise<CronResult> {
  const { db } = env;
  const now = env.now();
  const counts: Record<string, number> = {};
  const errors: unknown[] = [];
  const jobs = [{ id: 'limits', cron: limitAlerts }, { id: 'activity', cron: activityCron }, ...env.modules.list];
  for (const { id, cron } of jobs) {
    try {
      Object.assign(counts, await cron?.(env));
    } catch (err) {
      console.error(`cron ${id}:`, err);
      errors.push(err);
    }
  }
  const purged = now.getUTCMinutes() < 5 ? await purge(db, now) : 0;
  let push: DeliveryStats | null = null;
  if (vapid) push = await deliverPending(db, vapid, fetchFn, now, timeoutMs ? { timeoutMs } : {});
  // Sin claves no hay envío: los avisos quedan solo en el historial.
  else await stmt(db, 'UPDATE notifications SET pushed_at = ? WHERE pushed_at IS NULL', now.toISOString()).run();
  if (errors.length > 0) throw errors[0];
  return { counts, purged, push };
}
