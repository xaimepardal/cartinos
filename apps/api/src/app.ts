import { TICKET_TYPES } from '@colegas/shared';
import { deriveKeys, parseSecret, type Keys } from './crypto.ts';
import { errorReply, HttpError, mediaType, Router, toResponse, type Reply } from './http.ts';
import { authRoutes, loadSession, RateLimiter } from './auth.ts';
import { emailRoutes } from './email-login.ts';
import { mailer } from './mail.ts';
import { passkeyRoutes } from './passkeys.ts';
import { userRoutes } from './routes/users.ts';
import { productRoutes } from './routes/products.ts';
import { chargeRoutes } from './routes/charges.ts';
import { notificationRoutes } from './routes/notifications.ts';
import { adminRoutes } from './routes/admin.ts';
import { adminUserRoutes } from './routes/admin-users.ts';
import { accountRoutes } from './account.ts';
import { vpnRoutes } from './routes/vpn.ts';
import { calendarRoutes } from './routes/calendars.ts';
import { potRoutes } from './routes/pots.ts';
import { invitationRoutes } from './routes/invitations.ts';
import { moderationRoutes } from './routes/moderation.ts';
import { moveAvatars } from './files.ts';
import { autoBackup } from './backup.ts';
import { madridHour, runCron } from './cron.ts';
import { deliverPending, PUSH_TIMEOUT_MS, vapidLoader } from './push.ts';
import type { FetchFn } from './webpush.ts';
import type { AppEnv, Ctx } from './context.ts';

export type AppOptions = {
  /** Reloj inyectable (tests). */
  now?: () => Date;
  /** Intentos por minuto e IP en cada ruta de /auth. */
  rateLimit?: number;
  /** fetch hacia los servicios push (tests). */
  pushFetch?: FetchFn;
  /** fetch hacia Resend (tests). */
  mailFetch?: FetchFn;
  /** Tiempo máximo de cada envío push (tests; por defecto PUSH_TIMEOUT_MS). */
  pushTimeoutMs?: number;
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
emailRoutes(router);
passkeyRoutes(router);
userRoutes(router);
productRoutes(router);
chargeRoutes(router);
notificationRoutes(router);
adminRoutes(router);
adminUserRoutes(router);
vpnRoutes(router);
accountRoutes(router);
calendarRoutes(router);
potRoutes(router);
invitationRoutes(router);
moderationRoutes(router);

/** Digital Asset Links: sen el, a TWA de Android mostra a barra de URL. */
function assetLinks(env: AppEnv): Response {
  const fingerprints = (env.ANDROID_CERT_SHA256 ?? '').split(',').map((f) => f.trim().toUpperCase()).filter(Boolean);
  if (!env.ANDROID_PACKAGE || fingerprints.length === 0) return new Response('Not found', { status: 404 });
  const body = [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: env.ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints },
  }];
  return Response.json(body, { headers: { 'cache-control': 'public, max-age=3600', ...API_SECURITY_HEADERS } });
}

function checkCsrf(req: Request, url: URL): void {
  if (!MUTATING.has(req.method)) return;
  // I1: los navegadores modernos marcan las peticiones entre sitios aunque no manden Origin.
  if (req.headers.get('sec-fetch-site') === 'cross-site') throw new HttpError(403, 'bad_origin', 'Orixe non permitida.');
  const origin = req.headers.get('origin');
  if (origin !== null && origin !== url.origin) throw new HttpError(403, 'bad_origin', 'Orixe non permitida.');
  // DELETE no lleva cuerpo y un DELETE entre orígenes siempre requiere preflight CORS.
  if (req.method === 'DELETE') return;
  if (req.method === 'PUT' && /\/ticket$/.test(url.pathname)) {
    if (!(TICKET_TYPES as readonly string[]).includes(mediaType(req))) throw new HttpError(415, 'unsupported_media_type', 'Agardábase PDF, JPEG ou PNG.');
    return;
  }
  const expected = /\/(avatar|image)$/.test(url.pathname) && req.method === 'PUT' ? 'image/webp'
    : url.pathname === '/api/admin/backups/restore-upload' ? 'application/gzip' : 'application/json';
  if (mediaType(req) !== expected) throw new HttpError(415, 'unsupported_media_type', `Agardábase Content-Type ${expected}.`);
}

/** Regla 37: sen aceptar as condicións vixentes só se pode ler, saír e eliminar a conta. */
function checkTerms(ctx: Ctx): void {
  if (!ctx.user || ctx.termsAccepted || !MUTATING.has(ctx.req.method)) return;
  if (/^\/api\/(auth|push)\/|^\/api\/me\/(terms|delete)$/.test(ctx.url.pathname)) return;
  throw new HttpError(403, 'terms_required', 'Antes tes que aceptar as condicións de uso.');
}

