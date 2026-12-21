// Regla 34: eliminar la cuenta. La fila de `users` queda anonimizada: los cargos y gastos de los demás la referencian.
import { addMonths, lastDuePeriod, normalizeUsername, periodOf, type DeleteAccountRequest } from '@colegas/shared';
import { sessionCookie } from './auth.ts';
import type { Kv } from './backup.ts';
import { requireUser, type Ctx } from './context.ts';
import { newHandle } from './crypto.ts';
import { all, first, stmt, type Db, type Stmt } from './d1.ts';
import { avatarKey, removeFiles } from './files.ts';
import { HttpError, readJson, type Router } from './http.ts';
import { creditApply, readSync, refundAheadStatements, syncWrites } from './ledger.ts';
import { compact, notificationsInsert, productUrl, type NotificationItem } from './notify.ts';
import { calendarUrl } from './routes/calendars.ts';
import { potUrl, revertCharges, ticketKeys } from './routes/pots.ts';

type ActiveShare = { id: number; user_id: number; product_id: number; owner_id: number; name: string; billing_day: number };

/** Archiva sus productos y termina sus partes en los de otros, con las mismas reglas que archivar y quitar (6 y 31). */
export async function closeProducts(db: Db, userIds: number[], now: Date): Promise<{ writes: Stmt[]; shares: ActiveShare[] }> {
  const ids = JSON.stringify(userIds);
  const shares = await all<ActiveShare>(db,
    `SELECT s.id, s.user_id, s.product_id, p.owner_id, p.name, p.billing_day FROM shares s JOIN products p ON p.id = s.product_id
     WHERE p.archived_at IS NULL AND s.end_period IS NULL
       AND (p.owner_id IN (SELECT value FROM json_each(?1)) OR s.user_id IN (SELECT value FROM json_each(?1)))`, ids);
  const affected = shares.map((s) => s.id);
  const ended = shares.filter((s) => !userIds.includes(s.owner_id)).map((s) => {
    const current = lastDuePeriod(now, s.billing_day);
    return { id: s.id, current, end: addMonths(current, -1) };
  });
  const unpaid = 'DELETE FROM charges WHERE paid_at IS NULL AND ';
  return {
    shares,
    writes: [
      ...refundAheadStatements(db, affected, now),
      stmt(db, `${unpaid} period >= ?1 AND share_id IN (SELECT s.id FROM shares s JOIN products p ON p.id = s.product_id
                WHERE p.archived_at IS NULL AND p.owner_id IN (SELECT value FROM json_each(?2)))`, periodOf(now), ids),
      stmt(db, 'UPDATE products SET archived_at = ?1 WHERE archived_at IS NULL AND owner_id IN (SELECT value FROM json_each(?2))', now.toISOString(), ids),
      stmt(db, `UPDATE shares SET end_period = j.value ->> '$.end' FROM json_each(?) j WHERE shares.id = j.value ->> '$.id'`, JSON.stringify(ended)),
      stmt(db, `${unpaid} EXISTS (SELECT 1 FROM json_each(?) j WHERE charges.share_id = j.value ->> '$.id' AND charges.period >= j.value ->> '$.current')`,
        JSON.stringify(ended)),
      creditApply(db, affected, now),
    ],
  };
}

