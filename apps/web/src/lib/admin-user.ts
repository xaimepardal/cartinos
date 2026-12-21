import { formatCents, type AdminUser } from '@colegas/shared';
import { h, parseServerDate, relativeTime } from './ui.ts';

export function userChips(u: AdminUser): HTMLElement[] {
  const chips: HTMLElement[] = [];
  if (u.isAdmin) chips.push(h('span', { class: 'chip chip--plain chip--small chip--success' }, 'Admin'));
  if (u.email === null) chips.push(h('span', { class: 'chip chip--plain chip--small', title: 'Sen email non pode volver entrar' }, 'Sen email'));
  if (u.disabled) chips.push(h('span', { class: 'chip chip--plain chip--small chip--error' }, 'Desactivado'));
  if (u.hidden) chips.push(h('span', { class: 'chip chip--plain chip--small', title: 'Non sae nas buscas nin se pode invitar' }, 'Sen invitacións'));
  chips.push(
    u.pushDevices > 0
      ? h('span', { class: 'chip chip--plain chip--small chip--info', title: 'Dispositivos con avisos push activados' }, `Push · ${u.pushDevices}`)
      : h('span', { class: 'chip chip--plain chip--small', title: 'Non ten avisos push activados en ningún dispositivo: só os verá no historial' }, 'Sen push'),
  );
  return chips;
}

export const lastSeen = (u: AdminUser) => (u.lastSeenAt ? `Activo ${relativeTime(parseServerDate(u.lastSeenAt))}` : 'Sen actividade');

export function balanceLine(u: AdminUser): HTMLSpanElement {
  return h(
    'span',
    { class: 'list-item__supporting' },
    'Debe ',
    h('span', { class: u.totals.owesCents > 0 ? 'amount-owe' : '' }, formatCents(u.totals.owesCents)),
    ' · Débenlle ',
    h('span', { class: u.totals.owedCents > 0 ? 'amount-owed' : '' }, formatCents(u.totals.owedCents)),
  );
}
