import {
  MAX_GROUP_MEMBERS,
  validateGroupInput,
  validateGroupName,
  type GroupDetail,
  type GroupListResponse,
  type GroupSummary,
  type Totals,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { stmt, type Stmt } from '../d1.ts';
import { badRequest, forbidden, HttpError, notFound, readJson, type Router } from '../http.ts';
import { after, buildList, chargesInsert, groupTotalsSql, listStatements, readSync } from '../ledger.ts';
import { toUserPublic, type UserRow } from '../model.ts';
import { compact, groupUrl, notificationsInsert, type NotificationItem } from '../notify.ts';

type GroupRow = { id: number; name: string; owner_id: number; owner_username: string; owner_avatar: string | null };
type MemberRow = UserRow & { group_id: number };
type TotalsRow = { group_id: number; owes: number; owed: number };

const groupNotFound = () => notFound('Grupo no encontrado.');

/** Grupos de los que el usuario es miembro (`where` con ?2 para uno concreto). `admin`: cualquiera (regla 19). */
const groupsSql = (where: string, admin = false) =>
  `SELECT g.id, g.name, g.owner_id, a.username AS owner_username, a.avatar_updated_at AS owner_avatar
   FROM groups g ${admin ? 'LEFT ' : ''}JOIN group_members me ON me.group_id = g.id AND me.user_id = ?1 JOIN users a ON a.id = g.owner_id
   ${where} ORDER BY g.name COLLATE NOCASE, g.id`;

const membersSql = (where: string, admin = false) =>
  `SELECT m.group_id, u.id, u.username, u.avatar_updated_at FROM group_members m JOIN users u ON u.id = m.user_id
   WHERE ${admin ? '?1 = ?1' : 'm.group_id IN (SELECT group_id FROM group_members WHERE user_id = ?1)'} ${where} ORDER BY u.username`;

/** `siteAdmin`: el admin de la app tiene los permisos del administrador del grupo (isAdmin). */
function summaries(groups: GroupRow[], members: MemberRow[], totals: TotalsRow[], viewerId: number, siteAdmin = false): GroupSummary[] {
  const byGroup = Map.groupBy(members, (m) => m.group_id);
  const totalsBy = new Map(totals.map((t) => [t.group_id, { owesCents: t.owes, owedCents: t.owed } satisfies Totals]));
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    admin: toUserPublic({ id: g.owner_id, username: g.owner_username, avatar_updated_at: g.owner_avatar }),
    isAdmin: g.owner_id === viewerId || siteAdmin,
    members: (byGroup.get(g.id) ?? []).map(toUserPublic),
    totals: totalsBy.get(g.id) ?? { owesCents: 0, owedCents: 0 },
  }));
}

/**
 * Detalle con miembros, productos visibles y saldos; null si no es miembro. `pre` va antes en el mismo batch.
 * Al admin (regla 19) se le muestra cualquier grupo con todos sus productos: los suyos como siempre y el resto en
 * vista de propietario (ver buildList). Los saldos del grupo siguen siendo los suyos.
 */
async function groupDetail(ctx: Ctx, viewerId: number, groupId: number, pre: Stmt[] = []): Promise<GroupDetail | null> {
  const { db } = ctx;
  const admin = ctx.isAdmin;
  const all = compact([...pre, chargesInsert(db, await readSync(db, viewerId, admin ? { groupId } : {}), ctx.now())]);
  const [groups, members, totals, ...list] = after(await db.batch([
    ...all,
    stmt(db, groupsSql('WHERE g.id = ?2', admin), viewerId, groupId),
    stmt(db, membersSql('AND m.group_id = ?2', admin), viewerId, groupId),
    stmt(db, groupTotalsSql('AND p.group_id = ?2'), viewerId, groupId),
    ...listStatements(db, viewerId, groupId, admin),
  ]), all) as [GroupRow[], MemberRow[], TotalsRow[], ...unknown[][]];
  const [summary] = summaries(groups, members, totals, viewerId, admin);
  if (!summary) return null;
  const products = buildList(list, viewerId, ctx.now(), admin).views.filter((v) => v.listed).map((v) => v.summary);
  return { ...summary, products };
}

function detailReply(detail: GroupDetail | null, status = 200) {
  if (!detail) throw groupNotFound();
  return { status, json: detail satisfies GroupDetail };
}

type Loaded = { group: { id: number; name: string; owner_id: number; owner_username: string }; memberIds: number[]; users: UserRow[] };

