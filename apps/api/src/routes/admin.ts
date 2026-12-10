// Administración (reglas 18–22). Todo bajo /api/admin salvo /api/settings/public.
import {
  normalizeUsername,
  validateAdminMessage,
  validatePin,
  validateUsername,
  type AdminBackupListResponse,
  type AdminGroupListResponse,
  type AdminMessageResponse,
  type AdminProductListResponse,
  type AdminSettings,
  type AdminUser,
  type AdminUserLinkResponse,
  type AdminUserListResponse,
  type BackupInfo,
  type PublicSettings,
} from '@cartinos/shared';
import { requireAdmin, type Ctx } from '../context.ts';
import { all, first, run, stmt, toBytes, type Stmt } from '../d1.ts';
import { clampNotice } from '../notify.ts';
import { accessLink, decryptKey, newAccessKey } from '../crypto.ts';
import { badRequest, HttpError, isUniqueViolation, notFound, readBody, readJson, type Reply, type Router } from '../http.ts';
import { lockedUntil, putSetting, SETTINGS_STATE_SQL, sessionCookie, usernameTaken, type SettingsState } from '../auth.ts';
import { pinHash } from '../crypto.ts';
import { after, buildAdminList, chargesInsert, listStatements, readSync } from '../ledger.ts';
import { toUserPublic } from '../model.ts';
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
} from '../backup.ts';

type AdminUserRow = {
  id: number; username: string; avatar_updated_at: string | null; is_admin: number; disabled_at: string | null; created_at: string;
  last_seen_at: string | null; owned_products: number; participations: number; owes: number; owed: number; has_vpn: number;
};

/** Usuarios con sus contadores y saldos en una sola consulta (subconsultas correlacionadas, sin N+1). */
const adminUsersSql = (where: string) =>
  `SELECT u.id, u.username, u.avatar_updated_at, u.is_admin, u.disabled_at, u.created_at,
          (SELECT max(last_seen_at) FROM sessions WHERE user_id = u.id) AS last_seen_at,
          EXISTS (SELECT 1 FROM vpn_configs WHERE user_id = u.id AND config_enc IS NOT NULL) AS has_vpn,
          (SELECT count(*) FROM products WHERE owner_id = u.id AND archived_at IS NULL) AS owned_products,
          (SELECT count(*) FROM shares s JOIN products p ON p.id = s.product_id
           WHERE s.user_id = u.id AND s.end_period IS NULL AND p.archived_at IS NULL) AS participations,
          (SELECT coalesce(sum(c.amount_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
           WHERE s.user_id = u.id AND c.paid_at IS NULL) AS owes,
          (SELECT coalesce(sum(c.amount_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
           WHERE p.owner_id = u.id AND c.paid_at IS NULL) AS owed
   FROM users u WHERE ${where} ORDER BY u.username`;

const toAdminUser = (r: AdminUserRow): AdminUser => ({
  ...toUserPublic(r),
  isAdmin: r.is_admin === 1,
  disabled: r.disabled_at !== null,
  createdAt: r.created_at,
  lastSeenAt: r.last_seen_at,
  ownedProducts: r.owned_products,
  hasVpn: r.has_vpn === 1,
  participations: r.participations,
  totals: { owesCents: r.owes, owedCents: r.owed },
});

const userNotFound = () => notFound('Usuario non atopado.');

/** `writes` y la lectura del usuario `id` en un único batch; 404 si no existe. */
async function adminUser(ctx: Ctx, id: number, writes: Stmt[] = []): Promise<AdminUser> {
  const [rows] = after(await ctx.db.batch([...writes, stmt(ctx.db, adminUsersSql('u.id = ?'), id)]), writes) as [AdminUserRow[]];
  if (!rows![0]) throw userNotFound();
  return toAdminUser(rows![0]);
}

async function linkOf(ctx: Ctx, id: number): Promise<string> {
  const row = await first<{ access_key_enc: unknown }>(ctx.db, 'SELECT access_key_enc FROM users WHERE id = ?', id);
  if (!row) throw userNotFound();
  return accessLink(ctx.url.origin, await decryptKey(ctx.keys, toBytes(row.access_key_enc)));
}

const optionalBool = (body: Record<string, unknown>, field: string): boolean | undefined => {
  const v = body[field];
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw new HttpError(400, 'invalid_value', 'Agardábase true ou false.', field);
  return v;
};

