import type { BlockListResponse, BlockRequest, UserPublic } from '@colegas/shared';
import { $, api, h, handleError, HttpError, setFieldError, toast, userAvatar } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

/** Persoas bloqueadas (regra 37). */
export async function loadBlocks(): Promise<void> {
  const { users } = await api<BlockListResponse>('GET', '/blocks');
  $('#block-list').replaceChildren(...users.map(item));
  $('#block-list').hidden = users.length === 0;
}

function item(u: UserPublic): HTMLLIElement {
  const undo = h('button', { type: 'button', class: 'btn btn--text', 'aria-label': tr('Desbloquear a {user}', { user: u.username }) }, tr('Desbloquear'));
  undo.addEventListener('click', async () => {
    try {
      await api('DELETE', `/blocks/${u.id}`);
      toast(tr('Desbloqueaches a {user}', { user: u.username }));
      await loadBlocks();
    } catch (err) {
      handleError(err);
    }
  });
  return h('li', { class: 'list-item' }, userAvatar(u, 'avatar--sm'),
    h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, u.username)), undo);
}

const input = $<HTMLInputElement>('#block-username');
input.addEventListener('input', () => setFieldError(input, null));
$('#block-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!input.value.trim()) return;
  try {
    const u = await api<UserPublic>('POST', '/blocks', { username: input.value } satisfies BlockRequest);
    input.value = '';
    toast(tr('Bloqueaches a {user}', { user: u.username }));
    await loadBlocks();
  } catch (err) {
    if (err instanceof HttpError && err.field === 'username') setFieldError(input, err.message);
    else handleError(err);
  }
});
