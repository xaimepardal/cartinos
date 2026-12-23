// Regla 27: entrar o registrarse con el email (código de 6 cifras o enlace) y añadir el email a una cuenta.
import {
  normalizeEmail,
  validateEmail,
  type EmailCheckResponse,
  type EmailStartResponse,
  type EmailVerifyResponse,
  type Lang,
  type ChangeEmailResponse,
  type MyAccountResponse,
} from '@colegas/shared';
import { clientIp, disabledError, emailTaken, openSession } from './auth.ts';
import { requireUser, type Ctx } from './context.ts';
import { codeHash, randomCode, randomToken, sha256 } from './crypto.ts';
import { first, run } from './d1.ts';
import { badRequest, HttpError, isUniqueViolation, readJson, type Router } from './http.ts';
import { codeMail } from './mail.ts';
import { toUserPublic, USER_COLS, type UserRow } from './model.ts';
import { closedError, OPEN_SQL, registration } from './settings.ts';
import { storageOf } from './storage.ts';
import { msg } from './i18n.ts';

export const CODE_TTL_MS = 10 * 60_000;
export const TICKET_TTL_MS = 30 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;
const HOUR_MS = 3600_000;
/** Los envíos se guardan (y cuentan) 24 h; después los purga el cron. */
export const CODE_RETENTION_MS = 24 * HOUR_MS;
/** Resend gratuito: 100 emails al día. Se reserva un margen para quien ya tiene cuenta. */
export const DAILY_MAILS = 90;
export const DAILY_MAILS_NEW = 60;
export const MAILS_PER_EMAIL_HOUR = 5;
export const MAILS_PER_IP_DAY = 20;

/** IPv6: el /64, que es lo que tiene cada cliente. */
export function ipBucket(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head = '', tail] = ip.toLowerCase().split('::');
  const left = head.split(':').filter(Boolean);
  const right = (tail ?? '').split(':').filter(Boolean);
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}

const iso = (now: Date, ms: number): string => new Date(now.getTime() + ms).toISOString();
const expired = () => new HttpError(401, 'code_expired', msg('O código caducou ou xa se usou. Pide outro.'));
const linkExpired = () => new HttpError(401, 'link_expired', msg('A ligazón caducou ou xa se usou. Pide outra.'));

function readEmail(body: Record<string, unknown>): string {
  const invalid = validateEmail(body.email);
  if (invalid) throw badRequest(invalid);
  return normalizeEmail(body.email as string);
}

async function sendCode(ctx: Ctx, email: string, userId: number | null): Promise<EmailStartResponse> {
  ctx.limiter.check(`email:${clientIp(ctx.req)}`);
  const { db } = ctx;
  const now = ctx.now();
  const challenge = randomToken();
  const expiresAt = iso(now, CODE_TTL_MS);
  const gate = (await first<{ known: number; open: number; locale: Lang | null }>(db,
    `SELECT EXISTS (SELECT 1 FROM users WHERE email = ?1) AS known, ${OPEN_SQL} AS open, (SELECT locale FROM users WHERE email = ?1) AS locale`, email))!;
  // Registro cerrado o completo y email sin cuenta: misma respuesta, para no revelar quién tiene cuenta, pero sin enviar nada.
  if (userId === null && !gate.known && !gate.open) return { challenge, expiresAt };

  const code = randomCode();
  const link = userId === null ? randomToken() : null;
  const challengeHash = await sha256(challenge);
  const ipHash = await codeHash(ctx.keys, 'ip', ipBucket(clientIp(ctx.req)));
  // Los límites van en el propio INSERT: dos peticiones a la vez no los superan.
  const { changes } = await run(db,
    `INSERT INTO login_codes (challenge_hash, email, user_id, code_hash, link_hash, ip_hash, created_at, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
     WHERE (SELECT count(*) FROM login_codes WHERE created_at > ?9) < ?11
       AND (SELECT count(*) FROM login_codes WHERE created_at > ?9 AND ip_hash = ?6) < ?12
       AND (SELECT count(*) FROM login_codes WHERE created_at > ?10 AND email = ?2) < ?13`,
    challengeHash, email, userId, await codeHash(ctx.keys, challenge, code), link && await sha256(link), ipHash, now.toISOString(), expiresAt,
    iso(now, -CODE_RETENTION_MS), iso(now, -HOUR_MS),
    gate.known || userId !== null ? DAILY_MAILS : DAILY_MAILS_NEW, MAILS_PER_IP_DAY, MAILS_PER_EMAIL_HOUR);
  if (changes === 0) throw new HttpError(429, 'too_many_emails', msg('Pedíronse demasiados códigos. Téntao máis tarde.'));
  try {
    await ctx.sendMail(codeMail(gate.locale ?? ctx.lang, email, code, ctx.url.origin, link && `${ctx.url.origin}/acceso#t=${link}`));
  } catch (err) {
    await run(db, 'DELETE FROM login_codes WHERE challenge_hash = ?', challengeHash);
    throw err;
  }
  return { challenge, expiresAt };
}

type CodeRow = { id: number; email: string };

