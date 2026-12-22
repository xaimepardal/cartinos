import { normalizeUsername, TERMS_VERSION, validateUsername, type Lang, type RegisterResponse } from '@colegas/shared';
import { requireUser, type Ctx } from './context.ts';
import { first, run, stmt, type Db, type Stmt } from './d1.ts';
import { newHandle, randomToken, sha256 } from './crypto.ts';
import { badRequest, HttpError, isUniqueViolation, parseCookies, readJson, type Reply, type Router } from './http.ts';
import { toUserPublic, type UserRow } from './model.ts';
import { msg } from './i18n.ts';

export const SESSION_COOKIE = 'colegas_session';
/** 400 días: lo máximo que un navegador guarda una cookie. Se renueva con el uso, así que en la práctica no caduca. */
const SESSION_MAX_AGE = 400 * 24 * 3600;
const TOUCH_INTERVAL_MS = 24 * 3600 * 1000;
/** Pasado ese tiempo sin uso ya no queda cookie: la fila no sirve y el cron la borra. */
export const SESSION_IDLE_MS = SESSION_MAX_AGE * 1000;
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
    if (++entry.count > this.#limit) throw new HttpError(429, 'rate_limited', msg('Demasiados intentos. Agarda un minuto.'));
  }
}

// Best-effort: el contador vive en memoria de cada isolate, no es global entre ubicaciones.
export const clientIp = (req: Request): string => req.headers.get('cf-connecting-ip') ?? 'unknown';

