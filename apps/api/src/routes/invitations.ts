// Regla 35: invitacións a produtos, calendarios e botes. Só se entra ao aceptar.
import {
  comparePeriods,
  firstPeriod,
  normalizeUsername,
  priceAt,
  shareAmountCents,
  type AcceptInvitationResponse,
  type AdminInvitation,
  type Invitation,
  type InvitationListResponse,
  type PendingInvite,
  type ShareKind,
} from '@colegas/shared';
import { requireUser, type Ctx } from '../context.ts';
import { all, first, stmt, type Db, type Stmt } from '../d1.ts';
import { HttpError, isUniqueViolation, notFound, type Router } from '../http.ts';
import { adminsSql, isProductAdmin, parsePrices, pricesSql } from '../ledger.ts';
import { toUserPublic, USER_COLS, type UserRow } from '../model.ts';
import { compact, notificationsInsert, productUrl, type NotificationItem } from '../notify.ts';

export const INVITATIONS_URL = '/notificaciones';

const GROUPS = {
  calendar: { col: 'calendar_id', members: 'calendar_members', url: (id: number) => `/quedada?id=${id}`, what: 'ao calendario' },
  pot: { col: 'pot_id', members: 'pot_members', url: (id: number) => `/botes?id=${id}`, what: 'ao bote' },
} as const;
type GroupType = keyof typeof GROUPS;

/** O mesmo erro se non existe, está desactivado ou non quere invitacións: non se revela cal. */
export const notInvitable = (field: string) =>
  new HttpError(400, 'unknown_user', 'Non hai ninguén con ese nome ou non admite invitacións.', field);

/** `users.id` e `me` están bloqueados, en calquera dos dous sentidos (regla 37). */
export const blockedSql = (me: string) =>
  `EXISTS (SELECT 1 FROM blocks WHERE (blocker_id, blocked_id) IN (VALUES (users.id, ${me}), (${me}, users.id)))`;

/** Usuario co nome exacto que se pode atopar e invitar. */
export async function findInvitable(ctx: Ctx, username: unknown): Promise<UserRow | null> {
  if (typeof username !== 'string') return null;
  return first<UserRow>(ctx.db, `SELECT ${USER_COLS} FROM users WHERE username = ?1 AND disabled_at IS NULL AND hidden = 0 AND NOT ${blockedSql('?2')}`,
    normalizeUsername(username), ctx.user!.id);
}

export const pendingStatement = (db: Db, type: GroupType, id: number): Stmt =>
  stmt(db, `SELECT i.id AS invitation_id, u.id, u.username, u.avatar_updated_at FROM invitations i JOIN users u ON u.id = i.user_id
            WHERE i.${GROUPS[type].col} = ? ORDER BY u.username`, id);
export const toPending = (rows: unknown[]): PendingInvite[] =>
  (rows as (UserRow & { invitation_id: number })[]).map((r) => ({ id: r.invitation_id, user: toUserPublic(r) }));

/** Invita a un calendario ou bote (os permisos compróbaos quen chama). */
export async function inviteToGroup(ctx: Ctx, type: GroupType, id: number, name: string, username: unknown, max: number): Promise<void> {
  const { db } = ctx;
  const actor = ctx.user!;
  const { col, members, what } = GROUPS[type];
  const invitee = await findInvitable(ctx, username);
  if (!invitee) throw notInvitable('username');
  const state = (await first<{ member: number; total: number }>(db,
    `SELECT EXISTS (SELECT 1 FROM ${members} WHERE ${col} = ?1 AND user_id = ?2) AS member,
            (SELECT count(*) FROM ${members} WHERE ${col} = ?1) + (SELECT count(*) FROM invitations WHERE ${col} = ?1) AS total`, id, invitee.id))!;
  if (state.member) throw new HttpError(409, 'already_member', 'Xa está dentro.', 'username');
  if (state.total >= max) throw new HttpError(409, 'too_many_members', `Como moito ${max} membros.`);
  try {
    await db.batch(compact([
      stmt(db, `INSERT INTO invitations (user_id, invited_by, ${col}, created_at) VALUES (?, ?, ?, ?)`, invitee.id, actor.id, id, ctx.now().toISOString()),
      notificationsInsert(ctx, actor.id, [{
        userId: invitee.id, kind: 'invitation', title: `${actor.username} invítate ${what} «${name}»`,
        body: 'Acepta ou rexeita a invitación en Avisos.', url: INVITATIONS_URL,
      }]),
    ]));
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'already_invited', 'Xa ten unha invitación pendente.', 'username');
    throw err;
  }
}

type InvitationRow = {
  id: number; user_id: number; invited_by: number; from_username: string; from_avatar: string | null; name: string;
  product_id: number | null; calendar_id: number | null; pot_id: number | null; owner_id: number | null;
  share_kind: ShareKind; share_value: number; billing_day: number; start_period: string; prices: string; admins: string; created_at: string;
};
const INVITATION_SQL = `SELECT i.*, f.username AS from_username, f.avatar_updated_at AS from_avatar, coalesce(p.name, c.name, b.name) AS name,
    p.owner_id, p.billing_day, p.start_period, ${pricesSql('p')} AS prices, ${adminsSql('p')} AS admins
  FROM invitations i JOIN users f ON f.id = i.invited_by
  LEFT JOIN products p ON p.id = i.product_id LEFT JOIN calendars c ON c.id = i.calendar_id LEFT JOIN pots b ON b.id = i.pot_id`;

const typeOf = (r: InvitationRow): Invitation['type'] => (r.product_id !== null ? 'product' : r.calendar_id !== null ? 'calendar' : 'pot');