/** Fila del código si es correcto. Cada intento cuenta antes de comparar, también si llegan a la vez. */
async function checkCode(ctx: Ctx, body: Record<string, unknown>, userId: number | null): Promise<CodeRow> {
  ctx.limiter.check(`code:${clientIp(ctx.req)}`);
  const { challenge, code } = body;
  if (typeof challenge !== 'string' || challenge.length > 100) throw expired();
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new HttpError(400, 'invalid_code_format', msg('O código son 6 díxitos.'), 'code');
  const row = await first<CodeRow & { code_hash: string; attempts: number }>(ctx.db,
    `UPDATE login_codes SET attempts = attempts + 1
     WHERE challenge_hash = ? AND user_id IS ? AND used_at IS NULL AND expires_at > ? AND attempts < ?
     RETURNING id, email, code_hash, attempts`,
    await sha256(challenge), userId, ctx.now().toISOString(), MAX_CODE_ATTEMPTS);
  if (!row) throw expired();
  if (row.code_hash !== await codeHash(ctx.keys, challenge, code)) {
    if (row.attempts >= MAX_CODE_ATTEMPTS) throw expired();
    throw new HttpError(401, 'invalid_code', msg('Código incorrecto.'), 'code');
  }
  return row;
}

async function checkLink(ctx: Ctx, token: unknown): Promise<CodeRow> {
  ctx.limiter.check(`code:${clientIp(ctx.req)}`);
  const row = typeof token === 'string' && token.length <= 100
    ? await first<CodeRow>(ctx.db, 'SELECT id, email FROM login_codes WHERE link_hash = ? AND used_at IS NULL AND expires_at > ?',
      await sha256(token), ctx.now().toISOString())
    : null;
  if (!row) throw linkExpired();
  return row;
}

/** Usuario de ese email, o null si no tiene cuenta. 403 si está desactivado. */
async function userByEmail(ctx: Ctx, email: string): Promise<UserRow | null> {
  const row = await first<UserRow & { disabled_at: string | null }>(ctx.db, `SELECT ${USER_COLS}, disabled_at FROM users WHERE email = ?`, email);
  if (row && row.disabled_at !== null) throw disabledError();
  return row;
}

/** Marca el código como usado; false si otra petición se adelantó. */
const consume = async (ctx: Ctx, id: number): Promise<boolean> =>
  (await run(ctx.db, 'UPDATE login_codes SET used_at = ? WHERE id = ? AND used_at IS NULL', ctx.now().toISOString(), id)).changes === 1;

export function emailRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/auth/email/start', async (ctx) =>
    ({ json: await sendCode(ctx, readEmail(await readJson(ctx.req)), null) }));

  /** De quién es el enlace, sin gastarlo: /acceso siempre pide confirmar (los antivirus de correo abren los enlaces). */
  router.add('POST', '/api/auth/email/check', async (ctx) => {
    const { email } = await checkLink(ctx, (await readJson(ctx.req)).token);
    const user = await userByEmail(ctx, email);
    return { json: { email, user: user && toUserPublic(user) } satisfies EmailCheckResponse };
  });

  /** {challenge, code} o {token}. Con cuenta abre sesión; sin ella devuelve un ticket para POST /auth/register. */
  router.add('POST', '/api/auth/email/verify', async (ctx) => {
    const body = await readJson(ctx.req);
    const byLink = body.token !== undefined;
    const row = byLink ? await checkLink(ctx, body.token) : await checkCode(ctx, body, null);
    const user = await userByEmail(ctx, row.email);
    if (user) {
      if (!await consume(ctx, row.id)) throw byLink ? linkExpired() : expired();
      return { json: { user: toUserPublic(user) } satisfies EmailVerifyResponse, headers: await openSession(ctx, user.id) };
    }
    const ticket = randomToken();
    const now = ctx.now();
    const { changes } = await run(ctx.db,
      `UPDATE login_codes SET used_at = ?, ticket_hash = ?, expires_at = ? WHERE id = ? AND used_at IS NULL AND ${OPEN_SQL}`,
      now.toISOString(), await sha256(ticket), iso(now, TICKET_TTL_MS), row.id);
    if (changes === 0) {
      const reg = await registration(ctx.db);
      throw !reg.open ? closedError(reg) : byLink ? linkExpired() : expired();
    }
    ctx.usage.push({ names: ['open:register'] });
    return { json: { ticket, email: row.email } satisfies EmailVerifyResponse };
  });

  // ---- Email de la cuenta (perfil) ----

  router.add('POST', '/api/me/email/start', async (ctx) => {
    const user = requireUser(ctx);
    return { json: await sendCode(ctx, readEmail(await readJson(ctx.req)), user.id) };
  });

  router.add('POST', '/api/me/email/verify', async (ctx) => {
    const user = requireUser(ctx);
    const row = await checkCode(ctx, await readJson(ctx.req), user.id);
    if (!await consume(ctx, row.id)) throw expired();
    try {
      await run(ctx.db, 'UPDATE users SET email = ? WHERE id = ?', row.email, user.id);
    } catch (err) {
      if (isUniqueViolation(err)) throw emailTaken();
      throw err;
    }
    return { json: { email: row.email } satisfies ChangeEmailResponse };
  });

  router.add('GET', '/api/me/account', async (ctx) => {
    const user = requireUser(ctx);
    const row = await first<{ email: string | null }>(ctx.db, 'SELECT email FROM users WHERE id = ?', user.id);
    return { json: { email: row!.email, storage: await storageOf(ctx, user.id) } satisfies MyAccountResponse };
  });
}
