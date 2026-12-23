import type { UserPublic, UserSearchResponse } from '@colegas/shared';
import { api, debounce, h, handleError, userAvatar } from './ui.ts';
import { tr } from '../i18n.ts';

type Options = {
  input: HTMLInputElement;
  results: HTMLElement;
  /** Ids que no deben aparecer (ya añadidos, yo mismo). */
  exclude: () => Set<number>;
  onPick: (user: UserPublic) => void;
  /** Texto ao final de cada resultado: que pasa ao premelo. */
  action?: string;
};

/** Buscador por username exacto (GET /users?q=, regla 35) con el resultado clicable. */
export function attachUserSearch({ input, results, exclude, onPick, action }: Options): void {
  let seq = 0;
  const search = debounce(async (q: string) => {
    const mine = ++seq;
    if (!q) return void (results.hidden = true);
    try {
      const { users } = await api<UserSearchResponse>('GET', `/users?q=${encodeURIComponent(q)}`);
      if (mine !== seq) return; // respuesta obsoleta
      const skip = exclude();
      const candidates = users.filter((u) => !skip.has(u.id));
      results.replaceChildren(
        ...(candidates.length
          ? candidates.map((u) => {
              const btn = h('button', { class: 'list-item', type: 'button' }, userAvatar(u, 'avatar--sm'), h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, u.username)),
                action ? h('span', { class: 'search-results__action' }, action) : null);
              btn.addEventListener('click', () => {
                input.value = '';
                results.hidden = true;
                onPick(u);
              });
              return h('li', null, btn);
            })
          : [h('li', { class: 'list-item list-item__supporting' }, tr('Ninguén con ese nome exacto que admita invitacións'))]),
      );
      results.hidden = false;
    } catch (err) {
      handleError(err);
    }
  }, 250);

  input.addEventListener('input', () => search(input.value.trim().toLowerCase()));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') results.hidden = true;
    if (e.key === 'Enter') e.preventDefault(); // no enviar el formulario desde el buscador
  });
}
