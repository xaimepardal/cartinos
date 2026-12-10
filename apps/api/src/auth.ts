import { isPinMissing, normalizeUsername, validatePin, validateUsername, type KeyLoginResponse, type RegisterResponse, type RotateKeyResponse } from '@cartinos/shared';
import { requireUser, type Ctx } from './context.ts';
import { first, run, stmt, type Db, type Stmt } from './d1.ts';
import { accessLink, keyLookup, newAccessKey, pinHash, randomToken, sha256 } from './crypto.ts';
import { notificationsInsert } from './notify.ts';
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
  return { insert, cookie: sessionCookie(ctx, token, SESSION_MAX_AGE), hash, ts, ua };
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

// ---- PIN de registro (regla 27) ----
// Ajustes en `settings`: registration_pin (HMAC hex del PIN), pin_failures (fallos seguidos, global) y
// registration_locked_until (ISO). Todo lo que decide un intento (bloqueo, PIN correcto, alta, contador, bloqueo nuevo y
// aviso a los admins) se evalúa en SQL dentro de un único batch: dos intentos simultáneos se serializan y no hay 4.º intento.

export const MAX_PIN_FAILURES = 3;
export const PIN_LOCK_MS = 72 * 3600 * 1000;
const setting = (key: string) => `(SELECT value FROM settings WHERE key = '${key}')`;
export const SETTINGS_STATE_SQL = `SELECT
    coalesce(${setting('open_registration')}, '0') = '1' AS open,
    ${setting('registration_pin')} IS NOT NULL AS pin_set,
    ${setting('registration_locked_until')} AS locked_until,
    CAST(coalesce(${setting('pin_failures')}, '0') AS INTEGER) AS failures`;
export type SettingsState = { open: number; pin_set: number; locked_until: string | null; failures: number };
/** Bloqueo vigente en `?now` (los ISO de toISOString se comparan bien como texto). */
const LOCKED = `coalesce(${setting('registration_locked_until')}, '') > ?2`;
const FAILURES = `CAST(coalesce(${setting('pin_failures')}, '0') AS INTEGER)`;
/** Registro abierto y con PIN: sin PIN no cuenta como abierto (una copia antigua restaurada podría traer '1' sin PIN). */
const OPEN = `coalesce(${setting('open_registration')}, '0') = '1' AND ${setting('registration_pin')} IS NOT NULL`;

export const lockedUntil = (s: SettingsState, now: Date): string | null =>
  s.locked_until !== null && s.locked_until > now.toISOString() ? s.locked_until : null;

/** Upsert de un ajuste. */
export const putSetting = (db: Db, key: string, value: string): Stmt =>
  stmt(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);

const lockedError = (until: string) =>
  new HttpError(423, 'registration_locked', 'El registro está bloqueado por demasiados PIN incorrectos.', undefined, { lockedUntil: until });
const closedError = () => new HttpError(403, 'registration_closed', 'El registro está cerrado. Pide tu enlace al administrador.');

export const usernameTaken = (): HttpError => new HttpError(409, 'username_taken', 'Ese nombre de usuario ya existe.', 'username');

