import type { PendingInvite } from '@colegas/shared';
import { iconSvg } from './icons.ts';
import { api, h, handleError, svg, toast, userAvatar } from './ui.ts';
import { tr } from '../i18n.ts';

/** Invitación sin responder, vista por quien gestiona, con botón para cancelarla (regla 35). */
export function pendingInviteItem(i: PendingInvite, reload: () => Promise<unknown>, text = tr('Pendente de aceptar')): HTMLLIElement {
  const cancel = h('button', { type: 'button', class: 'icon-button', 'aria-label': tr('Cancelar a invitación a {user}', { user: i.user.username }) }, svg(iconSvg('close')));
  cancel.addEventListener('click', async () => {
    try {
      await api('DELETE', `/invitations/${i.id}`);
      toast(tr('Invitación cancelada'));
    } catch (err) {
      handleError(err);
    }
    await reload().catch(handleError);
  });
  return h('li', { class: 'list-item' },
    userAvatar(i.user, 'avatar--sm'),
    h('span', { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, i.user.username),
      h('span', { class: 'list-item__supporting' }, text)),
    cancel);
}
