import type { UserPublic } from './api.ts';

/** GET /invitations → as miñas pendentes (regla 35), da máis recente á máis antiga. */
export type Invitation = {
  id: number;
  /** El `kind` del destino que declara cada módulo. */
  type: string;
  targetId: number;
  name: string;
  from: UserPublic;
};
export type InvitationListResponse = { invitations: Invitation[] };

/** POST /invitations/:id/accept → ruta do que se acaba de aceptar. 404 se xa non existe (cancelada ou cambiada). */
export type AcceptInvitationResponse = { url: string };
/** DELETE /invitations/:id → 204. Rexéitaa o invitado ou cancélaa quen xestiona o produto, calendario ou bote. */

/** POST /calendars/:id/members e /pots/:id/members (admin): nome de usuario exacto. */
export type InviteRequest = { username: string };

/** Invitación sen responder, para quen xestiona. */
export type PendingInvite = { id: number; user: UserPublic };

/** Regla 45. */
export const INVITE_LINK_DAYS = 7;
/** El módulo añade los campos de su invitación (p. ej. `share`). */
export type InviteLink = { token: string; expiresAt: string };
/** GET /invite-links?type=&id= (quien gestiona). POST /invite-links {type, id, …} crea uno y anula el anterior. DELETE, con la misma query. */
export type InviteLinkResponse = { link: InviteLink | null };
/** POST /invite-links/open {token}. Con sesión crea la invitación; sin ella `id` es null; `url` si ya está dentro. 404 link_invalid, 409 link_full. */
export type OpenInviteLinkResponse = { url: string } | { invitation: Omit<Invitation, 'id'> & { id: number | null } };
