// Regla 45: enlace para invitar a quien aún no tiene cuenta. Abrirlo crea una invitación normal, que hay que aceptar (regla 35).
import { INVITE_LINK_DAYS, type InviteLink, type InviteLinkResponse, type OpenInviteLinkResponse } from '@colegas/shared';
import { requireUser, type Ctx } from './context.ts';
import { newHandle } from './crypto.ts';
import { first, run } from './d1.ts';
import { HttpError, notFound, readJson, type Router } from './http.ts';
import { blockedSql, loadInvitations, toInvitation } from './invitations.ts';
import type { InvitationRow, InvitationTarget } from './module.ts';
import { toUserPublic } from './model.ts';
import { msg } from './i18n.ts';

type LinkRow = { kind: string; target_id: number; token: string; data: string; created_by: number; expires_at: string };
type Destination = { kind: string; id: number; target: InvitationTarget; info: { name: string } };

const linkInvalid = () => new HttpError(404, 'link_invalid', msg('A ligazón caducou ou xa non serve. Pide outra a quen cha enviou.'));

async function destination(ctx: Ctx, kind: unknown, id: number): Promise<Destination | null> {
  if (typeof kind !== 'string' || !Object.hasOwn(ctx.modules.invitations, kind) || !Number.isSafeInteger(id)) return null;
  const target = ctx.modules.invitations[kind]!;
  const row = await first<{ info: string | null }>(ctx.db, `SELECT (${target.info}) AS info FROM (SELECT ? AS target_id) i`, id);
  return row?.info ? { kind, id, target, info: JSON.parse(row.info) } : null;
}

const asInvitation = (l: LinkRow, userId = 0): InvitationRow =>
  ({ id: 0, userId, invitedBy: l.created_by, targetId: l.target_id, data: JSON.parse(l.data) });

/** 404 también si no lo gestiona: no se revela que existe. */
async function managed(ctx: Ctx, kind: unknown, id: number): Promise<Destination> {
  const user = requireUser(ctx);
  const d = await destination(ctx, kind, id);
  const inv = { id: 0, userId: 0, invitedBy: user.id, targetId: id, data: {} };
  if (!d || !(ctx.isAdmin || await d.target.manages(ctx, inv, d.info, user.id))) throw notFound();
  return d;
}

const toLink = (ctx: Ctx, d: Destination, l: LinkRow): InviteLink =>
  ({ token: l.token, expiresAt: l.expires_at, ...d.target.details?.(asInvitation(l), d.info, ctx.now()) });

/** Deja de valer si quien lo creó ya no gestiona el destino o tiene la cuenta desactivada. */
async function openable(ctx: Ctx, token: unknown) {
  if (typeof token !== 'string' || !/^[0-9a-f]{32}$/.test(token)) throw linkInvalid();
  const l = await first<LinkRow & { username: string; avatar_updated_at: string | null; is_admin: number; blocked: number }>(ctx.db,
    `SELECT l.*, users.username, users.avatar_updated_at, users.is_admin, ${blockedSql('?3')} AS blocked
     FROM invite_links l JOIN users ON users.id = l.created_by WHERE l.token = ?1 AND l.expires_at > ?2 AND users.disabled_at IS NULL`,
    token, ctx.now().toISOString(), ctx.user?.id ?? 0);
  const d = l && !l.blocked ? await destination(ctx, l.kind, l.target_id) : null;
  if (!l || !d || !(l.is_admin || await d.target.manages(ctx, asInvitation(l), d.info, l.created_by))) throw linkInvalid();
  return { l, d };
}

export function inviteLinkRoutes(router: Router<Ctx>): void {
  const query = (ctx: Ctx) => [ctx.url.searchParams.get('type'), Number(ctx.url.searchParams.get('id'))] as const;

  router.add('GET', '/api/invite-links', async (ctx) => {
    const d = await managed(ctx, ...query(ctx));
    const l = await first<LinkRow>(ctx.db, 'SELECT * FROM invite_links WHERE kind = ? AND target_id = ? AND expires_at > ?', d.kind, d.id, ctx.now().toISOString());
    return { json: { link: l && toLink(ctx, d, l) } satisfies InviteLinkResponse };
  });

  router.add('POST', '/api/invite-links', async (ctx) => {
    const body = await readJson(ctx.req);
    const d = await managed(ctx, body.type, Number(body.id));
    const data = d.target.linkData?.(body) ?? {};
    if (await d.target.admits(ctx, d.id, data, null) === 'full') {
      throw new HttpError(409, 'link_full', msg('Non cabe ninguén máis: chegouse ao máximo de persoas ou as partes superan o prezo.'));
    }
    const l: LinkRow = {
      kind: d.kind, target_id: d.id, token: newHandle(), data: JSON.stringify(data), created_by: ctx.user!.id,
      expires_at: new Date(ctx.now().getTime() + INVITE_LINK_DAYS * 24 * 3600_000).toISOString(),
    };
    await run(ctx.db, 'INSERT OR REPLACE INTO invite_links (kind, target_id, token, data, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      l.kind, l.target_id, l.token, l.data, l.created_by, l.expires_at);
    return { status: 201, json: { link: toLink(ctx, d, l) } satisfies InviteLinkResponse };
  });

  router.add('DELETE', '/api/invite-links', async (ctx) => {
    const d = await managed(ctx, ...query(ctx));
    await run(ctx.db, 'DELETE FROM invite_links WHERE kind = ? AND target_id = ?', d.kind, d.id);
    return { status: 204 };
  });

  router.add('POST', '/api/invite-links/open', async (ctx) => {
    // Sin límite por IP: varios amigos pueden abrirlo desde la misma wifi, y el token no se puede adivinar.
    const { l, d } = await openable(ctx, (await readJson(ctx.req)).token);
    const { db, user } = ctx;
    const mine = async () => (user
      ? (await loadInvitations(db, ctx.modules, 'i.kind = ? AND i.target_id = ? AND i.user_id = ?', d.kind, d.id, user.id))[0] : undefined);
    const reply = (invitation: Extract<OpenInviteLinkResponse, { invitation: unknown }>['invitation']) =>
      ({ json: { invitation } satisfies OpenInviteLinkResponse });

    const pending = await mine();
    if (pending) return reply(toInvitation(pending, ctx.now()));
    const inv = asInvitation(l, user?.id);
    const state = await d.target.admits(ctx, d.id, inv.data, user?.id ?? null);
    if (state === 'member') return { json: { url: d.target.url(d.id) } satisfies OpenInviteLinkResponse };
    if (state === 'full') throw new HttpError(409, 'link_full', msg('Xa non queda sitio. Fala con {user}.', { user: l.username }));
    if (!user) {
      return reply({
        id: null, type: d.kind, targetId: d.id, name: d.info.name,
        // Las fotos solo se sirven con sesión.
        from: toUserPublic({ id: l.created_by, username: l.username, avatar_updated_at: null }),
        ...d.target.details?.(inv, d.info, ctx.now()),
      });
    }
    // La condición repite que el enlace sigue ahí: pudo desactivarse entre medias.
    await run(db, `INSERT INTO invitations (user_id, invited_by, kind, target_id, data, created_at)
                   SELECT ?1, created_by, kind, target_id, data, ?2 FROM invite_links WHERE token = ?3 ON CONFLICT DO NOTHING`,
      user.id, ctx.now().toISOString(), l.token);
    const created = await mine();
    if (!created) throw linkInvalid();
    return reply(toInvitation(created, ctx.now()));
  });
}
