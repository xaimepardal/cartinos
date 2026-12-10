import { deriveKeys, parseSecret, type Keys } from './crypto.ts';
import { errorReply, HttpError, mediaType, Router, toResponse, type Reply } from './http.ts';
import { authRoutes, loadSession, RateLimiter } from './auth.ts';
import { userRoutes } from './routes/users.ts';
import { productRoutes } from './routes/products.ts';
import { chargeRoutes } from './routes/charges.ts';
import { groupRoutes } from './routes/groups.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { adminRoutes } from './routes/admin.ts';
import { autoBackup } from './backup.ts';
import { madridHour, runCron } from './cron.ts';
import { deliverPending, vapidLoader } from './push.ts';
import type { FetchFn } from './webpush.ts';
import type { AppEnv, Ctx } from './context.ts';

export type AppOptions = {
  /** Reloj inyectable (tests). */
  now?: () => Date;
  /** Intentos por minuto e IP en /auth/key y /auth/register. */
  rateLimit?: number;
  /** fetch hacia los servicios push (tests). */
  pushFetch?: FetchFn;
};

/** Lo que usa la app del ExecutionContext de Workers. */
export type ExecCtx = { waitUntil?(promise: Promise<unknown>): void };

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Respuestas de /api: nunca se interpretan como documento ni se incrustan (imágenes y JSON incluidos). */
const API_SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const router = new Router<Ctx>();
router.add('GET', '/api/health', async () => ({ json: { ok: true } }));
authRoutes(router);
userRoutes(router);
productRoutes(router);
chargeRoutes(router);
groupRoutes(router);
notificationRoutes(router);
adminRoutes(router);

function checkCsrf(req: Request, url: URL): void {
  if (!MUTATING.has(req.method)) return;
  const origin = req.headers.get('origin');
  if (origin !== null && origin !== url.origin) throw new HttpError(403, 'bad_origin', 'Origen no permitido.');
  // DELETE no lleva cuerpo y un DELETE entre orígenes siempre requiere preflight CORS.
  if (req.method === 'DELETE') return;
  const expected = /\/(avatar|image)$/.test(url.pathname) && req.method === 'PUT' ? 'image/webp'
    : url.pathname === '/api/admin/backups/restore-upload' ? 'application/gzip' : 'application/json';
  if (mediaType(req) !== expected) throw new HttpError(415, 'unsupported_media_type', `Se esperaba Content-Type ${expected}.`);
}

export function createApp(opts: AppOptions = {}) {
  const now = opts.now ?? (() => new Date());
  // Estado por isolate: el rate limit es best-effort y las claves derivadas se cachean.
  const limiter = new RateLimiter(opts.rateLimit ?? 10, 60_000, now);
  let cachedKeys: { secret: string; keys: Promise<Keys> } | null = null;
  const loadVapid = vapidLoader();
  const pushFetch: FetchFn = opts.pushFetch ?? ((req) => fetch(req));

  function keysFor(secret: string | undefined): Promise<Keys> {
    if (!cachedKeys || cachedKeys.secret !== secret) {
      let raw;
      try {
        raw = parseSecret(secret);
      } catch (err) {
        throw new HttpError(500, 'misconfigured', (err as Error).message);
      }
      cachedKeys = { secret: secret!, keys: deriveKeys(raw) };
    }
    return cachedKeys.keys;
  }

  return {
    async fetch(request: Request, env: AppEnv, exec?: ExecCtx): Promise<Response> {
      const url = new URL(request.url);
      // Con run_worker_first: ["/api/*"] solo llegan aquí /api/* y lo que no es un asset.
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
      let reply: Reply;
      try {
        const match = router.match(request.method, url.pathname);
        if (!match) throw new HttpError(404, 'not_found', 'Ruta no encontrada.');
        checkCsrf(request, url);
        const ctx: Ctx = {
          db: env.DB, keys: await keysFor(env.CARTINOS_SECRET), now, limiter, req: request, url, user: null, isAdmin: false, sessionHash: null,
          pushPending: false, vapid: () => loadVapid(env), backups: env.BACKUPS ?? null,
        };
        Object.assign(ctx, await loadSession(env.DB, now(), request));
        reply = await match.handler(ctx, match.params);
        // Los avisos ya están en el historial; el push sale después de responder (y si falla, lo reintenta el cron).
        if (ctx.pushPending && exec?.waitUntil) {
          exec.waitUntil((async () => {
            const vapid = await loadVapid(env);
            if (vapid) await deliverPending(env.DB, vapid, pushFetch, now());
          })().catch((err) => console.error('push:', err)));
        }
      } catch (err) {
        reply = errorReply(err);
      }
      reply.headers = { 'cache-control': 'no-store', ...reply.headers, ...API_SECURITY_HEADERS };
      return toResponse(request.method, reply);
    },

    /** Cron Trigger (wrangler.jsonc: cada 5 min). */
    async scheduled(_controller: unknown, env: AppEnv, exec?: ExecCtx): Promise<void> {
      const task = (async () => {
        const t = now();
        try {
          const result = await runCron(env.DB, t, await loadVapid(env), pushFetch);
          if (result.billingDue > 0 || result.paymentDigests > 0 || (result.push?.notifications ?? 0) > 0) console.log('cron', JSON.stringify(result));
        } finally {
          // Regla 22: copia diaria en la hora de las 03:00 de Madrid, aunque falle lo anterior. Corre cada 5 min:
          // autoBackup no hace nada fuera de esa hora ni si ya hay copia automática de hoy.
          if (env.BACKUPS) {
            const backup = await autoBackup(env.DB, env.BACKUPS, t, madridHour(t));
            if (backup) console.log('backup', JSON.stringify(backup));
          }
        }
      })();
      exec?.waitUntil?.(task.catch(() => {}));
      await task;
    },
  };
}