/** Regla 27: el registro solo cuenta como abierto con PIN (una copia antigua restaurada podría traer '1' sin PIN). */
function toAdminSettings(s: SettingsState, now: Date): AdminSettings {
  const until = lockedUntil(s, now);
  return {
    openRegistration: s.open === 1 && s.pin_set === 1,
    registrationPinSet: s.pin_set === 1,
    registrationLockedUntil: until,
    failedPinAttempts: until ? 0 : s.failures,
  };
}

const settingsState = async (ctx: Ctx, writes: Stmt[] = []): Promise<SettingsState> =>
  (after(await ctx.db.batch([...writes, stmt(ctx.db, SETTINGS_STATE_SQL)]), writes)[0] as SettingsState[])[0]!;

function backups(ctx: Ctx): Kv {
  if (!ctx.backups) throw backupsUnavailable();
  return ctx.backups;
}

/** Tras restaurar no queda ninguna sesión: también se borra la cookie del admin. */
const restoredReply = (ctx: Ctx): Reply => ({ status: 204, headers: { 'set-cookie': sessionCookie(ctx, '', 0) } });

export function adminRoutes(router: Router<Ctx>): void {
  /** Sin usuarios, el registro está abierto para el primero (será el admin), con o sin ajustes. */
  router.add('GET', '/api/settings/public', async (ctx) => {
    const s = (await first<SettingsState & { empty: number }>(ctx.db, `${SETTINGS_STATE_SQL}, NOT EXISTS (SELECT 1 FROM users) AS empty`))!;
    const now = ctx.now();
    const json: PublicSettings = s.empty
      ? { openRegistration: true, registrationLockedUntil: null }
      : { openRegistration: toAdminSettings(s, now).openRegistration, registrationLockedUntil: lockedUntil(s, now) };
    return { json };
  });

  router.add('GET', '/api/admin/settings', async (ctx) => {
    requireAdmin(ctx);
    return { json: toAdminSettings(await settingsState(ctx), ctx.now()) };
  });

  /** Regla 27: registrationPin (4 dígitos, se guarda su HMAC), unlockRegistration y openRegistration (409 pin_required sin PIN). */
  router.add('PATCH', '/api/admin/settings', async (ctx) => {
    requireAdmin(ctx);
    const body = await readJson(ctx.req);
    const open = optionalBool(body, 'openRegistration');
    if (body.unlockRegistration !== undefined && body.unlockRegistration !== true) {
      throw new HttpError(400, 'invalid_value', 'Agardábase true.', 'unlockRegistration');
    }
    const writes: Stmt[] = [];
    if (body.registrationPin !== undefined) {
      const invalid = validatePin(body.registrationPin);
      if (invalid) throw badRequest({ ...invalid, field: 'registrationPin', code: 'invalid_pin_format', message: 'O PIN son 4 díxitos.' });
      // Un PIN nuevo empieza con los fallos a 0 (el bloqueo, si lo hay, sigue hasta que se desbloquee o caduque).
      writes.push(putSetting(ctx.db, 'registration_pin', await pinHash(ctx.keys, body.registrationPin as string)), putSetting(ctx.db, 'pin_failures', '0'));
    }
    if (body.unlockRegistration === true) {
      writes.push(stmt(ctx.db, "DELETE FROM settings WHERE key = 'registration_locked_until'"), putSetting(ctx.db, 'pin_failures', '0'));
    }
    if (open === true) {
      const s = await settingsState(ctx);
      if (!s.pin_set && body.registrationPin === undefined) {
        throw new HttpError(409, 'pin_required', 'Fixa antes un PIN de rexistro para poder abrir o rexistro.', 'openRegistration');
      }
    }
    if (open !== undefined) writes.push(putSetting(ctx.db, 'open_registration', open ? '1' : '0'));
    return { json: toAdminSettings(await settingsState(ctx, writes), ctx.now()) };
  });

  // ---- Usuarios ----

  router.add('GET', '/api/admin/users', async (ctx) => {
    requireAdmin(ctx);
    const q = normalizeUsername(ctx.url.searchParams.get('q') ?? '');
    const { db } = ctx;
    // Saldos al día de todos: cargos pendientes en el mismo batch, justo antes de leer.
    const pre = [chargesInsert(db, await readSync(db, null), ctx.now())].filter((s) => s !== null);
    const where = q === '' ? '?1 = ?1' : "u.username LIKE ?1 ESCAPE '\\'";
    const param = q === '' ? '' : `${q.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
    const [rows] = after(await db.batch([...pre, stmt(db, adminUsersSql(where), param)]), pre) as [AdminUserRow[]];
    return { json: { users: rows!.map(toAdminUser) } satisfies AdminUserListResponse };
  });

  router.add('POST', '/api/admin/users', async (ctx) => {
    requireAdmin(ctx);
    const body = await readJson(ctx.req);
    const invalid = validateUsername(body.username);
    if (invalid) throw badRequest(invalid);
    const isAdmin = optionalBool(body, 'isAdmin') ?? false;
    const username = normalizeUsername(body.username as string);
    const key = await newAccessKey(ctx.keys);
    let user: AdminUser;
    try {
      const insert = stmt(ctx.db, 'INSERT INTO users (username, access_key_lookup, access_key_enc, created_at, is_admin) VALUES (?, ?, ?, ?, ?)',
        username, key.lookup, key.enc, ctx.now().toISOString(), isAdmin ? 1 : 0);
      const [rows] = after(await ctx.db.batch([insert, stmt(ctx.db, adminUsersSql('u.username = ?'), username)]), [insert]) as [AdminUserRow[]];
      user = toAdminUser(rows![0]!);
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
    return { status: 201, json: { user, accessLink: accessLink(ctx.url.origin, key.key) } satisfies AdminUserLinkResponse };
  });

  router.add('GET', '/api/admin/users/:id/access-link', async (ctx, { id }) => {
    requireAdmin(ctx);
    const accessLink = await linkOf(ctx, id!);
    return { json: { user: await adminUser(ctx, id!), accessLink } satisfies AdminUserLinkResponse, headers: { 'cache-control': 'no-store' } };
  });

  router.add('POST', '/api/admin/users/:id/rotate-key', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    const key = await newAccessKey(ctx.keys);
    // Cierra todas sus sesiones; si es el propio admin, conserva la actual (como /auth/key/rotate).
    const keep = admin.id === id ? ctx.sessionHash : null;
    const user = await adminUser(ctx, id!, [
      stmt(ctx.db, 'UPDATE users SET access_key_lookup = ?, access_key_enc = ? WHERE id = ?', key.lookup, key.enc, id!),
      stmt(ctx.db, 'DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?', id!, keep),
    ]);
    return { json: { user, accessLink: accessLink(ctx.url.origin, key.key) } satisfies AdminUserLinkResponse, headers: { 'cache-control': 'no-store' } };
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

    const target = await first<{ is_admin: number; disabled_at: string | null; others: number }>(
      ctx.db,
      `SELECT is_admin, disabled_at,
              (SELECT count(*) FROM users o WHERE o.id != ?1 AND o.is_admin = 1 AND o.disabled_at IS NULL) AS others
       FROM users WHERE id = ?1`,
      id!,
    );
    if (!target) throw userNotFound();
    const activeAdmin = target.is_admin === 1 && target.disabled_at === null;
    const losesAdmin = activeAdmin && (isAdmin === false || disabled === true);
    if (losesAdmin && target.others === 0) throw new HttpError(409, 'last_admin', 'Debe quedar polo menos un administrador activo.');
    if (admin.id === id && (isAdmin === false || disabled === true)) {
      throw new HttpError(409, 'self', 'Non podes quitarte o rol de administrador nin desactivarte a ti mesmo.');
    }

    const now = ctx.now().toISOString();
    const writes: Stmt[] = [
      // La condición repite la de last_admin dentro de la transacción (por si otro admin cambia algo a la vez).
      stmt(
        ctx.db,
        `UPDATE users SET username = coalesce(?2, username), is_admin = coalesce(?3, is_admin),
                disabled_at = CASE WHEN ?4 IS NULL THEN disabled_at WHEN ?4 = 1 THEN coalesce(disabled_at, ?5) ELSE NULL END
         WHERE id = ?1 AND (
           EXISTS (SELECT 1 FROM users o WHERE o.id != ?1 AND o.is_admin = 1 AND o.disabled_at IS NULL)
           OR (coalesce(?3, is_admin) = 1 AND CASE WHEN ?4 IS NULL THEN disabled_at IS NULL ELSE ?4 = 0 END))`,
        id!, username, isAdmin === undefined ? null : Number(isAdmin), disabled === undefined ? null : Number(disabled), now,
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
    let results;
    try {
      results = await ctx.db.batch([...writes, stmt(ctx.db, adminUsersSql('u.id = ?'), id!)]);
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
    if (results[0]!.meta.changes === 0) throw new HttpError(409, 'last_admin', 'Debe quedar polo menos un administrador activo.');
    return { json: { user: toAdminUser(results.at(-1)!.results[0] as AdminUserRow) } };
  });

  router.add('DELETE', '/api/admin/users/:id/avatar', async (ctx, { id }) => {
    requireAdmin(ctx);
    const user = await adminUser(ctx, id!, [
      stmt(ctx.db, 'UPDATE users SET avatar = NULL, avatar_mime = NULL, avatar_updated_at = NULL WHERE id = ?', id!),
    ]);
    return { json: { user } };
  });

  // ---- Avisos del admin (regla 30) ----

  /**
   * Un único INSERT … SELECT: a los activos de la lista (incluido el propio admin si se eligió) o, con 'all', a todos los
   * activos salvo el admin. El push sale tras responder con el presupuesto normal; el resto lo envía el cron.
   */
  router.add('POST', '/api/admin/messages', async (ctx) => {
    const admin = requireAdmin(ctx);
    const checked = validateAdminMessage(await readJson(ctx.req));
    if (!checked.ok) throw badRequest(checked.error);
    const { userIds, title, body } = checked.value;
    const text = clampNotice(title, body);
    const { changes } = await run(
      ctx.db,
      `INSERT INTO notifications (user_id, kind, title, body, url, created_at)
       SELECT u.id, 'admin_message', ?1, ?2, '/notificaciones', ?3 FROM users u
       WHERE u.disabled_at IS NULL AND CASE WHEN ?4 IS NULL THEN u.id != ?5 ELSE u.id IN (SELECT value FROM json_each(?4)) END`,
      text.title, text.body, ctx.now().toISOString(), userIds === 'all' ? null : JSON.stringify(userIds), admin.id,
    );
    if (changes > 0) ctx.pushPending = true;
    return { json: { sent: changes } satisfies AdminMessageResponse };
  });

  // ---- Productos y grupos ----

  router.add('GET', '/api/admin/products', async (ctx) => {
    const admin = requireAdmin(ctx);
    const { db } = ctx;
    const pre = [chargesInsert(db, await readSync(db, null), ctx.now())].filter((s) => s !== null);
    const results = after(await db.batch([...pre, ...listStatements(db, admin.id, null, true)]), pre);
    return { json: { products: buildAdminList(results, admin.id, ctx.now()) } satisfies AdminProductListResponse };
  });

  router.add('GET', '/api/admin/groups', async (ctx) => {
    requireAdmin(ctx);
    const rows = await all<{ id: number; name: string; owner_id: number; owner_username: string; owner_avatar: string | null; members: number; products: number }>(
      ctx.db,
      `SELECT g.id, g.name, g.owner_id, o.username AS owner_username, o.avatar_updated_at AS owner_avatar,
              (SELECT count(*) FROM group_members m WHERE m.group_id = g.id) AS members,
              (SELECT count(*) FROM products p WHERE p.group_id = g.id) AS products
       FROM groups g JOIN users o ON o.id = g.owner_id ORDER BY g.name COLLATE NOCASE, g.id`,
    );
    const groups = rows.map((g) => ({
      id: g.id,
      name: g.name,
      admin: toUserPublic({ id: g.owner_id, username: g.owner_username, avatar_updated_at: g.owner_avatar }),
      memberCount: g.members,
      productCount: g.products,
    }));
    return { json: { groups } satisfies AdminGroupListResponse };
  });

  // ---- Copias de seguridad (regla 22) ----

  router.add('GET', '/api/admin/backups', async (ctx) => {
    requireAdmin(ctx);
    return { json: { backups: await listBackups(ctx.db, backups(ctx)) } satisfies AdminBackupListResponse };
  });

  router.add('POST', '/api/admin/backups', async (ctx) => {
    requireAdmin(ctx);
    const info = await createBackup(ctx.db, backups(ctx), 'manual', ctx.now());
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
    const file = await parseBackup(await readBackup(kv, String(id)));
    await restore(ctx.db, kv, file, ctx.now());
    return restoredReply(ctx);
  });

  router.add('POST', '/api/admin/backups/restore-upload', async (ctx) => {
    requireAdmin(ctx);
    const kv = backups(ctx);
    const data = await readBody(ctx.req, MAX_UPLOAD_BYTES, new HttpError(413, 'body_too_large', 'A copia supera os 20 MB.'));
    const file = await parseBackup(data);
    await restore(ctx.db, kv, file, ctx.now());
    return restoredReply(ctx);
  });
}
