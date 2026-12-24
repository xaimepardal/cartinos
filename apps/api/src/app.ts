import { deriveKeys, parseSecret, type Keys } from './core/crypto.ts';
import { errorReply, HttpError, mediaType, Router, toResponse, type Reply } from './core/http.ts';
import { authRoutes, loadSession, RateLimiter } from './core/auth.ts';
import { aiRunner } from './core/ai.ts';
import { emailRoutes } from './core/email-login.ts';
import { mailAdmins } from './core/admin-mail.ts';
import { mailer } from './core/mail.ts';
import { passkeyRoutes } from './core/passkeys.ts';
import { userRoutes } from './core/users.ts';
import { notificationRoutes } from './core/notifications.ts';
import { adminRoutes } from './core/admin.ts';
import { releaseReader, releaseRoutes } from './core/releases.ts';
import { adminUserRoutes } from './core/admin-users.ts';
import { accountRoutes } from './core/account.ts';
import { invitationRoutes } from './core/invitations.ts';
import { inviteLinkRoutes } from './core/invite-links.ts';
import { countUsage, usageHits, usageRoutes, usageTracker } from './core/usage.ts';
import { moderationRoutes } from './core/moderation.ts';
import { moveAvatars } from './core/files.ts';
import { autoBackup } from './core/backup.ts';
import { madridHour, runCron } from './core/cron.ts';
import { deliverPending, PUSH_TIMEOUT_MS, vapidLoader } from './core/push.ts';
import type { FetchFn } from './core/webpush.ts';
import type { AppEnv, Ctx } from './core/context.ts';
import type { AppModule, ModuleEnv } from './core/module.ts';
import { langOfHeader } from '@colegas/shared';
import { msg } from './core/i18n.ts';
import { createRegistry, MODULES } from './modules.ts';

