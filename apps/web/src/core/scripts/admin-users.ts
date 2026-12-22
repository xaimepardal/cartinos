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
import { iconButton, lastSeen, userChips } from '../lib/admin-user.ts';
import { adminApi, ask } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import type { ModuleAdmin } from '../lib/module.ts';
import { $, debounce, h, handleError, HttpError, setFieldError, svg, toast, userAvatar } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

type Filter = { label: string; test: (u: AdminUser) => boolean };
const ALL: Filter = { label: tr('Todos'), test: () => true };
const FILTERS: Filter[] = [
  { label: tr('Administradores'), test: (u) => u.isAdmin },
  { label: tr('Desactivados'), test: (u) => u.disabled },
];

let myId = 0;
let query = '';
let seq = 0;
let users: AdminUser[] = [];
let filter = ALL;
let modules: readonly ModuleAdmin[] = [];

const list = $('#user-list');
const searchInput = $<HTMLInputElement>('#user-search');

export function initUsers(meId: number, admin: readonly ModuleAdmin[]): void {
  myId = meId;
  modules = admin;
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
  const all = [ALL, ...modules.flatMap((m) => m.userFilters ?? []), ...FILTERS];
  filters.replaceChildren(...all.map((f) => ({ f, n: users.filter(f.test).length })).filter(({ f, n }) => n > 0 || f === filter).map(({ f, n }) => {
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
  return h('li', { class: 'admin-user' }, h(
    'a',
    { class: `list-item${u.disabled ? ' list-item--settled' : ''}`, href: `/usuario?id=${u.id}` },
    userAvatar(u),
    h(
      'span',
      { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, u.id === myId ? tr('{user} (ti)', { user: u.username }) : u.username),
      h('span', { class: 'chips admin-user__chips' }, ...userChips(u)),
      ...modules.map((m) => m.userLine?.(u)),
      h('span', { class: 'list-item__supporting' }, lastSeen(u)),
    ),
    svg(iconSvg('chevronRight')),
  ), u.email && !u.disabled ? welcomeButton(u.username, u.email, u.id) : null);
}

function welcomeButton(user: string, email: string, id: number): HTMLButtonElement {
  const b = iconButton('mail', tr('Enviar correo de benvida a {user}', { user }), async () => {
    if (!await ask(tr('Enviar correo de benvida?'), tr('{user} recibirá en {email} un correo para entrar en Colegas.', { user, email }), tr('Enviar'), false)) return;
    b.disabled = true;
    try {
      await adminApi('POST', `/users/${id}/welcome`);
      toast(tr('Correo enviado a {email}', { email }));
    } catch (err) {
      handleError(err);
    } finally {
      b.disabled = false;
    }
  });
  b.title = tr('Enviar correo de benvida');
  return b;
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
      ? tr('Enviámoslle unha invitación a {email}.', { email: email! }) : tr('Non se puido enviar a invitación. Dille a {user} que entre con {email}.', { user: username, email: email! });
    $('#create-done').hidden = false;
    $('#create-close').focus();
    void loadUsers();
  } catch (err) {
    createSubmit.disabled = false;
    if (err instanceof HttpError && err.field === 'email') setFieldError(createEmail, err.message);
    else if (err instanceof HttpError && err.status === 409) setFieldError(createInput, tr('Ese nome xa existe.'));
    else if (err instanceof HttpError && err.field === 'username') setFieldError(createInput, err.message);
    else handleError(err);
  }
});