export function createApp(opts: AppOptions = {}) {
  const now = opts.now ?? (() => new Date());
  // Estado por isolate: el rate limit es best-effort y las claves derivadas se cachean.
  const limiter = new RateLimiter(opts.rateLimit ?? 10, 60_000, now);
  let cachedKeys: { secret: string; keys: Promise<Keys> } | null = null;
  const loadVapid = vapidLoader();
  const pushFetch: FetchFn = opts.pushFetch ?? ((req) => fetch(req));
  const mailFetch: FetchFn = opts.mailFetch ?? ((req) => fetch(req));
  const pushTimeoutMs = opts.pushTimeoutMs ?? PUSH_TIMEOUT_MS;

  function keysFor(secret: string | undefined): Promise<Keys> {
    if (!cachedKeys || cachedKeys.secret !== secret) {
      let raw;
      try {
        raw = parseSecret(secret);
      } catch (err) {
        // I4: el detalle va al log, no a la respuesta.
        console.error('configuración:', (err as Error).message);
        throw new HttpError(500, 'misconfigured', 'Erro de configuración do servidor.');
      }
      cachedKeys = { secret: secret!, keys: deriveKeys(raw) };
    }
    return cachedKeys.keys;
  }

  return {
    async fetch(request: Request, env: AppEnv, exec?: ExecCtx): Promise<Response> {
      const url = new URL(request.url);
      // Con run_worker_first: ["/api/*"] solo llegan aquí /api/* y lo que no es un asset.
      if (url.pathname === '/.well-known/assetlinks.json') return assetLinks(env);
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
      let reply: Reply;
      let renewCookie: string | null = null;
      try {
        const match = router.match(request.method, url.pathname);
        if (!match) throw new HttpError(404, 'not_found', 'Ruta non atopada.');
        checkCsrf(request, url);
        const ctx: Ctx = {
          db: env.DB, keys: await keysFor(env.COLEGAS_SECRET), now, limiter, req: request, url, user: null, isAdmin: false, hasEmail: false, termsAccepted: false, sessionHash: null, renewCookie: null,
          pushPending: false, vapid: () => loadVapid(env), backups: env.BACKUPS ?? null, files: env.FILES ?? null,
          sendMail: mailer(env, mailFetch),
        };
        Object.assign(ctx, await loadSession(env.DB, now(), request));
        renewCookie = ctx.renewCookie;
        checkTerms(ctx);
        reply = await match.handler(ctx, match.params);
        // Los avisos ya están en el historial; el push sale después de responder (y si falla, lo reintenta el cron).
        if (ctx.pushPending && exec?.waitUntil) {
          exec.waitUntil((async () => {
            const vapid = await loadVapid(env);
            if (!vapid) return console.warn('push: sen claves VAPID; os avisos quedan só no historial');
            const stats = await deliverPending(env.DB, vapid, pushFetch, now(), { timeoutMs: pushTimeoutMs });
            console.log('push', JSON.stringify(stats));
          })().catch((err) => console.error('push:', err)));
        }
      } catch (err) {
        reply = errorReply(err);
      }
      reply.headers = { 'cache-control': 'no-store', ...(renewCookie ? { 'set-cookie': renewCookie } : {}), ...reply.headers, ...API_SECURITY_HEADERS };
      return toResponse(request.method, reply);
    },

    /** Cron Trigger (wrangler.jsonc: cada 5 min). */
    async scheduled(_controller: unknown, env: AppEnv, exec?: ExecCtx): Promise<void> {
      const t = now();
      const cron = (async () => {
        const result = await runCron(env.DB, t, await loadVapid(env), pushFetch, pushTimeoutMs);
        if (result.billingDue > 0 || result.paymentDigests > 0 || result.purged > 0 || (result.push?.notifications ?? 0) > 0) {
          console.log('cron', JSON.stringify(result));
        }
      })();
      // Regla 22: copia diaria en la hora de las 03:00 de Madrid. Corre cada 5 min: autoBackup no hace nada fuera de esa
      // hora ni si ya hay copia automática de hoy. H4: va en paralelo y no depende de que runCron termine (ni bien ni a tiempo).
      const backup = (async () => {
        if (!env.BACKUPS) return;
        const info = await autoBackup(env.DB, env.BACKUPS, t, madridHour(t));
        if (info) console.log('backup', JSON.stringify(info));
      })();
      const files = env.FILES ? moveAvatars(env.DB, env.FILES) : Promise.resolve(0);
      const task = Promise.allSettled([cron, backup, files]).then((results) => {
        const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        for (const f of failed) console.error('cron:', f.reason);
        // Se relanza para que Cloudflare marque la ejecución como fallida.
        if (failed.length > 0) throw failed[0]!.reason;
      });
      exec?.waitUntil?.(task.catch(() => {}));
      await task;
    },
  };
}