export function authRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/auth/register', async (ctx) => {
    ctx.limiter.check(`register:${clientIp(ctx.req)}`);
    const body = await readJson(ctx.req);
    const invalid = validateUsername(body.username);
    if (invalid) throw badRequest(invalid);
    const username = normalizeUsername(body.username as string);
    const { db } = ctx;
    const now = ctx.now();
    const nowIso = now.toISOString();
    const gate = (await first<SettingsState & { empty: number; admins: string }>(db,
      `${SETTINGS_STATE_SQL}, NOT EXISTS (SELECT 1 FROM users) AS empty,
       (SELECT json_group_array(id) FROM users WHERE is_admin = 1 AND disabled_at IS NULL) AS admins`))!;
    const key = await newAccessKey(ctx.keys);
    const session = await newSession(ctx, '(SELECT id FROM users WHERE access_key_lookup = ?)', key.lookup);
    const previous = await previousSession(ctx);
    const insertUser = (where: string, ...params: unknown[]) => stmt(db,
      `INSERT INTO users (username, access_key_lookup, access_key_enc, created_at, is_admin)
       SELECT ?3, ?4, ?5, ?6, NOT EXISTS (SELECT 1 FROM users) WHERE ${where}`,
      ...params, username, key.lookup, key.enc, nowIso);
    // La sesión solo se crea si se insertó el usuario (se busca por su lookup, que es aleatorio).
    const sessionInsert = stmt(db, `INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, user_agent)
      SELECT ?1, id, ?2, ?2, ?3 FROM users WHERE access_key_lookup = ?4`, session.hash, session.ts, session.ua, key.lookup);
    // ¿Se ha creado el usuario en este batch? (?3 = su lookup)
    const created = 'EXISTS (SELECT 1 FROM users WHERE access_key_lookup = ?3)';

    let results;
    try {
      if (gate.empty) {
        // Regla 18/21: con la BD vacía se permite el primer registro sin PIN y es admin. Atómico: si otro se adelanta, 403.
        results = await db.batch([...previous, insertUser('NOT EXISTS (SELECT 1 FROM users) AND ?1 = ?2', 0, 0), sessionInsert]);
      } else {
        if (!gate.open || !gate.pin_set) throw closedError();
        const until = lockedUntil(gate, now);
        if (until) throw lockedError(until);
        // Sin PIN: 403 pin_required (la web abre entonces el modal). Con otro formato: 400. Ninguno cuenta como fallo.
        if (isPinMissing(body.pin)) throw new HttpError(403, 'pin_required', 'Hace falta el PIN de registro.', 'pin');
        const pinError = validatePin(body.pin);
        if (pinError) throw badRequest(pinError);
        const hash = await pinHash(ctx.keys, body.pin as string);
        const newLock = new Date(now.getTime() + PIN_LOCK_MS).toISOString();
        const admins = JSON.parse(gate.admins) as number[];
        // Fallo contable: registro abierto con PIN, sin bloqueo vigente y PIN distinto. ?1 = hash, ?2 = ahora.
        const failed = `${OPEN} AND NOT ${LOCKED} AND ${setting('registration_pin')} IS NOT ?1`;
        const justLocked = `${FAILURES} >= ${MAX_PIN_FAILURES}`;
        const notice = notificationsInsert(ctx, 0, admins.map((userId) => ({
          userId, kind: 'registration_locked' as const, url: '/admin',
          title: 'Registro bloqueado durante 72 h',
          body: `Se ha fallado el PIN de registro ${MAX_PIN_FAILURES} veces seguidas. Puedes desbloquearlo antes en Ajustes.`,
        })), { where: `${FAILURES} >= ?3`, params: [MAX_PIN_FAILURES] });
        results = await db.batch([
          ...previous,
          insertUser(`${OPEN} AND NOT ${LOCKED} AND ${setting('registration_pin')} = ?1`, hash, nowIso),
          sessionInsert,
          // Acierto → 0; fallo → +1. Con bloqueo vigente no cuenta nada.
          stmt(db, `INSERT INTO settings (key, value) SELECT 'pin_failures', CASE WHEN ${created} THEN '0' ELSE CAST(${FAILURES} + 1 AS TEXT) END
                    WHERE ${created} OR (${failed}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, hash, nowIso, key.lookup),
          stmt(db, `INSERT INTO settings (key, value) SELECT 'registration_locked_until', ?1 WHERE ${justLocked}
                    ON CONFLICT (key) DO UPDATE SET value = excluded.value`, newLock),
          ...(notice ? [notice] : []),
          // El bloqueo empieza con el contador a 0: al caducar, vuelve a haber 3 intentos.
          stmt(db, `UPDATE settings SET value = '0' WHERE key = 'pin_failures' AND CAST(value AS INTEGER) >= ?`, MAX_PIN_FAILURES),
          stmt(db, `${SETTINGS_STATE_SQL}, ${created} AS created`, null, null, key.lookup),
        ]);
        const state = results.at(-1)!.results[0] as SettingsState & { created: number };
        if (!state.created) {
          const until = lockedUntil(state, now);
          if (until) throw lockedError(until);
          if (!state.open || !state.pin_set) throw closedError();
          throw new HttpError(403, 'invalid_pin', 'PIN incorrecto.', 'pin', { remainingAttempts: MAX_PIN_FAILURES - state.failures });
        }
      }
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
    const inserted = results[previous.length]!.meta;
    if (inserted.changes === 0) throw closedError();
    const json: RegisterResponse = { user: toUserPublic({ id: inserted.last_row_id, username, avatar_updated_at: null }), accessLink: accessLink(ctx.url.origin, key.key) };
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