/** Sesión de un usuario activo (las de desactivados no valen aunque queden filas). `renewCookie`: toca renovar la cookie. */
export async function loadSession(db: Db, now: Date, req: Request): Promise<{ user: UserRow; isAdmin: boolean; hasEmail: boolean; termsAccepted: boolean; lang?: Lang; sessionHash: string; renewCookie: string | null } | null> {
  const token = parseCookies(req.headers.get('cookie'))[SESSION_COOKIE];
  if (!token) return null;
  const hash = await sha256(token);
  const row = await first<UserRow & { last_seen_at: string; is_admin: number; has_email: number; terms_version: string | null; locale: Lang | null }>(
    db,
    `SELECT u.id, u.username, u.avatar_updated_at, u.is_admin, u.email IS NOT NULL AS has_email, u.terms_version, u.locale, s.last_seen_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.last_seen_at > ? AND u.disabled_at IS NULL`,
    hash, sessionCutoff(now),
  );
  if (!row) return null;
  const touch = now.getTime() - Date.parse(row.last_seen_at) > TOUCH_INTERVAL_MS;
  if (touch) {
    await run(db, 'UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now.toISOString(), hash);
  }
  const { last_seen_at: _, is_admin, has_email, terms_version, locale, ...user } = row;
  return { user, isAdmin: is_admin === 1, hasEmail: has_email === 1, termsAccepted: terms_version === TERMS_VERSION, ...(locale ? { lang: locale } : {}), sessionHash: hash, renewCookie: touch ? sessionCookie(new URL(req.url), token, SESSION_MAX_AGE) : null };
}

export const sessionCookie = (url: URL, token: string, maxAge: number): string =>
  `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${url.protocol === 'https:' ? '; Secure' : ''}`;

/** INSERT de la sesión (para ejecutarlo solo o dentro de un batch) y su cookie. */
async function newSession(ctx: Ctx, userIdSql: string, ...userIdParams: unknown[]): Promise<{ insert: Stmt; cookie: string; hash: string; ts: string; ua: string | null }> {
  const token = randomToken();
  const ts = ctx.now().toISOString();
  const ua = (ctx.req.headers.get('user-agent') ?? '').slice(0, 200) || null;
  const hash = await sha256(token);
  const insert = stmt(
    ctx.db,
    `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, user_agent) VALUES (?, ${userIdSql}, ?, ?, ?)`,
    hash, ...userIdParams, ts, ts, ua,
  );
  return { insert, cookie: sessionCookie(ctx.url, token, SESSION_MAX_AGE), hash, ts, ua };
}

/** DELETE de la sesión de la cookie actual (válida o no), para ejecutarlo en el batch que abre otra. */
async function previousSession(ctx: Ctx): Promise<Stmt[]> {
  const token = parseCookies(ctx.req.headers.get('cookie'))[SESSION_COOKIE];
  return token ? [stmt(ctx.db, 'DELETE FROM sessions WHERE token_hash = ?', await sha256(token))] : [];
}

/** Abre sesión y cierra la que hubiera en esta cookie (H9). Devuelve las cabeceras de la respuesta. */
export async function openSession(ctx: Ctx, userId: number): Promise<{ 'set-cookie': string }> {
  const session = await newSession(ctx, '?', userId);
  await ctx.db.batch([...await previousSession(ctx), session.insert]);
  return { 'set-cookie': session.cookie };
}

/** Registro abierto: por defecto (sin ajuste) sí, y siempre con la BD vacía (el primero es el admin). */
export const OPEN_SQL = `(coalesce((SELECT value FROM settings WHERE key = 'open_registration'), '1') = '1' OR NOT EXISTS (SELECT 1 FROM users))`;

/** Upsert de un ajuste. */
export const putSetting = (db: Db, key: string, value: string): Stmt =>
  stmt(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);

export const disabledError = () => new HttpError(403, 'account_disabled', msg('A túa conta está desactivada. Fala co administrador.'));
export const closedError = () => new HttpError(403, 'registration_closed', msg('O rexistro está pechado. Fala co administrador.'));
export const emailTaken = () => new HttpError(409, 'email_taken', msg('Ese email xa é doutra conta.'), 'email');
/** 409 del UNIQUE que saltó en `users`: email o nombre. */
export const userConflict = (err: unknown): HttpError => ((err as Error).message.includes('users.email') ? emailTaken() : usernameTaken());

export const usernameTaken = (): HttpError => new HttpError(409, 'username_taken', msg('Ese nome de usuario xa existe.'), 'username');

export function authRoutes(router: Router<Ctx>): void {
  /** Con el ticket de un email ya verificado (regla 27). El primer usuario es el admin (regla 18). */
  router.add('POST', '/api/auth/register', async (ctx) => {
    ctx.limiter.check(`register:${clientIp(ctx.req)}`);
    const body = await readJson(ctx.req);
    const invalid = validateUsername(body.username);
    if (invalid) throw badRequest(invalid);
    if (body.terms !== TERMS_VERSION) throw new HttpError(400, 'terms_required', msg('Tes que aceptar as condicións de uso.'), 'terms');
    const username = normalizeUsername(body.username as string);
    const { db } = ctx;
    const nowIso = ctx.now().toISOString();
    const ticket = await sha256(typeof body.ticket === 'string' ? body.ticket : '');
    const handle = newHandle();
    const session = await newSession(ctx, '?', 0);
    let inserted;
    try {
      // Atómico: el usuario solo se crea con un ticket vigente, y la sesión y el gasto del ticket, solo si se creó.
      [inserted] = await db.batch([
        stmt(db, `INSERT INTO users (username, handle, created_at, is_admin, email, terms_version, terms_accepted_at, locale_seen)
                  SELECT ?1, ?2, ?3, NOT EXISTS (SELECT 1 FROM users), email, ?5, ?3, ?6 FROM login_codes
                  WHERE ticket_hash = ?4 AND expires_at > ?3 AND ${OPEN_SQL}`, username, handle, nowIso, ticket, TERMS_VERSION, ctx.lang),
        stmt(db, `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, user_agent)
                  SELECT ?1, id, ?2, ?2, ?3 FROM users WHERE handle = ?4`, session.hash, session.ts, session.ua, handle),
        stmt(db, `UPDATE login_codes SET ticket_hash = NULL WHERE ticket_hash = ?1 AND EXISTS (SELECT 1 FROM users WHERE handle = ?2)`,
          ticket, handle),
        ...await previousSession(ctx),
      ]);
    } catch (err) {
      if (isUniqueViolation(err)) throw userConflict(err);
      throw err;
    }
    if (inserted!.meta.changes === 0) {
      const { open } = (await first<{ open: number }>(db, `SELECT ${OPEN_SQL} AS open`))!;
      throw open ? new HttpError(401, 'ticket_expired', msg('Pasou demasiado tempo. Volve verificar o teu email.')) : closedError();
    }
    const json: RegisterResponse = { user: toUserPublic({ id: inserted!.meta.last_row_id, username, avatar_updated_at: null }) };
    return { status: 201, json, headers: { 'set-cookie': session.cookie } };
  });

  router.add('POST', '/api/auth/logout', async (ctx): Promise<Reply> => {
    if (ctx.sessionHash) await run(ctx.db, 'DELETE FROM sessions WHERE token_hash = ?', ctx.sessionHash);
    return { status: 204, headers: { 'set-cookie': sessionCookie(ctx.url, '', 0) } };
  });

  /** Las sesiones no caducan: esto echa a un dispositivo perdido. */
  router.add('POST', '/api/auth/logout-others', async (ctx): Promise<Reply> => {
    const user = requireUser(ctx);
    await run(ctx.db, 'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', user.id, ctx.sessionHash);
    return { status: 204 };
  });
}
