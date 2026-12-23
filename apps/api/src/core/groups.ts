// Grupos con miembros y administradores (calendarios, botes): invitar, borrar y sacar cuentas eliminadas.
import { MAX_NAME_LENGTH, type PendingInvite, type Text, type UserPublic } from '@colegas/shared';
import type { Ctx } from './context.ts';
import { first, stmt, type Db, type Stmt } from './d1.ts';
import { HttpError, isUniqueViolation } from './http.ts';
import { findInvitable, INVITATIONS_URL, invitationsDelete, notInvitable } from './invitations.ts';
import type { InvitationTarget } from './module.ts';
import { toUserPublic, type UserRow } from './model.ts';
import { compact, notificationsInsert } from './notify.ts';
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

/** Los permisos los comprueba quien llama. */
export async function inviteToGroup(ctx: Ctx, g: Group, id: number, name: string, username: unknown): Promise<void> {
  const { db } = ctx;
  const actor = ctx.user!;
  const invitee = await findInvitable(ctx, username);
  if (!invitee) throw notInvitable('username');
  const state = (await first<{ member: number; total: number }>(db,
    `SELECT EXISTS (SELECT 1 FROM ${g.members} WHERE ${g.key} = ?1 AND user_id = ?2) AS member,
            (SELECT count(*) FROM ${g.members} WHERE ${g.key} = ?1) + (SELECT count(*) FROM invitations WHERE kind = ?3 AND target_id = ?1) AS total`,
    id, invitee.id, g.kind))!;
  if (state.member) throw new HttpError(409, 'already_member', msg('Xa está dentro.'), 'username');
  if (state.total >= g.max) throw new HttpError(409, 'too_many_members', msg('Como moito {max} membros.', { max: g.max }));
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

export const groupInvitation = (g: Group, answer?: InvitationTarget['answer']): InvitationTarget => ({
  info: `SELECT json_object('name', name) FROM ${g.table} WHERE id = i.target_id`,
  url: g.url,
  join: (env, inv) => stmt(env.db,
    `INSERT INTO ${g.members} (${g.key}, user_id, added_at) SELECT target_id, user_id, ?2 FROM invitations WHERE id = ?1 ON CONFLICT DO NOTHING`,
    inv.id, env.now().toISOString()),
  manages: async (env, inv, _info, userId) =>
    await first(env.db, `SELECT 1 FROM ${g.members} WHERE ${g.key} = ? AND user_id = ? AND is_admin = 1`, inv.targetId, userId) !== null,
  ...(answer ? { answer } : {}),
});

/** Borra el grupo con sus avisos e invitaciones. */
export const deleteGroup = (db: Db, g: Group, id: number): Stmt[] => [
  stmt(db, 'DELETE FROM notifications WHERE url = ?', g.url(id)),
  invitationsDelete(db, g.kind, `(${id})`),
  stmt(db, `DELETE FROM ${g.table} WHERE id = ?`, id),
];

/** Grupos sin nadie: tras sacar a una cuenta eliminada (leaveGroups) y antes de cleanGroups. */
export const emptyGroups = (g: Group) => `(SELECT id FROM ${g.table} WHERE id NOT IN (SELECT ${g.key} FROM ${g.members}))`;

export const leaveGroups = (db: Db, g: Group, ids: string): Stmt =>
  stmt(db, `DELETE FROM ${g.members} WHERE user_id IN (SELECT value FROM json_each(?))`, ids);

/** Borra los grupos que quedaron vacíos y, en los que quedaron sin administrador, nombra al miembro más antiguo. */
export const cleanGroups = (db: Db, g: Group): Stmt[] => [
  stmt(db, `DELETE FROM notifications WHERE url IN (SELECT ? || id FROM ${emptyGroups(g)})`, g.url(0).slice(0, -1)),
  invitationsDelete(db, g.kind, emptyGroups(g)),
  stmt(db, `DELETE FROM ${g.table} WHERE id IN ${emptyGroups(g)}`),
  stmt(db, `UPDATE ${g.members} SET is_admin = 1 WHERE (${g.key}, user_id) IN (
              SELECT ${g.key}, user_id FROM (SELECT ${g.key}, user_id, max(is_admin) OVER (PARTITION BY ${g.key}) AS admins,
                row_number() OVER (PARTITION BY ${g.key} ORDER BY added_at, user_id) AS n FROM ${g.members}) WHERE admins = 0 AND n = 1)`),
];
