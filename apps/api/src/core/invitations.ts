// Regla 35: invitacións aos destinos que declara cada módulo (AppModule.invitations). Só se entra ao aceptar.
import {
  normalizeUsername, type AcceptInvitationResponse, type AdminInvitation, type Invitation, type InvitationListResponse,
} from '@colegas/shared';
import { requireUser, type Ctx } from './context.ts';
import { all, first, stmt, type Db, type Stmt } from './d1.ts';
import { HttpError, notFound, type Router } from './http.ts';
import type { InvitationRow, InvitationTarget, Registry } from './module.ts';
import { toUserPublic, USER_COLS, type UserRow } from './model.ts';
import { compact, notificationsInsert } from './notify.ts';
import { msg } from './i18n.ts';

export const INVITATIONS_URL = '/notificaciones';

/** O mesmo erro se non existe, está desactivado ou non quere invitacións: non se revela cal. */
export const notInvitable = (field: string) =>
  new HttpError(400, 'unknown_user', msg('Non hai ninguén con ese nome ou non admite invitacións.'), field);

/** `users.id` e `me` están bloqueados, en calquera dos dous sentidos (regla 37). */
export const blockedSql = (me: string) =>
  `EXISTS (SELECT 1 FROM blocks WHERE (blocker_id, blocked_id) IN (VALUES (users.id, ${me}), (${me}, users.id)))`;

/** Usuario co nome exacto que se pode atopar e invitar. */
export async function findInvitable(ctx: Ctx, username: unknown): Promise<UserRow | null> {
  if (typeof username !== 'string') return null;
  return first<UserRow>(ctx.db, `SELECT ${USER_COLS} FROM users WHERE username = ?1 AND disabled_at IS NULL AND hidden = 0 AND NOT ${blockedSql('?2')}`,
    normalizeUsername(username), ctx.user!.id);
}

/** Quen borra un destino borra as súas invitacións e a súa ligazón no mesmo batch: os ids reutilízanse. `ids`: SQL entre parénteses. */
export const invitationsDelete = (db: Db, kind: string, ids: string, ...params: unknown[]): Stmt[] =>
  ['invitations', 'invite_links'].map((table) => stmt(db, `DELETE FROM ${table} WHERE target_id IN ${ids} AND kind = ?`, ...params, kind));

/** ?1 ten unha invitación a `id`. */
export const invitedSql = (kind: string, id: string) =>
  `EXISTS (SELECT 1 FROM invitations i WHERE i.kind = '${kind}' AND i.target_id = ${id} AND i.user_id = ?1)`;

type Row = {
  id: number; user_id: number; invited_by: number; kind: string; target_id: number; data: string; created_at: string;
  from_username: string; from_avatar: string | null; info: string;
};
/** Unha invitación co seu destino xa lido. */
type Loaded = { row: Row; inv: InvitationRow; target: InvitationTarget; info: { name: string } };

/** As de módulos inactivos ou destinos que xa non existen non saen. `rest`: sobre `i`, `u` (o invitado) e `f` (quen invita). */
export async function loadInvitations(db: Db, modules: Registry, rest: string, ...params: unknown[]): Promise<(Loaded & { to: UserRow })[]> {
  const kinds = Object.entries(modules.invitations);
  if (kinds.length === 0) return [];
  const rows = await all<Row & { to_username: string; to_avatar: string | null }>(db,
    `SELECT * FROM (
       SELECT i.*, f.username AS from_username, f.avatar_updated_at AS from_avatar, u.username AS to_username, u.avatar_updated_at AS to_avatar,
              CASE i.kind ${kinds.map(([kind, t]) => `WHEN '${kind}' THEN (${t.info})`).join(' ')} END AS info
       FROM invitations i JOIN users f ON f.id = i.invited_by JOIN users u ON u.id = i.user_id WHERE ${rest}
     ) WHERE info IS NOT NULL ORDER BY id DESC LIMIT 100`, ...params);
  return rows.map((row) => ({
    row, target: modules.invitations[row.kind]!, info: JSON.parse(row.info),
    inv: { id: row.id, userId: row.user_id, invitedBy: row.invited_by, targetId: row.target_id, data: JSON.parse(row.data) },
    to: { id: row.user_id, username: row.to_username, avatar_updated_at: row.to_avatar },
  }));
}

export const toInvitation = ({ row, inv, target, info }: Loaded, now: Date): Invitation => ({
  id: row.id, type: row.kind, targetId: row.target_id, name: info.name,
  from: toUserPublic({ id: row.invited_by, username: row.from_username, avatar_updated_at: row.from_avatar }),
  ...target.details?.(inv, info, now),
});

/** Pendentes que recibiu ou enviou `userId`, para o admin. */
export async function adminInvitationsOf(ctx: Ctx, userId: number): Promise<AdminInvitation[]> {
  const list = await loadInvitations(ctx.db, ctx.modules, 'i.user_id = ?1 OR i.invited_by = ?1', userId);
  return list.map((l) => ({ ...toInvitation(l, ctx.now()), to: toUserPublic(l.to), createdAt: l.row.created_at }));
}

const invitationNotFound = () => notFound(msg('Esta invitación xa non está dispoñible.'));

/** Aviso a quen invitou (e, se acepta, a `watchers`), só se a invitación segue aí ao executarse o batch. */
function answerNotice(ctx: Ctx, { inv, target, info }: Loaded, accepted: boolean): Stmt | null {
  if (!target.answer) return null;
  const user = ctx.user!;
  const to = new Set([inv.invitedBy, ...(accepted ? target.watchers?.(info) ?? [] : [])]);
  const { answer } = target;
  return notificationsInsert(ctx, user.id, [...to].map((userId) => ({
    userId, kind: accepted ? 'invitation_accepted' : 'invitation_rejected', url: target.url(inv.targetId),
    title: accepted ? msg('{user} aceptou a invitación a {name}', { user: user.username, name: info.name })
      : msg('{user} rexeitou a invitación a {name}', { user: user.username, name: info.name }),
    body: answer(accepted),
  })), { where: 'EXISTS (SELECT 1 FROM invitations WHERE id = ?3)', params: [inv.id] });
}

export function invitationRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/invitations', async (ctx) => {
    const user = requireUser(ctx);
    const list = await loadInvitations(ctx.db, ctx.modules, 'i.user_id = ?', user.id);
    return { json: { invitations: list.map((l) => toInvitation(l, ctx.now())) } satisfies InvitationListResponse };
  });

  router.add('POST', '/api/invitations/:id/accept', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const [l] = await loadInvitations(db, ctx.modules, 'i.id = ? AND i.user_id = ?', id!, user.id);
    if (!l) throw invitationNotFound();
    const results = await db.batch(compact([l.target.join(ctx, l.inv, l.info), answerNotice(ctx, l, true), l.target.joined?.(ctx, l.inv, user.username), stmt(db, 'DELETE FROM invitations WHERE id = ?', id!)]));
    if (results.at(-1)!.meta.changes === 0) throw invitationNotFound();
    return { json: { url: l.target.url(l.inv.targetId) } satisfies AcceptInvitationResponse };
  });

  router.add('DELETE', '/api/invitations/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const [l] = await loadInvitations(db, ctx.modules, 'i.id = ?', id!);
    if (!l) throw invitationNotFound();
    const mine = l.inv.userId === user.id;
    if (!mine && !ctx.isAdmin && !await l.target.manages(ctx, l.inv, l.info, user.id)) throw invitationNotFound();
    await db.batch(compact([mine && answerNotice(ctx, l, false), stmt(db, 'DELETE FROM invitations WHERE id = ?', id!)]));
    return { status: 204 };
  });
}
