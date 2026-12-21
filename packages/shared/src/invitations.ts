import type { UserPublic } from './api.ts';
import type { ShareKind } from './money.ts';

/** GET /invitations → as miñas pendentes (regla 35), da máis recente á máis antiga. */
export type Invitation = {
  id: number;
  type: 'product' | 'calendar' | 'pot';
  /** Id do produto, calendario ou bote. */
  targetId: number;
  name: string;
  from: UserPublic;
  /** Só en produtos: a parte que se acepta. */
  share: { monthlyCents: number; billingDay: number } | null;
};
export type InvitationListResponse = { invitations: Invitation[] };

/** POST /invitations/:id/accept → ruta do que se acaba de aceptar. 404 se xa non existe (cancelada ou cambiada). */
export type AcceptInvitationResponse = { url: string };
/** DELETE /invitations/:id → 204. Rexéitaa o invitado ou cancélaa quen xestiona o produto, calendario ou bote. */

/** POST /calendars/:id/members e /pots/:id/members (admin): nome de usuario exacto. */
export type InviteRequest = { username: string };

/** Invitación sen responder, para quen xestiona. */
export type PendingInvite = { id: number; user: UserPublic };
export type PendingShare = PendingInvite & { kind: ShareKind; value: number; monthlyCents: number };