/** Primeiro mes que pagaría se acepta agora. */
function startOf(r: InvitationRow, now: Date): string {
  const next = firstPeriod(now, r.billing_day);
  return comparePeriods(next, r.start_period) > 0 ? next : r.start_period;
}

function toInvitation(r: InvitationRow, now: Date): Invitation {
  const type = typeOf(r);
  return {
    id: r.id, type, targetId: (r.product_id ?? r.calendar_id ?? r.pot_id)!, name: r.name,
    from: toUserPublic({ id: r.invited_by, username: r.from_username, avatar_updated_at: r.from_avatar }),
    share: type !== 'product' ? null
      : { monthlyCents: shareAmountCents(priceAt(parsePrices(r.prices), startOf(r, now)), r.share_kind, r.share_value), billingDay: r.billing_day },
  };
}

/** Pendentes que recibiu ou enviou `userId`, para o admin. */
export async function adminInvitationsOf(ctx: Ctx, userId: number): Promise<AdminInvitation[]> {
  const rows = await all<InvitationRow & UserRow>(ctx.db,
    `SELECT x.*, u.username, u.avatar_updated_at FROM (${INVITATION_SQL}) x JOIN users u ON u.id = x.user_id
     WHERE x.user_id = ?1 OR x.invited_by = ?1 ORDER BY x.id DESC LIMIT 100`, userId);
  return rows.map((r) => ({ ...toInvitation(r, ctx.now()), to: toUserPublic({ ...r, id: r.user_id }), createdAt: r.created_at }));
}

const invitationNotFound = () => notFound('Esta invitación xa non está dispoñible.');

/** Aviso a quen invitou, só se a invitación segue aí ao executarse o batch. Nas quedadas non se avisa (regla 32). */
function answerNotice(ctx: Ctx, r: InvitationRow, accepted: boolean): Stmt | null {
  if (r.calendar_id !== null) return null;
  const user = ctx.user!;
  const url = r.product_id !== null ? productUrl(r.product_id) : GROUPS.pot.url(r.pot_id!);
  const item: Omit<NotificationItem, 'userId'> = {
    kind: accepted ? 'invitation_accepted' : 'invitation_rejected', url,
    title: `${user.username} ${accepted ? 'aceptou' : 'rexeitou'} a invitación a ${r.name}`,
    body: accepted ? 'Xa participa.' : r.product_id !== null ? 'A súa parte segue sendo túa.' : 'Non se engadiu.',
  };
  return notificationsInsert(ctx, user.id, [{ ...item, userId: r.invited_by }],
    { where: 'EXISTS (SELECT 1 FROM invitations WHERE id = ?3)', params: [r.id] });
}

export function invitationRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/invitations', async (ctx) => {
    const user = requireUser(ctx);
    const rows = await all<InvitationRow>(ctx.db, `${INVITATION_SQL} WHERE i.user_id = ? ORDER BY i.id DESC LIMIT 100`, user.id);
    return { json: { invitations: rows.map((r) => toInvitation(r, ctx.now())) } satisfies InvitationListResponse };
  });

  router.add('POST', '/api/invitations/:id/accept', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const r = await first<InvitationRow>(db, `${INVITATION_SQL} WHERE i.id = ? AND i.user_id = ?`, id!, user.id);
    if (!r) throw invitationNotFound();
    const type = typeOf(r);
    let join: Stmt;
    let url: string;
    if (type === 'product') {
      // Quen xa participara volve entrar sen que se lle cobren os meses de fóra. Os cargos créaos a sincronización (regla 5).
      join = stmt(db, `INSERT INTO shares (product_id, user_id, kind, value, start_period)
        SELECT product_id, user_id, share_kind, share_value, ?2 FROM invitations WHERE id = ?1
        ON CONFLICT (product_id, user_id) DO UPDATE SET kind = excluded.kind, value = excluded.value, start_period = excluded.start_period, end_period = NULL`,
        id!, startOf(r, ctx.now()));
      url = productUrl(r.product_id!);
    } else {
      const g = GROUPS[type];
      join = stmt(db, `INSERT INTO ${g.members} (${g.col}, user_id, added_at) SELECT ${g.col}, user_id, ?2 FROM invitations WHERE id = ?1
        ON CONFLICT DO NOTHING`, id!, ctx.now().toISOString());
      url = g.url(r[g.col]!);
    }
    const results = await db.batch(compact([join, answerNotice(ctx, r, true), stmt(db, 'DELETE FROM invitations WHERE id = ?', id!)]));
    if (results.at(-1)!.meta.changes === 0) throw invitationNotFound();
    return { json: { url } satisfies AcceptInvitationResponse };
  });

  router.add('DELETE', '/api/invitations/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const r = await first<InvitationRow>(db, `${INVITATION_SQL} WHERE i.id = ?`, id!);
    if (!r) throw invitationNotFound();
    const mine = r.user_id === user.id;
    if (!mine) {
      const type = typeOf(r);
      const manages = type === 'product'
        ? ctx.isAdmin || isProductAdmin({ owner_id: r.owner_id!, admins: r.admins }, user.id)
        : ctx.isAdmin || await first(db,
          `SELECT 1 FROM ${GROUPS[type].members} WHERE ${GROUPS[type].col} = ? AND user_id = ? AND is_admin = 1`, r[GROUPS[type].col]!, user.id) !== null;
      if (!manages) throw invitationNotFound();
    }
    await db.batch(compact([mine && answerNotice(ctx, r, false), stmt(db, 'DELETE FROM invitations WHERE id = ?', id!)]));
    return { status: 204 };
  });
}
