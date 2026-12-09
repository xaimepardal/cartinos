import { validateGroupName, type GroupDetail, type GroupInput, type GroupMembersInput, type UserPublic } from '@cartinos/shared';
import { iconSvg } from '../lib/icons.ts';
import { attachUserSearch } from '../lib/user-search.ts';
import { $, api, h, handleError, HttpError, loadMe, setFieldError, svg, userAvatar } from '../lib/ui.ts';

const form = $<HTMLFormElement>('#group-form');
const nameInput = $<HTMLInputElement>('#name');
const membersList = $('#members');
const saveBtn = $<HTMLButtonElement>('#save');

const editId = location.pathname.includes('/edit') ? Number(new URLSearchParams(location.search).get('id')) : null;
let existing: GroupDetail | null = null;
let me: UserPublic;
/** Miembros editables (todos menos el administrador, que siempre se mantiene). */
let members: UserPublic[] = [];

async function init(): Promise<void> {
  try {
    if (editId !== null && (!Number.isSafeInteger(editId) || editId <= 0)) return location.replace('/groups');
    const [m, detail] = await Promise.all([loadMe(), editId === null ? null : api<GroupDetail>('GET', `/groups/${editId}`)]);
    me = m.user;
    if (detail) {
      if (!(detail.isAdmin || m.isAdmin)) return location.replace(`/group?id=${detail.id}`);
      existing = detail;
      fill(detail);
    }
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return location.replace('/groups');
    return handleError(err);
  }
  $('#loading').hidden = true;
  form.hidden = false;
  render();
  if (!existing) nameInput.focus();
}

function fill(g: GroupDetail): void {
  $('#form-title').textContent = 'Editar grupo';
  document.title = 'Editar grupo · Cartiños';
  const back = `/group?id=${g.id}`;
  $<HTMLAnchorElement>('#cancel').href = back;
  document.querySelector<HTMLAnchorElement>('.top-app-bar a.icon-button')?.setAttribute('href', back);
  nameInput.value = g.name;
  members = g.members.filter((u) => u.id !== g.admin.id);
}

function render(): void {
  const admin = existing?.admin ?? me;
  const adminRow = h(
    'li',
    { class: 'member-row' },
    userAvatar(admin),
    h(
      'span',
      { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, admin.id === me.id ? `${admin.username} (tú)` : admin.username),
      h('span', { class: 'list-item__supporting' }, 'Administrador'),
    ),
  );
  const rows = members.map((u) => {
    const remove = h('button', { class: 'icon-button', type: 'button', 'aria-label': `Quitar a ${u.username}` }, svg(iconSvg('close')));
    remove.addEventListener('click', () => {
      members = members.filter((x) => x.id !== u.id);
      render();
      $('#search').focus();
    });
    return h('li', { class: 'member-row' }, userAvatar(u), h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, u.username)), remove);
  });
  membersList.replaceChildren(adminRow, ...rows);
  update();
}

function update(): boolean {
  const err = validateGroupName(nameInput.value);
  setFieldError(nameInput, nameInput.value && err ? err.message : null);
  saveBtn.disabled = err !== null;
  return err === null;
}

nameInput.addEventListener('input', update);

attachUserSearch({
  input: $<HTMLInputElement>('#search'),
  results: $('#search-results'),
  exclude: () => new Set([existing?.admin.id ?? me.id, ...members.map((u) => u.id)]),
  onPick: (u) => {
    members.push(u);
    render();
  },
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!update()) return;
  saveBtn.disabled = true;
  const name = nameInput.value.trim();
  const memberIds = members.map((u) => u.id);
  try {
    let id: number;
    if (existing) {
      id = existing.id;
      if (name !== existing.name) {
        await api<unknown>('PATCH', `/groups/${id}`, { name } satisfies Pick<GroupInput, 'name'>);
        existing.name = name; // si falla lo siguiente, reintentar no repite el PATCH
      }
      const before = existing.members.filter((u) => u.id !== existing!.admin.id).map((u) => u.id).sort().join();
      if ([...memberIds].sort().join() !== before) {
        await api<GroupDetail>('PUT', `/groups/${id}/members`, { userIds: memberIds } satisfies GroupMembersInput);
      }
    } else {
      id = (await api<GroupDetail>('POST', '/groups', { name, memberIds } satisfies GroupInput)).id;
    }
    location.href = `/group?id=${id}`;
  } catch (err) {
    saveBtn.disabled = false;
    if (err instanceof HttpError && err.field === 'name') setFieldError(nameInput, err.message);
    else handleError(err);
  }
});

void init();
