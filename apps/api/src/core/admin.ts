// Administración (reglas 18–22). Todo bajo /api/admin salvo /api/settings/public.
import {
  minLimit,
  normalizeEmail,
  normalizeUsername,
  validateEmail,
  validateAdminMessage,
  validateUsername,
  type AdminBackupListResponse,
  type AdminCreateUserResponse,
  type AdminMessageResponse,
  type AdminUser,
  type AdminUserListResponse,
  type BackupInfo,
  type Lang,
  type PublicSettings,
} from '@colegas/shared';
import { avatarKey, removeFiles } from './files.ts';
import { requireAdmin, type Ctx } from './context.ts';
import { after, first, stmt, type Stmt } from './d1.ts';
import { broadcastInsert } from './notify.ts';
import { newHandle } from './crypto.ts';
import { badRequest, HttpError, isUniqueViolation, notFound, readBody, readJson, type Reply, type Router } from './http.ts';
import { sessionCookie, userConflict } from './auth.ts';
import { readSettings } from './limits.ts';
import { LIMITS, putLimit, putOpenRegistration, registration } from './settings.ts';
import { inviteMail } from './mail.ts';
import { statsColumns, statsSync } from './stats.ts';
import type { Registry } from './module.ts';
import { toUserPublic } from './model.ts';
import {
  backupFilename,
  backupsUnavailable,
  createBackup,
  deleteBackup,
  listBackups,
  MAX_UPLOAD_BYTES,
  parseBackup,
  readBackup,
  restore,
  type Kv,
} from './backup.ts';
import { msg } from './i18n.ts';

type AdminUserRow = {
  id: number; username: string; email: string | null; avatar_updated_at: string | null; is_admin: number; disabled_at: string | null; created_at: string;
  last_seen_at: string | null; push_devices: number; hidden: number;
};

/** Usuarios con sus contadores en una sola consulta (subconsultas correlacionadas, sin N+1). */
const adminUsersSql = (modules: Registry, where: string) =>
  `SELECT u.id, u.username, u.email, u.avatar_updated_at, u.is_admin, u.disabled_at, u.created_at, u.hidden,
          (SELECT max(last_seen_at) FROM sessions WHERE user_id = u.id) AS last_seen_at,
          (SELECT count(*) FROM push_subscriptions WHERE user_id = u.id) AS push_devices${statsColumns(modules)}
   FROM users u WHERE u.deleted_at IS NULL AND ${where} ORDER BY u.username`;

const toAdminUser = (modules: Registry, r: AdminUserRow): AdminUser => ({
  ...toUserPublic(r),
  email: r.email,
  isAdmin: r.is_admin === 1,
  disabled: r.disabled_at !== null,
  hidden: r.hidden === 1,
  createdAt: r.created_at,
  lastSeenAt: r.last_seen_at,
  pushDevices: r.push_devices,
  ...Object.assign({}, ...modules.list.map((m) => m.userStats?.admin(r))),
});

export const userNotFound = () => notFound(msg('Usuario non atopado.'));

/** `writes` y la lectura del usuario `id` en un único batch; 404 si no existe. */
export async function adminUser(ctx: Ctx, id: number, writes: Stmt[] = []): Promise<AdminUser> {
  const [rows] = after(await ctx.db.batch([...writes, stmt(ctx.db, adminUsersSql(ctx.modules, 'u.id = ?'), id)]), writes) as [AdminUserRow[]];
  if (!rows![0]) throw userNotFound();
  return toAdminUser(ctx.modules, rows![0]);
}

const optionalBool = (body: Record<string, unknown>, field: string): boolean | undefined => {
  const v = body[field];
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw new HttpError(400, 'invalid_value', msg('Agardábase true ou false.'), field);
  return v;
};

function readEmail(body: Record<string, unknown>): string {
  const invalid = validateEmail(body.email);
  if (invalid) throw badRequest(invalid);
  return normalizeEmail(body.email as string);
}

