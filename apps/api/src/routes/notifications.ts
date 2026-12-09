import type { AppNotification, NotificationKind, NotificationListResponse, PushPublicKeyResponse } from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { stmt } from '../d1.ts';
import { HttpError, readJson, type Router } from '../http.ts';
import { MAX_SUBSCRIPTIONS } from '../push.ts';
import { b64uDecode } from '../webpush.ts';

export const NOTIFICATIONS_PAGE = 30;

type NotificationRow = { id: number; kind: NotificationKind; title: string; body: string; url: string; created_at: string; read_at: string | null };

const invalidSubscription = (message: string, field: string) => new HttpError(400, 'invalid_subscription', message, field);

function base64urlBytes(v: unknown, length: number, field: string, check?: (b: Uint8Array) => boolean): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(v)) throw invalidSubscription('Clave no válida.', field);
  let bytes: Uint8Array;
  try {
    bytes = b64uDecode(v);
  } catch {
    throw invalidSubscription('Clave no válida.', field);
  }
  if (bytes.length !== length || (check && !check(bytes))) throw invalidSubscription('Clave no válida.', field);
  return v.replace(/=+$/, '');
}

function parseEndpoint(v: unknown): string {
  let url: URL | null = null;
  try {
    if (typeof v === 'string' && v.length <= 2048) url = new URL(v);
  } catch {}
  if (!url || url.protocol !== 'https:') throw invalidSubscription('El endpoint debe ser una URL https.', 'endpoint');
  return url.href;
}

export function notificationRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/notifications', async (ctx) => {
    const user = requireUser(ctx);
    const raw = ctx.url.searchParams.get('before');
    if (raw !== null && !/^[1-9]\d{0,15}$/.test(raw)) throw new HttpError(400, 'invalid_before', 'Parámetro before no válido.', 'before');
    const before = raw === null ? null : Number(raw);
    const { db } = ctx;
    const [page, unread] = await db.batch([
      stmt(db, `SELECT id, kind, title, body, url, created_at, read_at FROM notifications
                WHERE user_id = ?1 AND (?2 IS NULL OR id < ?2) ORDER BY id DESC LIMIT ?3`, user.id, before, NOTIFICATIONS_PAGE + 1),
      stmt(db, 'SELECT count(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id),
    ]);
    const rows = page!.results as NotificationRow[];
    const notifications: AppNotification[] = rows.slice(0, NOTIFICATIONS_PAGE).map((n) => ({
      id: n.id, kind: n.kind, title: n.title, body: n.body, url: n.url, createdAt: n.created_at, read: n.read_at !== null,
    }));
    const json: NotificationListResponse = {
      notifications,
      unread: (unread!.results[0] as { n: number }).n,
      hasMore: rows.length > NOTIFICATIONS_PAGE,
    };
    return { json };
  });

  router.add('POST', '/api/notifications/read', async (ctx) => {
    const user = requireUser(ctx);
    await stmt(ctx.db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', ctx.now().toISOString(), user.id).run();
    return { status: 204 };
  });

  router.add('GET', '/api/push/public-key', async (ctx) => {
    const publicKey = (await ctx.vapid())?.publicKey;
    if (!publicKey) throw new HttpError(503, 'push_unavailable', 'Las notificaciones push no están configuradas.');
    return { json: { publicKey } satisfies PushPublicKeyResponse, headers: { 'cache-control': 'public, max-age=3600' } };
  });

  /** Alta idempotente por endpoint: si ya existía (aunque fuera de otro usuario del mismo navegador), pasa a este usuario. */
  router.add('POST', '/api/push/subscriptions', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const endpoint = parseEndpoint(body.endpoint);
    const keys = (typeof body.keys === 'object' && body.keys !== null ? body.keys : {}) as Record<string, unknown>;
    const p256dh = base64urlBytes(keys.p256dh, 65, 'keys.p256dh', (b) => b[0] === 4);
    const auth = base64urlBytes(keys.auth, 16, 'keys.auth');
    const { db } = ctx;
    await db.batch([
      stmt(db, `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
                  created_at = excluded.created_at`,
        user.id, endpoint, p256dh, auth, ctx.now().toISOString()),
      stmt(db, `DELETE FROM push_subscriptions WHERE user_id = ?1 AND id NOT IN (
                  SELECT id FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2)`,
        user.id, MAX_SUBSCRIPTIONS),
    ]);
    return { status: 204 };
  });

  router.add('DELETE', '/api/push/subscriptions', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (typeof body.endpoint !== 'string') throw invalidSubscription('Falta el endpoint.', 'endpoint');
    let endpoint = body.endpoint;
    try {
      endpoint = new URL(endpoint).href;
    } catch {}
    await stmt(ctx.db, 'DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', endpoint, user.id).run();
    return { status: 204 };
  });
}