/**
 * Grupo del que el usuario es miembro (404 si no), sus miembros y, si se pide, los usuarios `userIds` que existen
 * (los desactivados solo si ya son miembros). `admin`: 403 si no es el administrador. El admin de la app pasa ambas (regla 19).
 */
async function loadGroup(ctx: Ctx, groupId: number, userId: number, admin: boolean, userIds: number[] = []): Promise<Loaded> {
  const { db } = ctx;
  const [g, m, u] = await db.batch([
    stmt(db, 'SELECT g.id, g.name, g.owner_id, o.username AS owner_username FROM groups g JOIN users o ON o.id = g.owner_id WHERE g.id = ?', groupId),
    stmt(db, 'SELECT user_id FROM group_members WHERE group_id = ?', groupId),
    stmt(db, 'SELECT id, username, avatar_updated_at, disabled_at FROM users WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(userIds)),
  ]);
  const group = g!.results[0] as Loaded['group'] | undefined;
  const memberIds = (m!.results as { user_id: number }[]).map((r) => r.user_id);
  if (!group || (!memberIds.includes(userId) && !ctx.isAdmin)) throw groupNotFound();
  if (admin && group.owner_id !== userId && !ctx.isAdmin) throw forbidden('Solo el administrador puede modificar el grupo.');
  const users = u!.results as (UserRow & { disabled_at: string | null })[];
  const missing = userIds.find((id) => !users.some((x) => x.id === id));
  if (missing !== undefined) throw new HttpError(400, 'unknown_user', 'El usuario no existe.', 'userIds');
  if (users.some((x) => x.disabled_at !== null && !memberIds.includes(x.id))) {
    throw new HttpError(400, 'user_disabled', 'Ese usuario está desactivado.', 'userIds');
  }
  return { group, memberIds, users };
}

const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

const removedNotice = (admin: string, name: string, userId: number): NotificationItem => ({
  userId, kind: 'group_removed', url: '/groups',
  title: `${admin} te ha quitado del grupo ${name}`,
  body: 'Tus productos y deudas no cambian.',
});

const addedNotice = (admin: string, name: string, members: string[], userId: number, url: string): NotificationItem => ({
  userId, kind: 'group_added', url,
  title: `${admin} te ha añadido al grupo ${name}`,
  body: `Miembros: ${members.join(', ')}.`,
});

export function groupRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/groups', async (ctx) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const pre = compact([chargesInsert(db, await readSync(db, user.id), ctx.now())]);
    const [groups, members, totals] = after(await db.batch([
      ...pre,
      stmt(db, groupsSql(''), user.id),
      stmt(db, membersSql(''), user.id),
      stmt(db, groupTotalsSql(''), user.id),
    ]), pre) as [GroupRow[], MemberRow[], TotalsRow[]];
    return { json: { groups: summaries(groups, members, totals, user.id, ctx.isAdmin) } satisfies GroupListResponse };
  });

  router.add('POST', '/api/groups', async (ctx) => {
    const user = requireUser(ctx);
    const result = validateGroupInput(await readJson(ctx.req));
    if (!result.ok) throw badRequest(result.errors[0]!);
    const { name } = result.value;
    const memberIds = result.value.memberIds.filter((id) => id !== user.id);
    const { db } = ctx;
    const users = (await db.prepare('SELECT id, username, avatar_updated_at, disabled_at FROM users WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(memberIds)).all<UserRow & { disabled_at: string | null }>()).results;
    if (users.length !== memberIds.length) throw new HttpError(400, 'unknown_user', 'El usuario no existe.', 'memberIds');
    if (users.some((u) => u.disabled_at !== null)) throw new HttpError(400, 'user_disabled', 'Ese usuario está desactivado.', 'memberIds');
    const now = ctx.now().toISOString();
    const newId = '(SELECT max(id) FROM groups)';
    const names = [user.username, ...users.map((u) => u.username).sort()];
    const [created] = await db.batch(compact([
      stmt(db, 'INSERT INTO groups (owner_id, name, created_at) VALUES (?, ?, ?)', user.id, name, now),
      stmt(db, `INSERT INTO group_members (group_id, user_id, added_at) SELECT ${newId}, value, ? FROM json_each(?)`,
        now, JSON.stringify([user.id, ...memberIds])),
      notificationsInsert(ctx, user.id, memberIds.map((id) => addedNotice(user.username, name, names, id, '')),
        { urlSql: `'/group?id=' || ${newId}` }),
    ]));
    return detailReply(await groupDetail(ctx, user.id, created!.meta.last_row_id), 201);
  });

  router.add('GET', '/api/groups/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    return detailReply(await groupDetail(ctx, user.id, id!));
  });

  router.add('PATCH', '/api/groups/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const invalid = validateGroupName(body.name);
    if (invalid) throw badRequest(invalid);
    await loadGroup(ctx, id!, user.id, true);
    const update = stmt(ctx.db, 'UPDATE groups SET name = ? WHERE id = ?', (body.name as string).trim(), id!);
    return detailReply(await groupDetail(ctx, user.id, id!, [update]));
  });

  router.add('DELETE', '/api/groups/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { group, memberIds } = await loadGroup(ctx, id!, user.id, true);
    const { db } = ctx;
    // ON DELETE CASCADE borra los miembros y ON DELETE SET NULL deja los productos sin grupo.
    await db.batch(compact([
      notificationsInsert(ctx, user.id, memberIds.map((uid) => ({
        userId: uid, kind: 'group_removed', url: '/groups',
        title: `${user.username} ha borrado el grupo ${group.name}`,
        body: 'Tus productos y deudas no cambian.',
      }))),
      stmt(db, 'DELETE FROM groups WHERE id = ?', group.id),
    ]));
    return { status: 204 };
  });

  router.add('PUT', '/api/groups/:id/members', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const raw = body.userIds;
    if (!Array.isArray(raw) || !raw.every(isPositiveInt) || new Set(raw).size !== raw.length) {
      throw new HttpError(400, 'invalid_members', 'Miembros no válidos.', 'userIds');
    }
    // El creador puede venir en la lista: como mucho MAX_GROUP_MEMBERS + 1 (se vuelve a comprobar sin él).
    if (raw.length > MAX_GROUP_MEMBERS + 1) throw new HttpError(400, 'too_many_members', `Máximo ${MAX_GROUP_MEMBERS} miembros.`, 'userIds');
    const { group, memberIds, users: found } = await loadGroup(ctx, id!, user.id, true, raw as number[]);
    // El administrador del grupo se mantiene siempre, lo envíe o no (aunque quien edite sea el admin de la app).
    const wanted = (raw as number[]).filter((uid) => uid !== group.owner_id);
    if (wanted.length > MAX_GROUP_MEMBERS) throw new HttpError(400, 'too_many_members', `Máximo ${MAX_GROUP_MEMBERS} miembros.`, 'userIds');
    const users = found.filter((u) => u.id !== group.owner_id);
    const added = wanted.filter((uid) => !memberIds.includes(uid));
    const removed = memberIds.filter((uid) => uid !== group.owner_id && !wanted.includes(uid));
    const { db } = ctx;
    const now = ctx.now().toISOString();
    const names = [group.owner_username, ...users.map((u) => u.username).sort()];
    const writes = compact([
      removed.length > 0 && stmt(db, 'DELETE FROM group_members WHERE group_id = ? AND user_id IN (SELECT value FROM json_each(?))',
        group.id, JSON.stringify(removed)),
      // Regla 11: un producto solo puede estar en un grupo de su propietario. Las shares no se tocan (regla 12).
      removed.length > 0 && stmt(db, 'UPDATE products SET group_id = NULL WHERE group_id = ? AND owner_id IN (SELECT value FROM json_each(?))',
        group.id, JSON.stringify(removed)),
      added.length > 0 && stmt(db, 'INSERT OR IGNORE INTO group_members (group_id, user_id, added_at) SELECT ?, value, ? FROM json_each(?)',
        group.id, now, JSON.stringify(added)),
      notificationsInsert(ctx, user.id, [
        ...added.map((uid) => addedNotice(user.username, group.name, names, uid, groupUrl(group.id))),
        ...removed.map((uid) => removedNotice(user.username, group.name, uid)),
      ]),
    ]);
    return detailReply(await groupDetail(ctx, user.id, group.id, writes));
  });

  router.add('POST', '/api/groups/:id/leave', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { group } = await loadGroup(ctx, id!, user.id, false);
    if (group.owner_id === user.id) {
      throw new HttpError(409, 'admin_cannot_leave', 'El administrador no puede salir del grupo: bórralo.');
    }
    const { db } = ctx;
    await db.batch([
      stmt(db, 'DELETE FROM group_members WHERE group_id = ? AND user_id = ?', group.id, user.id),
      stmt(db, 'UPDATE products SET group_id = NULL WHERE group_id = ? AND owner_id = ?', group.id, user.id),
    ]);
    return { status: 204 };
  });
}

