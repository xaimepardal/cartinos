import type { IncomingMessage } from 'node:http';
import { normalizeUsername, validateUsername, type KeyLoginResponse, type RegisterResponse, type RotateKeyResponse } from '@cartinos/shared';
import { requireUser, type AppState, type Ctx } from './context.ts';
import { get, run, tx } from './db.ts';
import { accessLink, keyLookup, newAccessKey, randomToken, sha256 } from './crypto.ts';
import { badRequest, HttpError, parseCookies, readJson, type Reply, type Router } from './http.ts';
import { toUserPublic, USER_COLS, type UserRow } from './model.ts';

export const SESSION_COOKIE = 'cartinos_session';
const SESSION_MAX_AGE = 365 * 24 * 3600;
const TOUCH_INTERVAL_MS = 24 * 3600 * 1000;

/** Ventana fija por clave (IP), en memoria. */
export class RateLimiter {
  #hits = new Map<string, { count: number; resetAt: number }>();
  #limit: number;
  #windowMs: number;
  #now: () => Date;

  constructor(limit: number, windowMs: number, now: () => Date) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = now;
  }

  check(key: string): void {
    const t = this.#now().getTime();
    if (this.#hits.size > 10_000) for (const [k, v] of this.#hits) if (v.resetAt <= t) this.#hits.delete(k);
    const entry = this.#hits.get(key);
    if (!entry || entry.resetAt <= t) {
      this.#hits.set(key, { count: 1, resetAt: t + this.#windowMs });
      return;
    }
    if (++entry.count > this.#limit) throw new HttpError(429, 'rate_limited', 'Demasiados intentos. Espera un minuto.');
  }
}

function clientIp(app: AppState, req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  if (app.trustProxy && typeof fwd === 'string') return fwd.split(',')[0]!.trim();
  return req.socket.remoteAddress ?? 'unknown';
}

export function loadSession(app: AppState, req: IncomingMessage): { user: UserRow; sessionHash: string } | null {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  const hash = sha256(token);
  const row = get<UserRow & { last_seen_at: string }>(
    app.db,
    `SELECT u.id, u.username, u.avatar_updated_at, s.last_seen_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    hash,
  );
  if (!row) return null;
  const now = app.now();
  if (now.getTime() - Date.parse(row.last_seen_at) > TOUCH_INTERVAL_MS) {
    run(app.db, 'UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now.toISOString(), hash);
  }
  const { last_seen_at: _, ...user } = row;
  return { user, sessionHash: hash };
}

function sessionCookie(app: AppState, token: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${app.secureCookies ? '; Secure' : ''}`;
}

function createSession(ctx: Ctx, userId: number): string {
  const token = randomToken();
  const ts = ctx.app.now().toISOString();
  const ua = (ctx.req.headers['user-agent'] ?? '').slice(0, 200) || null;
  run(ctx.app.db, 'INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?)', sha256(token), userId, ts, ts, ua);
  return sessionCookie(ctx.app, token, SESSION_MAX_AGE);
}

export const isUniqueViolation = (err: unknown): boolean => err instanceof Error && /UNIQUE constraint failed/.test(err.message);

export const usernameTaken = (): HttpError => new HttpError(409, 'username_taken', 'Ese nombre de usuario ya existe.', 'username');

export function authRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/auth/register', async (ctx): Promise<Reply> => {
    ctx.app.limiter.check(`register:${clientIp(ctx.app, ctx.req)}`);
    const body = await readJson(ctx.req);
    const invalid = validateUsername(body.username);
    if (invalid) throw badRequest(invalid);
    const username = normalizeUsername(body.username as string);
    const { db } = ctx.app;
    const key = newAccessKey(ctx.app.keys);
    try {
      const { user, cookie } = tx(db, () => {
        const { lastId } = run(db, 'INSERT INTO users (username, access_key_lookup, access_key_enc, created_at) VALUES (?, ?, ?, ?)', username, key.lookup, key.enc, ctx.app.now().toISOString());
        return { user: get<UserRow>(db, `SELECT ${USER_COLS} FROM users WHERE id = ?`, lastId)!, cookie: createSession(ctx, lastId) };
      });
      const json: RegisterResponse = { user: toUserPublic(user), accessLink: accessLink(ctx.app.publicUrl, key.key) };
      return { status: 201, json, headers: { 'set-cookie': cookie } };
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
  });

  router.add('POST', '/api/auth/key', async (ctx): Promise<Reply> => {
    ctx.app.limiter.check(`key:${clientIp(ctx.app, ctx.req)}`);
    const { key } = await readJson(ctx.req);
    const user = typeof key === 'string' && key.length > 0 && key.length <= 100
      ? get<UserRow>(ctx.app.db, `SELECT ${USER_COLS} FROM users WHERE access_key_lookup = ?`, keyLookup(ctx.app.keys, key))
      : undefined;
    if (!user) throw new HttpError(401, 'invalid_key', 'Enlace de acceso no válido.');
    const json: KeyLoginResponse = { user: toUserPublic(user) };
    return { json, headers: { 'set-cookie': createSession(ctx, user.id) } };
  });

  router.add('POST', '/api/auth/key/rotate', (ctx): Reply => {
    const user = requireUser(ctx);
    const { db } = ctx.app;
    const key = newAccessKey(ctx.app.keys);
    tx(db, () => {
      run(db, 'UPDATE users SET access_key_lookup = ?, access_key_enc = ? WHERE id = ?', key.lookup, key.enc, user.id);
      run(db, 'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', user.id, ctx.sessionHash!);
    });
    const json: RotateKeyResponse = { accessLink: accessLink(ctx.app.publicUrl, key.key) };
    return { json };
  });

  router.add('POST', '/api/auth/logout', (ctx): Reply => {
    if (ctx.sessionHash) run(ctx.app.db, 'DELETE FROM sessions WHERE token_hash = ?', ctx.sessionHash);
    return { status: 204, headers: { 'set-cookie': sessionCookie(ctx.app, '', 0) } };
  });
}
