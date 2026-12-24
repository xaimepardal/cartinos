import { tr } from '../i18n.ts';
import { $ } from './ui.ts';

const setOpen = (button: HTMLElement, open: boolean): void => {
  button.setAttribute('aria-expanded', String(open));
  document.getElementById(button.getAttribute('aria-controls')!)!.hidden = !open;
};
const isOpen = (button: HTMLElement): boolean => button.getAttribute('aria-expanded') === 'true';

const toggle = $('#members-toggle');
const add = document.querySelector<HTMLElement>('#add-member');

toggle.addEventListener('click', () => setOpen(toggle, !isOpen(toggle)));
add?.addEventListener('click', () => {
  setOpen(add, !isOpen(add));
  if (isOpen(add)) $('#search').focus();
});

/** As invitacións sen aceptar van na lista: cóntanse no título para que se saiba sen abrila. */
export function setMembersTitle(members: number, invited = 0): void {
  const pending = invited ? ` · ${tr('Invitacións pendentes')}: ${invited}` : '';
  const summary = document.querySelector('#members-summary');
  if (summary) summary.textContent = members + pending;
  else $('#members-title').textContent = tr('Membros ({n})', { n: members }) + pending;
}

export function allowInvite(allowed: boolean): void {
  if (!add) return;
  add.hidden = !allowed;
  if (!allowed) setOpen(add, false);
}

/** Ao cambiar de bote ou calendario. */
export function closeMembers(): void {
  setOpen(toggle, false);
  if (!add) return;
  setOpen(add, false);
  $<HTMLInputElement>('#search').value = '';
  $('#search-results').hidden = true;
}
