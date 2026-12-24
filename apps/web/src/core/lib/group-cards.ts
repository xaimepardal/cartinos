import type { UserPublic } from '@colegas/shared';
import { tr } from '../i18n.ts';
import { iconSvg } from './icons.ts';
import { $, h, svg, userAvatar } from './ui.ts';

export type GroupCard = {
  id: number;
  name: string;
  line: string;
  tone?: 'owe' | 'owed' | undefined;
  /** Os primeiros membros; `members` é o total. */
  people: UserPublic[];
  members: number;
  canRename: boolean;
};

const strip = $('#group-cards');
/** Só se refai a tarxeta que cambia: consérvanse o foco e os avatares xa cargados. */
let drawn = new Map<number, { key: string; el: HTMLLIElement }>();
let current = 0;
/** A última que se desprazou á vista: unha allea non está na lista ata que carga o detalle. */
let revealed = 0;

/** Os outros primeiro, como na API. */
export const cardPeople = (members: { user: UserPublic }[], me: number): UserPublic[] =>
  members.map((m) => m.user).sort((a, b) => Number(a.id === me) - Number(b.id === me)).slice(0, 3);

function draw(c: GroupCard, selected: boolean, onPick: (id: number) => void, onRename: () => void): HTMLLIElement {
  const more = c.members - c.people.length;
  const main = h('button', { type: 'button', class: 'group-card__main', title: c.name, 'aria-current': selected && 'true' },
    h('span', { class: 'group-card__name' }, c.name),
    h('span', { class: `group-card__line${c.tone ? ` amount-${c.tone}` : ''}` }, c.line),
    h('span', { class: 'group-card__people', 'aria-hidden': 'true' },
      ...c.people.map((u) => userAvatar(u, 'avatar--xs')),
      more > 0 && h('span', { class: 'avatar avatar--xs group-card__more' }, `+${more}`)),
    h('span', { class: 'visually-hidden' }, tr('Membros ({n})', { n: c.members })));
  main.addEventListener('click', () => {
    if (c.id !== current) onPick(c.id);
  });
  if (!selected || !c.canRename) return h('li', { class: 'group-card' }, main);
  const rename = h('button', { type: 'button', class: 'icon-button group-card__edit', 'aria-label': tr('Renomear'), title: tr('Renomear') }, svg(iconSvg('edit')));
  rename.addEventListener('click', onRename);
  return h('li', { class: 'group-card' }, main, rename);
}

export function renderGroupCards(cards: GroupCard[], selected: number, onPick: (id: number) => void, onRename: () => void): void {
  const focused = [...drawn].find(([, d]) => d.el.contains(document.activeElement))?.[0];
  current = selected;
  drawn = new Map(cards.map((c) => {
    const key = JSON.stringify([c, c.id === selected]);
    const old = drawn.get(c.id);
    return [c.id, old?.key === key ? old : { key, el: draw(c, c.id === selected, onPick, onRename) }];
  }));
  const next = [...drawn.values()].map((d) => d.el);
  const shown = [...strip.children].slice(0, -1);
  shown.forEach((el, i) => next[i] ? el !== next[i] && el.replaceWith(next[i]) : el.remove());
  strip.lastElementChild!.before(...next.slice(shown.length));
  if (focused !== undefined && document.activeElement === document.body) drawn.get(focused)?.el.querySelector('button')?.focus({ preventScroll: true });
  const el = drawn.get(selected)?.el;
  if (!el || revealed === selected) return;
  const behavior = revealed ? 'auto' : 'instant';
  revealed = selected;
  // No seguinte fotograma: ao abrir a páxina a sección aínda está oculta.
  requestAnimationFrame(() => strip.scrollTo({ left: el.offsetLeft - (strip.clientWidth - el.offsetWidth) / 2, behavior }));
}
