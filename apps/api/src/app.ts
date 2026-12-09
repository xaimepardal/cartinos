import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Db } from './db.ts';
import { deriveKeys } from './crypto.ts';
import { errorReply, HttpError, mediaType, Router, send, type Reply } from './http.ts';
import { authRoutes, loadSession, RateLimiter } from './auth.ts';
import { userRoutes } from './routes/users.ts';
import { productRoutes } from './routes/products.ts';
import { chargeRoutes } from './routes/charges.ts';
import { serveStatic } from './static.ts';
import type { AppState, Ctx } from './context.ts';

export type AppOptions = {
  db: Db;
  now?: () => Date;
  secret: Buffer;
  publicUrl?: string;
  staticDir?: string;
  /** Usar X-Forwarded-For para el rate limit (detrás de un proxy de confianza). */
  trustProxy?: boolean;
  /** Intentos por minuto e IP en /auth/key y /auth/register. */
  rateLimit?: number;
};

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createApp(opts: AppOptions): (req: IncomingMessage, res: ServerResponse) => void {
  const now = opts.now ?? (() => new Date());
  const publicUrl = (opts.publicUrl ?? 'http://localhost:4321').replace(/\/+$/, '');
  const app: AppState = {
    db: opts.db,
    now,
    keys: deriveKeys(opts.secret),
    publicUrl,
    secureCookies: publicUrl.startsWith('https:'),
    trustProxy: opts.trustProxy ?? false,
    limiter: new RateLimiter(opts.rateLimit ?? 10, 60_000, now),
  };
  const publicOrigin = new URL(publicUrl).origin;

  const router = new Router<Ctx>();
  router.add('GET', '/api/health', () => ({ json: { ok: true } }));
  authRoutes(router);
  userRoutes(router);
  productRoutes(router);
  chargeRoutes(router);

  function checkCsrf(req: IncomingMessage, path: string): void {
    if (!MUTATING.has(req.method ?? '')) return;
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let host: string | null = null;
      try {
        host = new URL(origin).host;
      } catch {}
      if (origin !== publicOrigin && host !== req.headers.host) throw new HttpError(403, 'bad_origin', 'Origen no permitido.');
    }
    // DELETE no lleva cuerpo y un DELETE entre orígenes siempre requiere preflight CORS.
    if (req.method === 'DELETE') return;
    const expected = /\/(avatar|image)$/.test(path) && req.method === 'PUT' ? 'image/webp' : 'application/json';
    if (mediaType(req) !== expected) throw new HttpError(415, 'unsupported_media_type', `Se esperaba Content-Type ${expected}.`);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/api') {
      if (opts.staticDir) return serveStatic(opts.staticDir, req, res, url.pathname);
      return send(req, res, { status: 404, body: Buffer.from('Not found'), headers: { 'content-type': 'text/plain' } });
    }
    let reply: Reply;
    try {
      const match = router.match(req.method ?? 'GET', url.pathname);
      if (!match) throw new HttpError(404, 'not_found', 'Ruta no encontrada.');
      checkCsrf(req, url.pathname);
      const ctx: Ctx = { app, req, res, url, user: null, sessionHash: null };
      const session = loadSession(app, req);
      if (session) Object.assign(ctx, session);
      reply = await match.handler(ctx, match.params);
    } catch (err) {
      reply = errorReply(err);
    }
    reply.headers = { 'cache-control': 'no-store', ...reply.headers };
    if (!res.headersSent) send(req, res, reply);
  }

  return (req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) res.writeHead(500).end();
    });
  };
}