/** Borra los datos personales y saca la cuenta de calendarios y botes. Idempotente (también se usa al restaurar una copia). */
export function eraseStatements(db: Db, userIds: number[], now: Date): Stmt[] {
  const ids = JSON.stringify(userIds);
  const IN = 'IN (SELECT value FROM json_each(?1))';
  const handles = JSON.stringify(userIds.map((id) => ({ id, handle: newHandle() })));
  const groups = [
    { table: 'calendars', members: 'calendar_members', key: 'calendar_id', url: calendarUrl },
    { table: 'pots', members: 'pot_members', key: 'pot_id', url: potUrl },
  ];
  return [
    stmt(db, `DELETE FROM login_codes WHERE user_id ${IN} OR email IN (SELECT email FROM users WHERE id ${IN})`, ids),
    ...['sessions', 'passkeys', 'passkey_challenges', 'push_subscriptions', 'notifications', 'product_vpns', 'product_admins', 'meetup_votes', 'calendar_members', 'pot_members']
      .map((t) => stmt(db, `DELETE FROM ${t} WHERE user_id ${IN}`, ids)),
    stmt(db, `DELETE FROM payment_events WHERE recipient_id ${IN}`, ids),
    stmt(db, `DELETE FROM invitations WHERE user_id ${IN} OR invited_by ${IN}`, ids),
    stmt(db, `DELETE FROM blocks WHERE blocker_id ${IN} OR blocked_id ${IN}`, ids),
    // As denuncias sobre contido seu que segue á vista (un bote, un gasto) aínda hai que revisalas.
    stmt(db, `DELETE FROM reports WHERE reporter_id ${IN} OR (author_id ${IN} AND type = 'user')`, ids),
    revertCharges(db, 'pot_id NOT IN (SELECT pot_id FROM pot_members)'),
    ...groups.flatMap(({ table, members, key, url }) => [
      stmt(db, `DELETE FROM notifications WHERE url IN (SELECT ?1 || id FROM ${table} WHERE id NOT IN (SELECT ${key} FROM ${members}))`,
        url(0).slice(0, -1)),
      stmt(db, `DELETE FROM ${table} WHERE id NOT IN (SELECT ${key} FROM ${members})`),
      // Sin administrador, pasa a serlo el miembro más antiguo.
      stmt(db, `UPDATE ${members} SET is_admin = 1 WHERE (${key}, user_id) IN (
                  SELECT ${key}, user_id FROM (SELECT ${key}, user_id, max(is_admin) OVER (PARTITION BY ${key}) AS admins,
                    row_number() OVER (PARTITION BY ${key} ORDER BY added_at, user_id) AS n FROM ${members}) WHERE admins = 0 AND n = 1)`),
    ]),
    stmt(db, `UPDATE users SET username = 'Usuario eliminado ' || users.id, handle = j.value ->> '$.handle', email = NULL, is_admin = 0,
                avatar = NULL, avatar_mime = NULL, avatar_updated_at = NULL,
                deleted_at = coalesce(deleted_at, ?2), disabled_at = coalesce(disabled_at, ?2)
              FROM json_each(?1) j WHERE users.id = j.value ->> '$.id'`, handles, now.toISOString()),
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
      throw new HttpError(400, 'name_mismatch', 'Escribe o teu nome de usuario para confirmalo.', 'username');
    }
    const { db } = ctx;
    const now = ctx.now();
    if (ctx.isAdmin && !await first(db, 'SELECT 1 FROM users WHERE id != ? AND is_admin = 1 AND disabled_at IS NULL', user.id)) {
      throw new HttpError(409, 'last_admin', 'Es o único administrador: nomea outro antes de eliminar a túa conta.');
    }
    const tickets = await ticketKeys(ctx,
      'pot_id IN (SELECT pot_id FROM pot_members WHERE user_id = ?1) AND pot_id NOT IN (SELECT pot_id FROM pot_members WHERE user_id != ?1)', user.id);
    const synced = syncWrites(db, await readSync(db, user.id, now), now);
    const { writes, shares } = await closeProducts(db, [user.id], now);
    const notices = shares.map((s): NotificationItem => (s.owner_id === user.id
      ? { userId: s.user_id, kind: 'product_archived', url: productUrl(s.product_id), title: `${s.name} queda arquivado`,
          body: `${user.username} eliminou a súa conta. Non se xerarán máis cargos.` }
      : { userId: s.owner_id, kind: 'share_removed', url: productUrl(s.product_id), title: `${user.username} xa non está en ${s.name}`,
          body: 'Eliminou a súa conta: non se lle cobrará máis. Revisa as partes.' }));
    await db.batch(compact([...synced, ...writes, notificationsInsert(ctx, user.id, notices), ...eraseStatements(db, [user.id], now)]));
    if (ctx.backups) await rememberDeleted(db, ctx.backups, user.id);
    await removeFiles(ctx, [avatarKey(user.id), ...tickets]);
    return { status: 204, headers: { 'set-cookie': sessionCookie(ctx.url, '', 0) } };
  });
}
