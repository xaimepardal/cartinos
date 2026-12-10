import type { GroupDetail, MeResponse } from '@cartinos/shared';
import { productItem, totalsLine } from '../lib/products.ts';
import { $, api, confirmDialog, h, handleError, HttpError, loadMe, userAvatar } from '../lib/ui.ts';

const id = Number(new URLSearchParams(location.search).get('id'));

async function init(): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) return notFound();
  let g: GroupDetail;
  let me: MeResponse;
  try {
    [me, g] = await Promise.all([loadMe(), api<GroupDetail>('GET', `/groups/${id}`)]);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return notFound();
    $('#loading').hidden = true;
    return handleError(err);
  }
  $('#loading').hidden = true;
  render(g, me);
  $('#group').hidden = false;
}

function notFound(): void {
  $('#loading').hidden = true;
  $('#not-found').hidden = false;
}

function render(g: GroupDetail, me: MeResponse): void {
  document.title = `${g.name} · Cartiños`;
  const mine = g.admin.id === me.user.id;
  // Un admin de la app gestiona cualquier grupo (regla 19); la API debería marcar isAdmin, me.isAdmin es el respaldo.
  const canManage = g.isAdmin || me.isAdmin;
  const isMember = g.members.some((u) => u.id === me.user.id);
  $('#g-name').textContent = g.name;
  $('#g-admin').textContent = mine ? 'Administras este grupo' : `Administrado por ${g.admin.username}`;
  $('#g-totals').replaceChildren(totalsLine(g.totals, ''));
  $('#g-totals').hidden = !isMember; // un admin ajeno al grupo no tiene saldo en él
  $('#admin-view').hidden = !(me.isAdmin && !mine);

  $('#admin-actions').hidden = !canManage;
  $('#member-actions').hidden = mine || !isMember;
  $<HTMLAnchorElement>('#edit-link').href = `/group/edit?id=${g.id}`;

  // Administrador primero; el resto por nombre.
  const members = [...g.members].sort((a, b) => (a.id === g.admin.id ? -1 : b.id === g.admin.id ? 1 : a.username.localeCompare(b.username, 'gl')));
  $('#members-title').textContent = `Membros (${members.length})`;
  $('#members').replaceChildren(
    ...members.map((u) =>
      h('span', { class: 'chip member-chip' }, userAvatar(u, 'avatar--xs'), u.id === g.admin.id ? `${u.username} · admin` : u.username),
    ),
  );

  const list = $('#products');
  list.replaceChildren(...g.products.map(productItem));
  list.hidden = g.products.length === 0;
  $('#no-products').hidden = g.products.length > 0;
}

$('#delete-btn').addEventListener('click', async () => {
  if (!(await confirmDialog($<HTMLDialogElement>('#delete-dialog')))) return;
  try {
    await api<void>('DELETE', `/groups/${id}`);
    location.href = '/groups';
  } catch (err) {
    handleError(err);
  }
});

$('#leave-btn').addEventListener('click', async () => {
  if (!(await confirmDialog($<HTMLDialogElement>('#leave-dialog')))) return;
  try {
    await api<void>('POST', `/groups/${id}/leave`);
    location.href = '/groups';
  } catch (err) {
    handleError(err);
  }
});

void init();
