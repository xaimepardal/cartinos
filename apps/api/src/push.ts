// Entrega de los avisos pendientes por Web Push, con un presupuesto de subpeticiones (plan gratuito: 50 por invocación).
import type { PushPayload } from '@cartinos/shared';
import type { Db } from './d1.ts';
import { toHex } from './crypto.ts';
import { importVapid, sendPush, vapidAuthorization, type FetchFn, type PushResult, type Vapid } from './webpush.ts';

/** fetch por invocación a servicios push. Deja margen hasta 50. */
export const PUSH_BUDGET = 40;
/** Pasado este tiempo, un aviso ya no se envía (solo queda en el historial). */
export const PUSH_MAX_AGE_MS = 48 * 3600 * 1000;
/** Suscripciones (dispositivos) por usuario; las más antiguas se borran. */
export const MAX_SUBSCRIPTIONS = 10;

export type PushEnv = { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string };

/** Claves VAPID importadas, cacheadas por isolate. null si faltan o no son válidas (la app funciona sin push). */
export function vapidLoader(): (env: PushEnv) => Promise<Vapid | null> {
  let cached: { id: string; vapid: Promise<Vapid | null> } | null = null;
  return (env) => {
    const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv } = env;
    if (!pub || !priv) return Promise.resolve(null);
    const subject = env.VAPID_SUBJECT || 'mailto:admin@example.com';
    const id = `${pub}|${priv}|${subject}`;
    if (cached?.id !== id) {
      cached = {
        id,
        vapid: importVapid(pub, priv, subject).catch((err: Error) => {
          console.error('VAPID no válido:', err.message);
          return null;
        }),
      };
    }
    return cached.vapid;
  };
}

type PendingRow = {
  id: number; kind: string; title: string; body: string; url: string;
  sub_id: number | null; endpoint: string | null; p256dh: string | null; auth: string | null;
};

export type DeliveryStats = { notifications: number; sent: number; gone: number; failed: number; retry: number; fetches: number };

/**
 * Envía los avisos con pushed_at NULL de las últimas 48 h a todas las suscripciones de su usuario, hasta `budget` fetch.
 * Dos consultas: reclamar (marca pushed_at con un token propio, para no duplicar con otra invocación concurrente)
 * y cerrar (pushed_at definitivo; se liberan los no intentados o con todos los envíos en error transitorio;
 * se borran las suscripciones 404/410). Sin suscripciones, el aviso se da por entregado.
 */
export async function deliverPending(db: Db, vapid: Vapid, fetchFn: FetchFn, now: Date, budget = PUSH_BUDGET): Promise<DeliveryStats> {
  const stats: DeliveryStats = { notifications: 0, sent: 0, gone: 0, failed: 0, retry: 0, fetches: 0 };
  const nowIso = now.toISOString();
  const token = `claim:${nowIso}:${toHex(crypto.getRandomValues(new Uint8Array(8)))}`;
  const cutoff = new Date(now.getTime() - PUSH_MAX_AGE_MS).toISOString();
  const [, , claimed] = await db.batch([
    db.prepare('UPDATE notifications SET pushed_at = ? WHERE pushed_at IS NULL AND created_at < ?').bind(nowIso, cutoff),
    db.prepare(
      `UPDATE notifications SET pushed_at = ?1 WHERE id IN (
         SELECT id FROM notifications WHERE pushed_at IS NULL AND created_at >= ?2 ORDER BY id LIMIT ?3)`,
    ).bind(token, cutoff, budget),
    db.prepare(
      `SELECT n.id, n.kind, n.title, n.body, n.url, s.id AS sub_id, s.endpoint, s.p256dh, s.auth
       FROM notifications n LEFT JOIN push_subscriptions s ON s.user_id = n.user_id
       WHERE n.pushed_at = ?1 ORDER BY n.id, s.id`,
    ).bind(token),
  ]);
  const rows = claimed!.results as PendingRow[];
  if (rows.length === 0) return stats;

  const byNotification = Map.groupBy(rows, (r) => r.id);
  const release: number[] = [];
  const gone: number[] = [];
  const auths = new Map<string, Promise<string>>();
  const tasks: Promise<void>[] = [];
  let left = budget;

  for (const [id, group] of byNotification) {
    const subs = group.filter((r) => r.sub_id !== null);
    if (subs.length > left && left < budget) {
      release.push(id);
      continue;
    }
    stats.notifications++;
    const targets = subs.slice(0, left);
    left -= targets.length;
    if (targets.length === 0) continue;
    const n = group[0]!;
    const ref = /[?&]id=(\d+)/.exec(n.url)?.[1] ?? String(n.id);
    const payload = JSON.stringify({ title: n.title, body: n.body, url: n.url, tag: `${n.kind}-${ref}` } satisfies PushPayload);
    tasks.push((async () => {
      const results: PushResult[] = await Promise.all(targets.map(async (s) => {
        const aud = new URL(s.endpoint!).origin;
        let auth = auths.get(aud);
        if (!auth) auths.set(aud, (auth = vapidAuthorization(vapid, s.endpoint!, now)));
        const r = await sendPush(fetchFn, { endpoint: s.endpoint!, p256dh: s.p256dh!, auth: s.auth! }, payload, await auth);
        if (r === 'gone') gone.push(s.sub_id!);
        stats[r === 'ok' ? 'sent' : r]++;
        return r;
      }));
      stats.fetches += targets.length;
      // Solo se reintenta si ningún dispositivo lo recibió y todos los fallos fueron transitorios.
      if (results.every((r) => r === 'retry')) release.push(id);
    })());
  }
  await Promise.all(tasks);

  await db.batch([
    db.prepare('UPDATE notifications SET pushed_at = NULL WHERE pushed_at = ? AND id IN (SELECT value FROM json_each(?))')
      .bind(token, JSON.stringify(release)),
    db.prepare('UPDATE notifications SET pushed_at = ? WHERE pushed_at = ?').bind(nowIso, token),
    db.prepare('DELETE FROM push_subscriptions WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(gone)),
  ]);
  return stats;
}
