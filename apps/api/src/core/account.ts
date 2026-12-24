// Regla 34: eliminar la cuenta. La fila de `users` queda anonimizada: los cargos y gastos de los demás la referencian. Cada
// módulo cierra y borra lo suyo (AppModule.account).
import { normalizeUsername, type DeleteAccountRequest } from '@colegas/shared';
import { sessionCookie } from './auth.ts';
import type { Kv } from './backup.ts';
import { requireUser, type Ctx } from './context.ts';
import { newHandle } from './crypto.ts';
import { all, first, stmt, type Db, type Stmt } from './d1.ts';
import { avatarKey, removeFiles } from './files.ts';
import { HttpError, readJson, type Router } from './http.ts';
import type { ModuleEnv } from './module.ts';
import type { UserRow } from './model.ts';
import { compact, notificationsInsert, type NotificationItem } from './notify.ts';
import { msg } from './i18n.ts';

const accountFiles = async (env: ModuleEnv, userId: number): Promise<string[]> =>
  (await Promise.all(env.modules.list.map((m) => m.account?.files?.(env, userId) ?? []))).flat();

/** Ver AccountHooks.close. */
export async function closeAccounts(env: ModuleEnv, userIds: number[], actor: UserRow | null): Promise<{ writes: Stmt[]; notices: NotificationItem[] }> {
  const parts = await Promise.all(env.modules.list.map((m) => m.account?.close?.(env, userIds, actor) ?? { writes: [], notices: [] }));
  return { writes: parts.flatMap((p) => p.writes), notices: parts.flatMap((p) => p.notices) };
}

/** Borra los datos personales y saca la cuenta de los módulos. Idempotente (también se usa al restaurar una copia). */
export function eraseAccounts(env: ModuleEnv, userIds: number[]): Stmt[] {
  const { db } = env;
  const ids = JSON.stringify(userIds);
  const IN = 'IN (SELECT value FROM json_each(?1))';
  const handles = JSON.stringify(userIds.map((id) => ({ id, handle: newHandle() })));
  return [
    stmt(db, `DELETE FROM login_codes WHERE user_id ${IN} OR email IN (SELECT email FROM users WHERE id ${IN})`, ids),
    ...['sessions', 'passkeys', 'passkey_challenges', 'push_subscriptions', 'notifications', 'usage_events', 'usage_days', 'ai_usage', 'notification_mutes'].map((t) => stmt(db, `DELETE FROM ${t} WHERE user_id ${IN}`, ids)),
    stmt(db, `DELETE FROM activity_events WHERE actor_id ${IN}`, ids),
    stmt(db, `DELETE FROM invitations WHERE user_id ${IN} OR invited_by ${IN}`, ids),
    stmt(db, `DELETE FROM invite_links WHERE created_by ${IN}`, ids),
    stmt(db, `DELETE FROM blocks WHERE blocker_id ${IN} OR blocked_id ${IN}`, ids),
    // As denuncias sobre contido seu que segue á vista (un bote, un gasto) aínda hai que revisalas.
    stmt(db, `DELETE FROM reports WHERE reporter_id ${IN} OR (author_id ${IN} AND type = 'user')`, ids),
    ...env.modules.list.flatMap((m) => m.account?.erase(env, ids) ?? []),
    stmt(db, `UPDATE users SET username = 'Usuario eliminado ' || users.id, handle = j.value ->> '$.handle', email = NULL, is_admin = 0,
                avatar = NULL, avatar_mime = NULL, avatar_updated_at = NULL, avatar_bytes = 0,
                deleted_at = coalesce(deleted_at, ?2), disabled_at = coalesce(disabled_at, ?2)
              FROM json_each(?1) j WHERE users.id = j.value ->> '$.id'`, handles, env.now().toISOString()),
  ];
}

/**
 * Cuentas eliminadas, también en KV (solo id y fecha de alta, 30 días como las copias): `users.deleted_at` se pierde si se
 * restaura en una BD nueva. La fecha de alta distingue a otra persona con el mismo id.
 */
const DELETED_PREFIX = 'deleted:';
const DELETED_TTL_S = 30 * 24 * 3600;
export const userKey = (u: { id: number; created_at: string }): string => `${u.id}:${u.created_at}`;

export async function deletedKeys(db: Db, kv: Kv): Promise<Set<string>> {
  const keys = new Set((await all<{ id: number; created_at: string }>(db, 'SELECT id, created_at FROM users WHERE deleted_at IS NOT NULL')).map(userKey));
  let cursor: string | undefined;
  do {
    const page = await kv.list(cursor ? { prefix: DELETED_PREFIX, cursor } : { prefix: DELETED_PREFIX });
    for (const k of page.keys) keys.add(k.name.slice(DELETED_PREFIX.length));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return keys;
}

/** Después del borrado: apuntada antes, un batch fallido dejaría en la lista una cuenta viva. */
async function rememberDeleted(db: Db, kv: Kv, id: number): Promise<void> {
  try {
    const user = await first<{ id: number; created_at: string }>(db, 'SELECT id, created_at FROM users WHERE id = ?', id);
    await kv.put(DELETED_PREFIX + userKey(user!), new Uint8Array(), { expirationTtl: DELETED_TTL_S });
  } catch (err) {
    console.error('rememberDeleted:', err);
  }
}

export function accountRoutes(router: Router<Ctx>): void {
  /** Confirma con el nombre de usuario. POST y no DELETE porque lleva cuerpo. */
  router.add('POST', '/api/me/delete', async (ctx) => {
    const user = requireUser(ctx);
    const body = (await readJson(ctx.req)) as Partial<DeleteAccountRequest>;
    if (typeof body.username !== 'string' || normalizeUsername(body.username) !== normalizeUsername(user.username)) {
      throw new HttpError(400, 'name_mismatch', msg('Escribe o teu nome de usuario para confirmalo.'), 'username');
    }
    const { db } = ctx;
    if (ctx.isAdmin && !await first(db, 'SELECT 1 FROM users WHERE id != ? AND is_admin = 1 AND disabled_at IS NULL', user.id)) {
      throw new HttpError(409, 'last_admin', msg('Es o único administrador: nomea outro antes de eliminar a túa conta.'));
    }
    const files = [avatarKey(user.id), ...await accountFiles(ctx, user.id)];
    const { writes, notices } = await closeAccounts(ctx, [user.id], user);
    await db.batch(compact([...writes, notificationsInsert(ctx, user.id, notices), ...eraseAccounts(ctx, [user.id])]));
    if (ctx.backups) await rememberDeleted(db, ctx.backups, user.id);
    await removeFiles(ctx, files);
    return { status: 204, headers: { 'set-cookie': sessionCookie(ctx.url, '', 0) } };
  });
}