export type AppOptions = {
  /** Reloj inyectable (tests). */
  now?: () => Date;
  /** Intentos por minuto e IP en cada ruta de /auth. */
  rateLimit?: number;
  /** fetch hacia los servicios push (tests). */
  pushFetch?: FetchFn;
  /** fetch hacia Resend (tests). */
  mailFetch?: FetchFn;
  /** fetch hacia GitHub (tests). */
  githubFetch?: FetchFn;
  /** Tiempo máximo de cada envío push (tests; por defecto PUSH_TIMEOUT_MS). */
  pushTimeoutMs?: number;
  /** Módulos activos (por defecto, todos). */
  modules?: readonly AppModule[];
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

const CORE_ROUTES = [
  authRoutes, emailRoutes, passkeyRoutes, userRoutes, notificationRoutes, adminRoutes, adminUserRoutes, accountRoutes, invitationRoutes, inviteLinkRoutes, moderationRoutes, usageRoutes, releaseRoutes,
];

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

function checkCsrf(req: Request, url: URL, accept: readonly string[]): void {
  if (!MUTATING.has(req.method)) return;
  // I1: los navegadores modernos marcan las peticiones entre sitios aunque no manden Origin.
  if (req.headers.get('sec-fetch-site') === 'cross-site') throw new HttpError(403, 'bad_origin', msg('Orixe non permitida.'));
  const origin = req.headers.get('origin');
  if (origin !== null && origin !== url.origin) throw new HttpError(403, 'bad_origin', msg('Orixe non permitida.'));
  // DELETE no lleva cuerpo y un DELETE entre orígenes siempre requiere preflight CORS.
  if (req.method === 'DELETE') return;
  if (!accept.includes(mediaType(req))) throw new HttpError(415, 'unsupported_media_type', msg('Agardábase Content-Type {types}.', { types: accept.join(', ') }));
}

/** Regla 37: sen aceptar as condicións vixentes só se pode ler, saír e eliminar a conta. */
function checkTerms(ctx: Ctx): void {
  if (!ctx.user || ctx.termsAccepted || !MUTATING.has(ctx.req.method)) return;
  if (/^\/api\/(auth|push)\/|^\/api\/me\/(terms|delete)$/.test(ctx.url.pathname)) return;
  throw new HttpError(403, 'terms_required', msg('Antes tes que aceptar as condicións de uso.'));
}

export function createApp(opts: AppOptions = {}) {
  const modules = createRegistry(opts.modules ?? MODULES);
  const router = new Router<Ctx>();
  router.add('GET', '/api/health', async () => ({ json: { ok: true } }));
  for (const add of CORE_ROUTES) add(router);
  for (const m of modules.list) m.routes(router);
  const tracker = usageTracker(modules);
  const now = opts.now ?? (() => new Date());
  // Estado por isolate: el rate limit es best-effort y las claves derivadas se cachean.
  const limiter = new RateLimiter(opts.rateLimit ?? 10, 60_000, now);
  let cachedKeys: { secret: string; keys: Promise<Keys> } | null = null;
  const loadVapid = vapidLoader();
  const pushFetch: FetchFn = opts.pushFetch ?? ((req) => fetch(req));
  const mailFetch: FetchFn = opts.mailFetch ?? ((req) => fetch(req));
  const githubFetch: FetchFn = opts.githubFetch ?? ((req) => fetch(req));
  const pushTimeoutMs = opts.pushTimeoutMs ?? PUSH_TIMEOUT_MS;

  function keysFor(secret: string | undefined): Promise<Keys> {
    if (!cachedKeys || cachedKeys.secret !== secret) {
      let raw;
      try {
        raw = parseSecret(secret);
      } catch (err) {
        // I4: el detalle va al log, no a la respuesta.
        console.error('configuración:', (err as Error).message);
        throw new HttpError(500, 'misconfigured', msg('Erro de configuración do servidor.'));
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
      let lang = langOfHeader(request.headers.get('accept-language'));
      /** Regla 41: lo que se apunta tras responder. */
      let usage: { ctx: Ctx; key: string } | null = null;
      try {
        const match = router.match(request.method, url.pathname);
        if (!match) throw new HttpError(404, 'not_found', msg('Ruta non atopada.'));
        checkCsrf(request, url, match.accept);
        const ctx: Ctx = {
          db: env.DB, modules, keys: await keysFor(env.COLEGAS_SECRET), now, limiter, req: request, url, user: null, isAdmin: false, hasEmail: false, termsAccepted: false, sessionHash: null, renewCookie: null, lang,
          pushPending: false, usage: [], vapid: () => loadVapid(env), backups: env.BACKUPS ?? null, files: env.FILES ?? null, ai: aiRunner(env),
          sendMail: mailer(env, mailFetch), readRelease: releaseReader(env, githubFetch),
        };
        Object.assign(ctx, await loadSession(env.DB, now(), request));
        ({ renewCookie, lang } = ctx);
        checkTerms(ctx);
        usage = { ctx, key: match.key };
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
        reply = errorReply(err, lang);
      }
      if (usage && exec?.waitUntil) {
        const hits = usageHits(tracker, usage.ctx, usage.key, reply);
        if (hits.length > 0) exec.waitUntil(countUsage(usage.ctx, hits).catch((err) => console.error('uso:', err)));
      }
      reply.headers = { 'cache-control': 'no-store', ...(renewCookie ? { 'set-cookie': renewCookie } : {}), ...reply.headers, ...API_SECURITY_HEADERS };
      return toResponse(request.method, reply);
    },

    /** Cron Trigger (wrangler.jsonc: cada 5 min). */
    async scheduled(_controller: unknown, env: AppEnv, exec?: ExecCtx): Promise<void> {
      const t = now();
      const job = (): ModuleEnv => ({ db: env.DB, modules, now: () => t, pushPending: false });
      const cron = (async () => {
        const result = await runCron(job(), await loadVapid(env), pushFetch, pushTimeoutMs);
        if (Object.values(result.counts).some((n) => n > 0) || result.purged > 0 || (result.push?.notifications ?? 0) > 0) {
          console.log('cron', JSON.stringify(result));
        }
      })();
      // Regla 22: copia diaria en la hora de las 03:00 de Madrid. Corre cada 5 min: autoBackup no hace nada fuera de esa
      // hora ni si ya hay copia automática de hoy. H4: va en paralelo y no depende de que runCron termine (ni bien ni a tiempo).
      const backup = (async () => {
        if (!env.BACKUPS) return;
        const info = await autoBackup(job(), env.BACKUPS, madridHour(t));
        if (info) console.log('backup', JSON.stringify(info));
      })();
      const files = env.FILES ? moveAvatars(env.DB, env.FILES) : Promise.resolve(0);
      const mails = env.APP_ORIGIN ? mailAdmins(env.DB, t, env.APP_ORIGIN, mailer(env, mailFetch)) : Promise.resolve(0);
      const task = Promise.allSettled([cron, backup, files, mails]).then((results) => {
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
