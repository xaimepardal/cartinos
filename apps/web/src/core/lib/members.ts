import { tr } from '../i18n.ts';
import { $ } from './ui.ts';

/** As invitacións sen aceptar van na lista: cóntanse no título para que se saiba sen abrila. */
export function setMembersTitle(members: number, invited = 0): void {
  $('#members-title').textContent = tr('Membros ({n})', { n: members }) + (invited ? ` · ${tr('Invitacións pendentes')}: ${invited}` : '');
}

export const closeMembers = (): void => void ($<HTMLDetailsElement>('#members-box').open = false);