function backups(ctx: Ctx): Kv {
  if (!ctx.backups) throw backupsUnavailable();
  return ctx.backups;
}

/** Tras restaurar no queda ninguna sesión: también se borra la cookie del admin. */
const restoredReply = (ctx: Ctx): Reply => ({ status: 204, headers: { 'set-cookie': sessionCookie(ctx.url, '', 0) } });

export function adminRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/settings/public', async (ctx) => {
    const { open, full } = await registration(ctx.db);
    return { json: { openRegistration: open, usersFull: full } satisfies PublicSettings };
  });

  router.add('GET', '/api/admin/settings', async (ctx) => {
    requireAdmin(ctx);
    return { json: await readSettings(ctx) };
  });

  router.add('PATCH', '/api/admin/settings', async (ctx) => {
    requireAdmin(ctx);
    const body = await readJson(ctx.req);
    const open = optionalBool(body, 'openRegistration');
    const writes = LIMITS.filter((l) => body[l] !== undefined).map((l) => {
      const value = body[l];
      if (!Number.isSafeInteger(value) || (value as number) < minLimit(l)) {
        throw new HttpError(400, 'invalid_limit', minLimit(l) === 0 ? msg('Escribe un número enteiro.') : msg('Escribe un número enteiro maior ca 0.'), l);
      }
      return putLimit(ctx.db, l, value as number);
    });
    if (open !== undefined) writes.push(putOpenRegistration(ctx.db, open));
    if (writes.length > 0) await ctx.db.batch(writes);
    return { json: await readSettings(ctx) };
  });

  // ---- Usuarios ----

  router.add('GET', '/api/admin/users', async (ctx) => {
    requireAdmin(ctx);
    const q = normalizeUsername(ctx.url.searchParams.get('q') ?? '');
    const { db } = ctx;
    const pre = await statsSync(ctx, null);
    const where = q === '' ? '?1 = ?1' : "u.username LIKE ?1 ESCAPE '\\'";
    const param = q === '' ? '' : `${q.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
    const [rows] = after(await db.batch([...pre, stmt(db, adminUsersSql(ctx.modules, where), param)]), pre) as [AdminUserRow[]];
    return { json: { users: rows!.map((r) => toAdminUser(ctx.modules, r)) } satisfies AdminUserListResponse };
  });

  router.add('POST', '/api/admin/users', async (ctx) => {
    requireAdmin(ctx);
    const body = await readJson(ctx.req);
    const invalid = validateUsername(body.username);
    if (invalid) throw badRequest(invalid);
    const isAdmin = optionalBool(body, 'isAdmin') ?? false;
    const username = normalizeUsername(body.username as string);
    const email = readEmail(body);
    let user: AdminUser;
    try {
      const insert = stmt(ctx.db, 'INSERT INTO users (username, handle, created_at, is_admin, email) VALUES (?, ?, ?, ?, ?)',
        username, newHandle(), ctx.now().toISOString(), isAdmin ? 1 : 0, email);
      const [rows] = after(await ctx.db.batch([insert, stmt(ctx.db, adminUsersSql(ctx.modules, 'u.username = ?'), username)]), [insert]) as [AdminUserRow[]];
      user = toAdminUser(ctx.modules, rows![0]!);
    } catch (err) {
      if (isUniqueViolation(err)) throw userConflict(err);
      throw err;
    }
    // La cuenta ya vale aunque falle la invitación: basta con entrar con ese email.
    const invited = await ctx.sendMail(inviteMail(ctx.lang, email, username, ctx.url.origin)).then(() => true, () => false);
    return { status: 201, json: { user, invited } satisfies AdminCreateUserResponse };
  });

  router.add('PATCH', '/api/admin/users/:id', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    const body = await readJson(ctx.req);
    let username: string | null = null;
    if (body.username !== undefined) {
      const invalid = validateUsername(body.username);
      if (invalid) throw badRequest(invalid);
      username = normalizeUsername(body.username as string);
    }
    const isAdmin = optionalBool(body, 'isAdmin');
    const disabled = optionalBool(body, 'disabled');
    const hidden = optionalBool(body, 'hidden');
    const email = body.email === undefined ? undefined : readEmail(body);

    const target = await first<{ is_admin: number; disabled_at: string | null; email: string | null; others: number }>(
      ctx.db,
      `SELECT is_admin, disabled_at, email,
              (SELECT count(*) FROM users o WHERE o.id != ?1 AND o.is_admin = 1 AND o.disabled_at IS NULL) AS others
       FROM users WHERE id = ?1 AND deleted_at IS NULL`,
      id!,
    );
    if (!target) throw userNotFound();
    const activeAdmin = target.is_admin === 1 && target.disabled_at === null;
    const losesAdmin = activeAdmin && (isAdmin === false || disabled === true);
    if (losesAdmin && target.others === 0) throw new HttpError(409, 'last_admin', msg('Debe quedar polo menos un administrador activo.'));
    if (admin.id === id && (isAdmin === false || disabled === true)) {
      throw new HttpError(409, 'self', msg('Non podes quitarte o rol de administrador nin desactivarte a ti mesmo.'));
    }

    const now = ctx.now().toISOString();
    const writes: Stmt[] = [
      // La condición repite la de last_admin dentro de la transacción (por si otro admin cambia algo a la vez).
      stmt(
        ctx.db,
        `UPDATE users SET username = coalesce(?2, username), email = coalesce(?6, email), is_admin = coalesce(?3, is_admin),
                hidden = coalesce(?7, hidden),
                disabled_at = CASE WHEN ?4 IS NULL THEN disabled_at WHEN ?4 = 1 THEN coalesce(disabled_at, ?5) ELSE NULL END
         WHERE id = ?1 AND (
           EXISTS (SELECT 1 FROM users o WHERE o.id != ?1 AND o.is_admin = 1 AND o.disabled_at IS NULL)
           OR (coalesce(?3, is_admin) = 1 AND CASE WHEN ?4 IS NULL THEN disabled_at IS NULL ELSE ?4 = 0 END))`,
        id!, username, isAdmin === undefined ? null : Number(isAdmin), disabled === undefined ? null : Number(disabled), now,
        email ?? null, hidden === undefined ? null : Number(hidden),
      ),
    ];
    // Desactivar cierra sus sesiones (además, loadSession ya no las acepta) y borra sus suscripciones push (H6).
    if (disabled === true) {
      const disabledNow = 'EXISTS (SELECT 1 FROM users WHERE id = ?1 AND disabled_at IS NOT NULL)';
      writes.push(
        stmt(ctx.db, `DELETE FROM sessions WHERE user_id = ?1 AND ${disabledNow}`, id!),
        stmt(ctx.db, `DELETE FROM push_subscriptions WHERE user_id = ?1 AND ${disabledNow}`, id!),
      );
    }
    // Cambiarle el email a otro es recuperar su cuenta: fuera las sesiones y passkeys de quien la tuviera.
    if (email !== undefined && target.email !== null && email !== target.email && admin.id !== id) {
      writes.push(stmt(ctx.db, 'DELETE FROM sessions WHERE user_id = ?', id!), stmt(ctx.db, 'DELETE FROM passkeys WHERE user_id = ?', id!));
    }
    let results;
    try {
      results = await ctx.db.batch([...writes, stmt(ctx.db, adminUsersSql(ctx.modules, 'u.id = ?'), id!)]);
    } catch (err) {
      if (isUniqueViolation(err)) throw userConflict(err);
      throw err;
    }
    if (results[0]!.meta.changes === 0) throw new HttpError(409, 'last_admin', msg('Debe quedar polo menos un administrador activo.'));
    return { json: { user: toAdminUser(ctx.modules, results.at(-1)!.results[0] as AdminUserRow) } };
  });

  router.add('POST', '/api/admin/users/:id/welcome', async (ctx, { id }) => {
    requireAdmin(ctx);
    const user = await first<{ username: string; email: string | null; disabled_at: string | null; lang: Lang | null }>(
      ctx.db, 'SELECT username, email, disabled_at, coalesce(locale, locale_seen) AS lang FROM users WHERE id = ? AND deleted_at IS NULL', id!);
    if (!user) throw userNotFound();
    if (user.email === null) throw new HttpError(409, 'no_email', msg('Ese usuario non ten email.'));
    if (user.disabled_at !== null) throw new HttpError(409, 'user_disabled', msg('Ese usuario está desactivado.'));
    await ctx.sendMail(inviteMail(user.lang ?? ctx.lang, user.email, user.username, ctx.url.origin));
    return { status: 204 };
  });

  router.add('DELETE', '/api/admin/users/:id/avatar', async (ctx, { id }) => {
    requireAdmin(ctx);
    const user = await adminUser(ctx, id!, [
      stmt(ctx.db, 'UPDATE users SET avatar = NULL, avatar_mime = NULL, avatar_updated_at = NULL, avatar_bytes = 0 WHERE id = ?', id!),
    ]);
    await removeFiles(ctx, [avatarKey(id!)]);
    return { json: { user } };
  });

  // ---- Avisos del admin (regla 30) ----

  /** El push sale tras responder con el presupuesto normal; el resto lo envía el cron. */
  router.add('POST', '/api/admin/messages', async (ctx) => {
    const admin = requireAdmin(ctx);
    const checked = validateAdminMessage(await readJson(ctx.req));
    if (!checked.ok) throw badRequest(checked.error);
    const { userIds, title, body } = checked.value;
    const { meta } = await broadcastInsert(ctx, admin.id, userIds, { kind: 'admin_message', title, body, url: '/notificaciones' }).run();
    return { json: { sent: meta.changes } satisfies AdminMessageResponse };
  });

  // ---- Copias de seguridad (regla 22) ----

  router.add('GET', '/api/admin/backups', async (ctx) => {
    requireAdmin(ctx);
    return { json: { backups: await listBackups(ctx.db, backups(ctx)) } satisfies AdminBackupListResponse };
  });

  router.add('POST', '/api/admin/backups', async (ctx) => {
    requireAdmin(ctx);
    const info = await createBackup(ctx, backups(ctx), 'manual');
    return { status: 201, json: info satisfies BackupInfo };
  });

  router.add('GET', '/api/admin/backups/:id/download', async (ctx, { id }) => {
    requireAdmin(ctx);
    const body = await readBackup(backups(ctx), String(id));
    return {
      body,
      headers: {
        'content-type': 'application/gzip',
        'content-disposition': `attachment; filename="${backupFilename(String(id))}"`,
      },
    };
  });

  router.add('DELETE', '/api/admin/backups/:id', async (ctx, { id }) => {
    requireAdmin(ctx);
    await deleteBackup(ctx.db, backups(ctx), String(id));
    return { status: 204 };
  });

  router.add('POST', '/api/admin/backups/:id/restore', async (ctx, { id }) => {
    requireAdmin(ctx);
    const kv = backups(ctx);
    const file = await parseBackup(await readBackup(kv, String(id)), ctx.modules);
    await restore(ctx, kv, file);
    return restoredReply(ctx);
  });

  router.add('POST', '/api/admin/backups/restore-upload', async (ctx) => {
    requireAdmin(ctx);
    const kv = backups(ctx);
    const data = await readBody(ctx.req, MAX_UPLOAD_BYTES, new HttpError(413, 'body_too_large', msg('A copia supera os 20 MB.')));
    const file = await parseBackup(data, ctx.modules);
    await restore(ctx, kv, file);
    return restoredReply(ctx);
  }, { accept: ['application/gzip'] });
}
