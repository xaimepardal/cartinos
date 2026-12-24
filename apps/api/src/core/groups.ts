// Grupos con miembros y administradores (calendarios, botes): invitar, borrar y sacar cuentas eliminadas.
import { literal, MAX_NAME_LENGTH, sentences, type PendingInvite, type Text, type UserPublic } from '@colegas/shared';
import type { Ctx } from './context.ts';
import { activityDelete, activityInsert } from './activity.ts';
import { all, first, stmt, type Db, type Stmt } from './d1.ts';
import { HttpError, isUniqueViolation } from './http.ts';
import { findInvitable, INVITATIONS_URL, invitationsDelete, notInvitable } from './invitations.ts';
import type { AccountHooks, ActivityEvent, ActivityInfo, Admission, InvitationTarget } from './module.ts';
import { toUserPublic, type UserRow } from './model.ts';
import { compact, notificationsInsert, type NotificationItem } from './notify.ts';
import { msg } from './i18n.ts';

export type Group = {
  /** `invitations.kind`. */
  kind: string;
  table: string;
  /** Tabla de miembros (user_id, is_admin, added_at) y su columna con el id del grupo. */
  members: string;
  key: string;
  max: number;
  url: (id: number) => string;
  /** Lista de grupos: adonde llevan los avisos de quien ya no puede abrirlo. */
  home: string;
  /** `kind` de los avisos de cambios del grupo. */
  changed: string;
  /** Título del aviso de invitación. */
  invite: (user: string, name: string) => Text;
};

export function parseName(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) throw new HttpError(400, 'invalid_name', msg('Nome de 1 a {n} caracteres.', { n: MAX_NAME_LENGTH }), 'name');
  return name;
}

/** Miembro ?1 del grupo cuyo id es la expresión `id`. */
export const memberSql = (g: Group, id: string) => `EXISTS (SELECT 1 FROM ${g.members} m WHERE m.${g.key} = ${id} AND m.user_id = ?1)`;
export const sharedGroupSql = (g: Group, a: string, b: string) =>
  `EXISTS (SELECT 1 FROM ${g.members} a JOIN ${g.members} b USING (${g.key}) WHERE a.user_id = ${a} AND b.user_id = ${b})`;

/** Primeros miembros del grupo cuyo id es la expresión `id`, en JSON; ?1 (quien consulta) va al final. */
export const peopleSql = (g: Group, id: string) =>
  `(SELECT json_group_array(json_object('id', id, 'username', username, 'avatar_updated_at', avatar_updated_at)) FROM (
     SELECT u.id, u.username, u.avatar_updated_at FROM ${g.members} m JOIN users u ON u.id = m.user_id
     WHERE m.${g.key} = ${id} ORDER BY u.id = ?1, m.is_admin DESC, u.username LIMIT 3))`;
export const toPeople = (json: string): UserPublic[] => (JSON.parse(json) as UserRow[]).map(toUserPublic);

export const pendingStatement = (db: Db, g: Group, id: number): Stmt =>
  stmt(db, `SELECT i.id AS invitation_id, u.id, u.username, u.avatar_updated_at FROM invitations i JOIN users u ON u.id = i.user_id
            WHERE i.kind = ? AND i.target_id = ? ORDER BY u.username`, g.kind, id);
export const toPending = (rows: unknown[]): PendingInvite[] =>
  (rows as (UserRow & { invitation_id: number })[]).map((r) => ({ id: r.invitation_id, user: toUserPublic(r) }));

/** Las invitaciones sin responder ocupan sitio. */
async function admits(db: Db, g: Group, id: number, userId: number | null): Promise<Admission> {
  const { member, total } = (await first<{ member: number; total: number }>(db,
    `SELECT EXISTS (SELECT 1 FROM ${g.members} WHERE ${g.key} = ?1 AND user_id = ?2) AS member,
            (SELECT count(*) FROM ${g.members} WHERE ${g.key} = ?1) + (SELECT count(*) FROM invitations WHERE kind = ?3 AND target_id = ?1) AS total`,
    id, userId, g.kind))!;
  return member ? 'member' : total >= g.max ? 'full' : 'ok';
}

