import { normalizeUsername, validateUsername, type KeyLoginResponse, type RegisterResponse, type RotateKeyResponse } from '@cartinos/shared';
import { requireUser, type Ctx } from './context.ts';
import { first, run, stmt, type Db, type Stmt } from './d1.ts';
import { accessLink, keyLookup, newAccessKey, randomToken, sha256 } from './crypto.ts';
import { badRequest, HttpError, isUniqueViolation, parseCookies, readJson, type Reply, type Router } from './http.ts';
import { toUserPublic, USER_COLS, type UserRow } from './model.ts';

export const SESSION_COOKIE = 'cartinos_session';
const SESSION_MAX_AGE = 365 * 24 * 3600;
const TOUCH_INTERVAL_MS = 24 * 3600 * 1000;
/** Una sesión sin uso durante este tiempo deja de valer (y el cron la borra). */
export const SESSION_IDLE_MS = 180 * 24 * 3600 * 1000;
export const sessionCutoff = (now: Date): string => new Date(now.getTime() - SESSION_IDLE_MS).toISOString();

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

// Best-effort: el contador vive en memoria de cada isolate, no es global entre ubicaciones.
const clientIp = (req: Request): string => req.headers.get('cf-connecting-ip') ?? 'unknown';

/** Sesión válida (usada en los últimos 180 días) de un usuario activo (las de usuarios desactivados no valen aunque queden filas). */
export async function loadSession(db: Db, now: Date, req: Request): Promise<{ user: UserRow; isAdmin: boolean; sessionHash: string } | null> {
  const token = parseCookies(req.headers.get('cookie'))[SESSION_COOKIE];
  if (!token) return null;
  const hash = await sha256(token);
  const row = await first<UserRow & { last_seen_at: string; is_admin: number }>(
    db,
    `SELECT u.id, u.username, u.avatar_updated_at, u.is_admin, s.last_seen_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.last_seen_at > ? AND u.disabled_at IS NULL`,
    hash, sessionCutoff(now),
  );
  if (!row) return null;
  if (now.getTime() - Date.parse(row.last_seen_at) > TOUCH_INTERVAL_MS) {
    await run(db, 'UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now.toISOString(), hash);
  }
  const { last_seen_at: _, is_admin, ...user } = row;
  return { user, isAdmin: is_admin === 1, sessionHash: hash };
}

export const sessionCookie = (ctx: Ctx, token: string, maxAge: number): string =>
  `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${ctx.url.protocol === 'https:' ? '; Secure' : ''}`;

/** INSERT de la sesión (para ejecutarlo solo o dentro de un batch) y su cookie. */
async function newSession(ctx: Ctx, userIdSql: string, ...userIdParams: unknown[]): Promise<{ insert: Stmt; cookie: string }> {
  const token = randomToken();
  const ts = ctx.now().toISOString();
  const ua = (ctx.req.headers.get('user-agent') ?? '').slice(0, 200) || null;
  const insert = stmt(
    ctx.db,
    `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, user_agent) VALUES (?, ${userIdSql}, ?, ?, ?)`,
    await sha256(token), ...userIdParams, ts, ts, ua,
  );
  return { insert, cookie: sessionCookie(ctx, token, SESSION_MAX_AGE) };
}

/** Usuario activo dueño de la clave del cuerpo; 401/403 si no. Comparte el rate limit de /auth/key. */
async function userForKey(ctx: Ctx): Promise<UserRow> {
  ctx.limiter.check(`key:${clientIp(ctx.req)}`);
  const { key } = await readJson(ctx.req);
  const user = typeof key === 'string' && key.length > 0 && key.length <= 100
    ? await first<UserRow & { disabled_at: string | null }>(ctx.db,
      `SELECT ${USER_COLS}, disabled_at FROM users WHERE access_key_lookup = ?`, await keyLookup(ctx.keys, key))
    : null;
  if (!user) throw new HttpError(401, 'invalid_key', 'Enlace de acceso no válido.');
  if (user.disabled_at !== null) throw new HttpError(403, 'account_disabled', 'Tu cuenta está desactivada. Habla con el administrador.');
  const { disabled_at: _, ...row } = user;
  return row;
}

/** DELETE de la sesión de la cookie actual (válida o no), para ejecutarlo en el batch que abre otra. */
async function previousSession(ctx: Ctx): Promise<Stmt[]> {
  const token = parseCookies(ctx.req.headers.get('cookie'))[SESSION_COOKIE];
  return token ? [stmt(ctx.db, 'DELETE FROM sessions WHERE token_hash = ?', await sha256(token))] : [];
}

export const usernameTaken = (): HttpError => new HttpError(409, 'username_taken', 'Ese nombre de usuario ya existe.', 'username');

export function authRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/auth/register', async (ctx) => {
    ctx.limiter.check(`register:${clientIp(ctx.req)}`);
    const body = await readJson(ctx.req);
    const invalid = validateUsername(body.username);
    if (invalid) throw badRequest(invalid);
    const username = normalizeUsername(body.username as string);
    // Regla 21 (cerrado por defecto). Sin usuarios se permite siempre: el primero será el admin. Riesgo residual:
    // quien se registre antes que el dueño justo tras desplegar se queda el admin (docs/seguridad.md).
    const gate = await first<{ open: number }>(ctx.db,
      `SELECT NOT EXISTS (SELECT 1 FROM users) OR coalesce((SELECT value FROM settings WHERE key = 'open_registration'), '0') = '1' AS open`);
    if (!gate?.open) throw new HttpError(403, 'registration_closed', 'El registro está cerrado. Pide tu enlace al administrador.');
    const key = await newAccessKey(ctx.keys);
    const session = await newSession(ctx, '(SELECT id FROM users WHERE username = ?)', username);
    let id: number;
    try {
      const previous = await previousSession(ctx);
      const results = await ctx.db.batch([
        ...previous,
        // Regla 18: el primer usuario es admin; la comprobación va en la misma sentencia (atómica).
        stmt(ctx.db, `INSERT INTO users (username, access_key_lookup, access_key_enc, created_at, is_admin)
                      VALUES (?, ?, ?, ?, NOT EXISTS (SELECT 1 FROM users))`,
          username, key.lookup, key.enc, ctx.now().toISOString()),
        session.insert,
      ]);
      id = results[previous.length]!.meta.last_row_id;
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
    const json: RegisterResponse = { user: toUserPublic({ id, username, avatar_updated_at: null }), accessLink: accessLink(ctx.url.origin, key.key) };
    return { status: 201, json, headers: { 'set-cookie': session.cookie } };
  });

  router.add('POST', '/api/auth/key', async (ctx) => {
    const user = await userForKey(ctx);
    const session = await newSession(ctx, '?', user.id);
    // H9: la sesión que hubiera en esta cookie (de este u otro usuario) se cierra al canjear.
    await ctx.db.batch([...await previousSession(ctx), session.insert]);
    const json: KeyLoginResponse = { user: toUserPublic(user) };
    return { json, headers: { 'set-cookie': session.cookie } };
  });

  /** Solo dice de quién es la clave, sin abrir sesión: /acceso lo usa para pedir confirmación si ya hay otra sesión (H9). */
  router.add('POST', '/api/auth/key/check', async (ctx) => {
    const user = await userForKey(ctx);
    return { json: { user: toUserPublic(user) } satisfies KeyLoginResponse };
  });

  router.add('POST', '/api/auth/key/rotate', async (ctx) => {
    const user = requireUser(ctx);
    const key = await newAccessKey(ctx.keys);
    await ctx.db.batch([
      stmt(ctx.db, 'UPDATE users SET access_key_lookup = ?, access_key_enc = ? WHERE id = ?', key.lookup, key.enc, user.id),
      stmt(ctx.db, 'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', user.id, ctx.sessionHash),
    ]);
    const json: RotateKeyResponse = { accessLink: accessLink(ctx.url.origin, key.key) };
    return { json };
  });

  router.add('POST', '/api/auth/logout', async (ctx): Promise<Reply> => {
    if (ctx.sessionHash) await run(ctx.db, 'DELETE FROM sessions WHERE token_hash = ?', ctx.sessionHash);
    return { status: 204, headers: { 'set-cookie': sessionCookie(ctx, '', 0) } };
  });
}
