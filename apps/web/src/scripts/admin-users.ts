import {
  normalizeEmail,
  normalizeUsername,
  validateEmail,
  validateUsername,
  type AdminCreateUserRequest,
  type AdminCreateUserResponse,
  type AdminUser,
  type AdminUserListResponse,
} from '@colegas/shared';
import { openMessage } from '../lib/admin-message.ts';
import { balanceLine, lastSeen, userChips } from '../lib/admin-user.ts';
import { adminApi } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import { $, debounce, h, handleError, HttpError, setFieldError, svg, userAvatar } from '../lib/ui.ts';

const FILTERS: { label: string; test: (u: AdminUser) => boolean }[] = [
  { label: 'Todos', test: () => true },
  { label: 'Con débeda', test: (u) => u.totals.owesCents > 0 },
  { label: 'Administradores', test: (u) => u.isAdmin },
  { label: 'Sen email', test: (u) => u.email === null },
  { label: 'Desactivados', test: (u) => u.disabled },
];

let myId = 0;
let query = '';
let seq = 0;
let users: AdminUser[] = [];
let filter = FILTERS[0]!;

const list = $('#user-list');
const searchInput = $<HTMLInputElement>('#user-search');

export function initUsers(meId: number): void {
  myId = meId;
  searchInput.addEventListener('input', () => search(normalizeUsername(searchInput.value)));
  void loadUsers();
}

const search = debounce((q: string) => {
  query = q;
  void loadUsers();
}, 250);

async function loadUsers(): Promise<void> {
  const mine = ++seq;
  try {
    const res = await adminApi<AdminUserListResponse>('GET', `/users${query ? `?q=${encodeURIComponent(query)}` : ''}`);
    if (mine !== seq) return; // respuesta obsoleta
    users = res.users;
    render();
  } catch (err) {
    handleError(err);
  } finally {
    $('#users-loading').hidden = true;
  }
}

function render(): void {
  const filters = $('#user-filters');
  // Sin coincidencias no se ofrece el filtro, salvo que sea el elegido.
  filters.replaceChildren(...FILTERS.map((f) => ({ f, n: users.filter(f.test).length })).filter(({ f, n }) => n > 0 || f === filter).map(({ f, n }) => {
    const b = h('button', { type: 'button', class: 'chip chip--plain chip--action', 'aria-pressed': String(f === filter) }, `${f.label} · ${n}`);
    b.addEventListener('click', () => {
      filter = f;
      render();
    });
    return b;
  }));
  filters.hidden = false;
  const shown = users.filter(filter.test);
  list.replaceChildren(...shown.map(userItem));
  list.hidden = shown.length === 0;
  $('#users-empty').hidden = shown.length > 0;
}

function userItem(u: AdminUser): HTMLLIElement {
  return h('li', null, h(
    'a',
    { class: `list-item${u.disabled ? ' list-item--settled' : ''}`, href: `/usuario?id=${u.id}` },
    userAvatar(u),
    h(
      'span',
      { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, u.id === myId ? `${u.username} (ti)` : u.username),
      h('span', { class: 'chips admin-user__chips' }, ...userChips(u)),
      balanceLine(u),
      h('span', { class: 'list-item__supporting' }, lastSeen(u)),
    ),
    svg(iconSvg('chevronRight')),
  ));
}

$('#message-all').addEventListener('click', () => openMessage('all', 'todos'));

// ---- Crear usuario ----

const createDialog = $<HTMLDialogElement>('#create-dialog');
const createForm = $<HTMLFormElement>('#create-form');
const createInput = $<HTMLInputElement>('#create-username');
const createEmail = $<HTMLInputElement>('#create-email');
const createAdmin = $<HTMLInputElement>('#create-admin');
const createSubmit = $<HTMLButtonElement>('#create-submit');

$('#create-open').addEventListener('click', () => {
  createForm.reset();
  setFieldError(createInput, null);
  setFieldError(createEmail, null);
  createSubmit.disabled = true;
  createForm.hidden = false;
  $('#create-done').hidden = true;
  createDialog.showModal();
  createInput.focus();
});
$('#create-cancel').addEventListener('click', () => createDialog.close());
$('#create-close').addEventListener('click', () => createDialog.close());

const createValid = () => validateUsername(createInput.value) === null && validateEmail(createEmail.value) === null;
for (const [input, validate] of [[createInput, validateUsername], [createEmail, validateEmail]] as const) {
  input.addEventListener('input', () => {
    createSubmit.disabled = !createValid();
    // El email a medio escribir no es un error: se avisa al salir del campo.
    setFieldError(input, input === createInput && input.value ? validate(input.value)?.message ?? null : null);
  });
}
createEmail.addEventListener('blur', () => setFieldError(createEmail, createEmail.value.trim() ? validateEmail(createEmail.value)?.message ?? null : null));

createForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!createValid()) return;
  createSubmit.disabled = true;
  const body: AdminCreateUserRequest = { username: normalizeUsername(createInput.value), email: normalizeEmail(createEmail.value), isAdmin: createAdmin.checked };
  try {
    const res = await adminApi<AdminCreateUserResponse>('POST', '/users', body);
    createForm.hidden = true;
    const { username, email } = res.user;
    $('#create-done-text').textContent = res.invited
      ? `Enviámoslle unha invitación a ${email}.` : `Non se puido enviar a invitación. Dille a ${username} que entre con ${email}.`;
    $('#create-done').hidden = false;
    $('#create-close').focus();
    void loadUsers();
  } catch (err) {
    createSubmit.disabled = false;
    if (err instanceof HttpError && err.field === 'email') setFieldError(createEmail, err.message);
    else if (err instanceof HttpError && err.status === 409) setFieldError(createInput, 'Ese nome xa existe.');
    else if (err instanceof HttpError && err.field === 'username') setFieldError(createInput, err.message);
    else handleError(err);
  }
});