/** Los permisos los comprueba quien llama. */
export async function inviteToGroup(ctx: Ctx, g: Group, id: number, name: string, username: unknown): Promise<void> {
  const { db } = ctx;
  const actor = ctx.user!;
  const invitee = await findInvitable(ctx, username);
  if (!invitee) throw notInvitable('username');
  const state = await admits(db, g, id, invitee.id);
  if (state === 'member') throw new HttpError(409, 'already_member', msg('Xa está dentro.'), 'username');
  if (state === 'full') throw new HttpError(409, 'too_many_members', msg('Como moito {max} membros.', { max: g.max }));
  try {
    await db.batch(compact([
      stmt(db, `INSERT INTO invitations (user_id, invited_by, kind, target_id, created_at) VALUES (?, ?, ?, ?, ?)`,
        invitee.id, actor.id, g.kind, id, ctx.now().toISOString()),
      notificationsInsert(ctx, actor.id, [{
        userId: invitee.id, kind: 'invitation', title: g.invite(actor.username, name),
        body: msg('Acepta ou rexeita a invitación en Avisos.'), url: INVITATIONS_URL,
      }]),
    ]));
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'already_invited', msg('Xa ten unha invitación pendente.'), 'username');
    throw err;
  }
}

export const groupInvitation = (g: Group, answer: InvitationTarget['answer']): InvitationTarget => ({
  info: `SELECT json_object('name', name) FROM ${g.table} WHERE id = i.target_id`,
  url: g.url,
  join: (env, inv) => stmt(env.db,
    `INSERT INTO ${g.members} (${g.key}, user_id, added_at) SELECT target_id, user_id, ?2 FROM invitations WHERE id = ?1 ON CONFLICT DO NOTHING`,
    inv.id, env.now().toISOString()),
  // A quien invitó ya le llega la respuesta.
  joined: (env, inv, username) => activityInsert(env, inv.userId, {
    scope: g.kind, targetId: inv.targetId, verb: 'joined', data: { user: username, skip: inv.invitedBy }, where: `EXISTS (SELECT 1 FROM invitations WHERE id = ${inv.id})`,
  }),
  manages: async (env, inv, _info, userId) =>
    await first(env.db, `SELECT 1 FROM ${g.members} WHERE ${g.key} = ? AND user_id = ? AND is_admin = 1`, inv.targetId, userId) !== null,
  admits: (env, id, _data, userId) => admits(env.db, g, id, userId),
  answer,
});

/** Borra el grupo con sus avisos e invitaciones. */
export const deleteGroup = (db: Db, g: Group, id: number): Stmt[] => [
  stmt(db, 'DELETE FROM notifications WHERE url = ?', g.url(id)),
  ...invitationsDelete(db, g.kind, `(${id})`),
  activityDelete(db, g.kind, `(${id})`),
  stmt(db, `DELETE FROM ${g.table} WHERE id = ?`, id),
];

/** Grupos sin nadie: tras sacar a una cuenta eliminada (leaveGroups) y antes de cleanGroups. */
export const emptyGroups = (g: Group) => `(SELECT id FROM ${g.table} WHERE id NOT IN (SELECT ${g.key} FROM ${g.members}))`;

export const leaveGroups = (db: Db, g: Group, ids: string): Stmt =>
  stmt(db, `DELETE FROM ${g.members} WHERE user_id IN (SELECT value FROM json_each(?))`, ids);

