import type { AdminUser } from '@colegas/shared';
import { formatDateTime } from './admin.ts';
import { iconSvg, type IconName } from './icons.ts';
import { $, h, parseServerDate, relativeTime, svg } from './ui.ts';
import { tr } from '../i18n.ts';

export function userChips(u: AdminUser): HTMLElement[] {
  const chips: HTMLElement[] = [];
  if (u.isAdmin) chips.push(h('span', { class: 'chip chip--plain chip--small chip--success' }, tr('Admin')));
  if (u.disabled) chips.push(h('span', { class: 'chip chip--plain chip--small chip--error' }, tr('Desactivado')));
  if (u.hidden) chips.push(h('span', { class: 'chip chip--plain chip--small', title: tr('Non sae nas buscas nin se pode invitar') }, tr('Sen invitacións')));
  chips.push(
    u.pushDevices > 0
      ? h('span', { class: 'chip chip--plain chip--small chip--info', title: tr('Dispositivos con avisos push activados') }, tr('Push · {pushDevices}', { pushDevices: u.pushDevices }))
      : h('span', { class: 'chip chip--plain chip--small', title: tr('Non ten avisos push activados en ningún dispositivo: só os verá no historial') }, tr('Sen push')),
  );
  return chips;
}

export const lastSeen = (u: AdminUser) => (u.lastSeenAt ? tr('Activo {time}', { time: relativeTime(parseServerDate(u.lastSeenAt)) }) : tr('Sen actividade'));

// ---- Ficha (/usuario) ----

export type UserPage = {
  id: number;
  /** Hace un cambio, avisa y vuelve a cargar la ficha. */
  act: (fn: () => Promise<unknown>, done: string) => Promise<void>;
  reload: () => Promise<void>;
};

export const when = (iso: string) => {
  const date = parseServerDate(iso);
  return h('time', { datetime: date.toISOString(), title: formatDateTime(date) }, relativeTime(date));
};
export const line = (...children: (Node | string | null)[]) => h('span', { class: 'list-item__supporting' }, ...children);
export const chip = (text: string, cls = '') => h('span', { class: `chip chip--plain chip--small ${cls}` }, text);

export function iconButton(icon: IconName, label: string, onClick: () => unknown): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label }, svg(iconSvg(icon)));
  b.addEventListener('click', onClick);
  return b;
}

export const row = (lead: Node | null, headline: string, lines: (Node | null)[], ...actions: (Node | null)[]) =>
  h('li', { class: 'list-item' }, lead, h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, headline), ...lines), ...actions);

export const linkRow = (href: string, lead: Node | null, headline: string, chips: Node[], lines: (Node | null)[]) =>
  h('li', null, h('a', { class: 'list-item', href }, lead,
    h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__title-row' }, h('span', { class: 'list-item__headline' }, headline), ...chips), ...lines),
    svg(iconSvg('chevronRight'))));

/** Rellena una lista; vacía, muestra `empty`. */
export function fill(selector: string, items: HTMLElement[], empty: string): void {
  $(selector).replaceChildren(...(items.length > 0 ? items : [h('li', { class: 'list-item' }, line(empty))]));
}

export const people = (n: number) => (n === 1 ? tr('1 persoa') : tr('{n} persoas', { n }));
