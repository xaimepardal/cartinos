import type { AppNotification, NotificationListResponse, NotificationSettings, PushPublicKeyResponse, Text } from '@colegas/shared';
import { requireUser, type Ctx } from './context.ts';
import { all, run, stmt } from './d1.ts';
import { HttpError, readJson, type Router } from './http.ts';
import { MAX_SUBSCRIPTIONS } from './push.ts';
import { b64uDecode, isAllowedPushEndpoint } from './webpush.ts';
import { msg } from './i18n.ts';

export const NOTIFICATIONS_PAGE = 30;

type NotificationRow = { id: number; kind: string; title: string; body: string; url: string; created_at: string; read_at: string | null };

const invalidSubscription = (message: Text, field: string) => new HttpError(400, 'invalid_subscription', message, field);

function base64urlBytes(v: unknown, length: number, field: string, check?: (b: Uint8Array) => boolean): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(v)) throw invalidSubscription(msg('Clave non válida.'), field);
  let bytes: Uint8Array;
  try {
    bytes = b64uDecode(v);
  } catch {
    throw invalidSubscription(msg('Clave non válida.'), field);
  }
  if (bytes.length !== length || (check && !check(bytes))) throw invalidSubscription(msg('Clave non válida.'), field);
  return v.replace(/=+$/, '');
}

/** H2: solo URLs https de los servicios push de los navegadores (ver isAllowedPushEndpoint). */
function parseEndpoint(v: unknown): string {
  let url: URL | null = null;
  try {
    if (typeof v === 'string' && v.length <= 2048) url = new URL(v);
  } catch {}
  if (!url || !isAllowedPushEndpoint(url.href)) {
    throw new HttpError(400, 'invalid_endpoint', msg('O endpoint debe ser unha URL https dun servizo push coñecido.'), 'endpoint');
  }
  return url.href;
}

/** p256dh tiene que ser un punto válido de P-256 (si no, cifrar fallaría en cada envío). */
async function checkP256(b64: string): Promise<void> {
  try {
    await crypto.subtle.importKey('raw', b64uDecode(b64), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch {
    throw invalidSubscription(msg('Clave non válida.'), 'keys.p256dh');
  }
}

/** Página de avisos de `userId` anterior a ?before=. */
export async function notificationPage(ctx: Ctx, userId: number): Promise<NotificationListResponse> {
  const raw = ctx.url.searchParams.get('before');
  if (raw !== null && !/^[1-9]\d{0,15}$/.test(raw)) throw new HttpError(400, 'invalid_before', msg('Parámetro before non válido.'), 'before');
  const before = raw === null ? null : Number(raw);
  const { db } = ctx;
  const [page, unread] = await db.batch([
    stmt(db, `SELECT id, kind, title, body, url, created_at, read_at FROM notifications
              WHERE user_id = ?1 AND (?2 IS NULL OR id < ?2) ORDER BY id DESC LIMIT ?3`, userId, before, NOTIFICATIONS_PAGE + 1),
    stmt(db, 'SELECT count(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId),
  ]);
  const rows = page!.results as NotificationRow[];
  const notifications: AppNotification[] = rows.slice(0, NOTIFICATIONS_PAGE).map((n) => ({
    id: n.id, kind: n.kind, title: n.title, body: n.body, url: n.url, createdAt: n.created_at, read: n.read_at !== null,
  }));
  return {
    notifications,
    unread: (unread!.results[0] as { n: number }).n,
    hasMore: rows.length > NOTIFICATIONS_PAGE,
  };
}

/** Regla 42: qué tipos de aviso recibe `userId`. */
export async function notificationSettings({ db, modules }: Ctx, userId: number): Promise<NotificationSettings> {
  const muted = new Set((await all<{ topic: string }>(db, 'SELECT topic FROM notification_mutes WHERE user_id = ?', userId)).map((r) => r.topic));
  return { topics: Object.fromEntries(modules.topics.map((t) => [t, !muted.has(t)])) };
}

export async function setNotificationTopic(ctx: Ctx, userId: number): Promise<void> {
  const { topic, enabled } = await readJson(ctx.req);
  if (typeof topic !== 'string' || !ctx.modules.topics.includes(topic)) throw new HttpError(400, 'invalid_topic', msg('Tipo de aviso non válido.'), 'topic');
  if (typeof enabled !== 'boolean') throw new HttpError(400, 'invalid_enabled', msg('Agardábase true ou false.'), 'enabled');
  await run(ctx.db, enabled ? 'DELETE FROM notification_mutes WHERE user_id = ? AND topic = ?' : 'INSERT OR IGNORE INTO notification_mutes (user_id, topic) VALUES (?, ?)', userId, topic);
}

export function notificationRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/notifications', async (ctx) => ({ json: await notificationPage(ctx, requireUser(ctx).id) }));

  router.add('GET', '/api/me/notification-settings', async (ctx) => ({ json: await notificationSettings(ctx, requireUser(ctx).id) }));

  router.add('PUT', '/api/me/notification-settings', async (ctx) => {
    await setNotificationTopic(ctx, requireUser(ctx).id);
    return { status: 204 };
  });

  router.add('POST', '/api/notifications/read', async (ctx) => {
    const user = requireUser(ctx);
    await stmt(ctx.db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', ctx.now().toISOString(), user.id).run();
    return { status: 204 };
  });

  router.add('GET', '/api/push/public-key', async (ctx) => {
    const publicKey = (await ctx.vapid())?.publicKey;
    if (!publicKey) throw new HttpError(503, 'push_unavailable', msg('As notificacións push non están configuradas.'));
    return { json: { publicKey } satisfies PushPublicKeyResponse, headers: { 'cache-control': 'public, max-age=3600' } };
  });

  /**
   * Alta idempotente por endpoint. Si ya existía de otro usuario, solo pasa a este si coinciden p256dh y auth (mismo
   * navegador, otra cuenta); si no, 409 (H11: conocer el endpoint de otro no basta para quedárselo).
   */
  router.add('POST', '/api/push/subscriptions', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const endpoint = parseEndpoint(body.endpoint);
    const keys = (typeof body.keys === 'object' && body.keys !== null ? body.keys : {}) as Record<string, unknown>;
    const p256dh = base64urlBytes(keys.p256dh, 65, 'keys.p256dh', (b) => b[0] === 4);
    const auth = base64urlBytes(keys.auth, 16, 'keys.auth');
    await checkP256(p256dh);
    const { db } = ctx;
    const [upsert] = await db.batch([
      stmt(db, `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
                  created_at = excluded.created_at
                WHERE push_subscriptions.user_id = excluded.user_id
                   OR (push_subscriptions.p256dh = excluded.p256dh AND push_subscriptions.auth = excluded.auth)
                RETURNING id`,
        user.id, endpoint, p256dh, auth, ctx.now().toISOString()),
      stmt(db, `DELETE FROM push_subscriptions WHERE user_id = ?1 AND id NOT IN (
                  SELECT id FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2)`,
        user.id, MAX_SUBSCRIPTIONS),
    ]);
    if (upsert!.results.length === 0) throw new HttpError(409, 'subscription_conflict', msg('Ese endpoint xa está rexistrado con outras claves.'), 'endpoint');
    return { status: 204 };
  });

  router.add('DELETE', '/api/push/subscriptions', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (typeof body.endpoint !== 'string') throw invalidSubscription(msg('Falta o endpoint.'), 'endpoint');
    let endpoint = body.endpoint;
    try {
      endpoint = new URL(endpoint).href;
    } catch {}
    await stmt(ctx.db, 'DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', endpoint, user.id).run();
    return { status: 204 };
  });
}