/** Borra los grupos que quedaron vacíos y, en los que quedaron sin administrador, nombra al miembro más antiguo. */
export const cleanGroups = (db: Db, g: Group): Stmt[] => [
  stmt(db, `DELETE FROM notifications WHERE url IN (SELECT ? || id FROM ${emptyGroups(g)})`, g.url(0).slice(0, -1)),
  ...invitationsDelete(db, g.kind, emptyGroups(g)),
  activityDelete(db, g.kind, emptyGroups(g)),
  stmt(db, `DELETE FROM ${g.table} WHERE id IN ${emptyGroups(g)}`),
  stmt(db, `UPDATE ${g.members} SET is_admin = 1 WHERE (${g.key}, user_id) IN (
              SELECT ${g.key}, user_id FROM (SELECT ${g.key}, user_id, max(is_admin) OVER (PARTITION BY ${g.key}) AS admins,
                row_number() OVER (PARTITION BY ${g.key} ORDER BY added_at, user_id) AS n FROM ${g.members}) WHERE admins = 0 AND n = 1)`),
];

// ---- Avisos (regla 42) ----

export const groupMembers = async (db: Db, g: Group, id: number): Promise<number[]> =>
  (await all<{ user_id: number }>(db, `SELECT user_id FROM ${g.members} WHERE ${g.key} = ?`, id)).map((r) => r.user_id);

/** Aviso inmediato a quien deja de ver el grupo: no puede esperar a la cola. */
export const goneNotice = (ctx: Ctx, g: Group, userIds: number[], name: string, body: Text): Stmt | null =>
  notificationsInsert(ctx, ctx.user!.id, userIds.map((userId) => ({ userId, kind: g.changed, title: literal(name), body, url: g.home })));

export const deletedText = (user: string): Text => msg('{user} borrouno.', { user });
export const removedText = (user: string): Text => msg('{user} quitoute.', { user });

/** Cambios de miembros, administradores y nombre; `extra`, los propios del módulo. */
export function groupDigest(g: Group, targetId: number, actor: string, info: ActivityInfo, events: ActivityEvent[], extra: Text[] = []): NotificationItem[] {
  const texts: { text: Text; skip?: number }[] = extra.map((text) => ({ text }));
  for (const { verb, data } of events) {
    if (verb === 'joined') texts.push({ text: msg('{user} entrou.', { user: actor }), skip: data.skip });
    else if (verb === 'left') texts.push({ text: msg('{user} saíu.', { user: actor }) });
    else if (verb === 'removed') texts.push({ text: msg('{user} quitou a {who}.', { user: actor, who: data.who }) });
  }
  for (const list of Map.groupBy(events.filter((e) => e.verb === 'admin'), (e) => e.ref).values()) {
    const { who, on } = list.at(-1)!.data;
    // Cada evento es un cambio: si son pares, quedó como estaba.
    if (list.length % 2 === 1) texts.push({ text: on ? msg('{user} nomeou administrador a {who}.', { user: actor, who }) : msg('{user} quitoulle a administración a {who}.', { user: actor, who }) });
  }
  const from = events.find((e) => e.verb === 'renamed')?.data.from;
  if (from !== undefined && from !== info.name) texts.push({ text: msg('{user} cambiou o nome: antes era «{from}».', { user: actor, from }) });
  return info.members.flatMap((userId) => {
    const mine = texts.filter((t) => t.skip !== userId).map((t) => t.text);
    return mine.length === 0 ? [] : [{ userId, kind: g.changed, title: msg('Cambios en «{name}»', { name: info.name }), body: sentences(...mine), url: g.url(targetId) }];
  });
}

/** Al eliminar una cuenta, aviso a los demás de sus grupos. */
export const closeGroups = (g: Group): NonNullable<AccountHooks['close']> => async ({ db }, _userIds, actor) => {
  if (!actor) return { writes: [], notices: [] };
  const rows = await all<{ id: number; name: string; user_id: number }>(db,
    `SELECT t.id, t.name, m.user_id FROM ${g.members} m JOIN ${g.table} t ON t.id = m.${g.key}
     WHERE m.${g.key} IN (SELECT ${g.key} FROM ${g.members} WHERE user_id = ?1) AND m.user_id != ?1`, actor.id);
  return {
    writes: [],
    notices: rows.map((r) => ({
      userId: r.user_id, kind: g.changed, title: msg('Cambios en «{name}»', { name: r.name }), body: msg('{user} eliminou a súa conta.', { user: actor.username }), url: g.url(r.id),
    })),
  };
};
