import {
  formatCents,
  normalizeEmail,
  validateEmail,
  normalizeUsername,
  validateUsername,
  validateAdminMessage,
  MAX_MESSAGE_BODY,
  MAX_MESSAGE_TITLE,
  type AdminMessageRequest,
  type AdminMessageResponse,
  type AdminCreateUserRequest,
  type AdminCreateUserResponse,
  type AdminUpdateUserRequest,
  type AdminUser,
  type AdminUserListResponse,
} from '@colegas/shared';
import { adminApi, adminUserErrorText, ask, formatBytes, formatDateTime } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import { $, debounce, h, handleError, HttpError, parseServerDate, relativeTime, setFieldError, svg, toast, userAvatar } from '../lib/ui.ts';

let myId = 0;
let query = '';
let seq = 0;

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
    const { users } = await adminApi<AdminUserListResponse>('GET', `/users${query ? `?q=${encodeURIComponent(query)}` : ''}`);
    if (mine !== seq) return; // respuesta obsoleta
    $('#users-loading').hidden = true;
    list.replaceChildren(...users.map(userItem));
    list.hidden = users.length === 0;
    $('#users-empty').hidden = users.length > 0;
  } catch (err) {
    $('#users-loading').hidden = true;
    handleError(err);
  }
}

function chipsFor(u: AdminUser): HTMLElement[] {
  const chips: HTMLElement[] = [];
  if (u.isAdmin) chips.push(h('span', { class: 'chip chip--plain chip--small chip--success' }, 'Admin'));
  if (u.email === null) chips.push(h('span', { class: 'chip chip--plain chip--small', title: 'Sen email non pode volver entrar' }, 'Sen email'));
  if (u.disabled) chips.push(h('span', { class: 'chip chip--plain chip--small chip--error' }, 'Desactivado'));
  chips.push(
    u.pushDevices > 0
      ? h('span', { class: 'chip chip--plain chip--small chip--info', title: 'Dispositivos con avisos push activados' }, `Push · ${u.pushDevices}`)
      : h('span', { class: 'chip chip--plain chip--small', title: 'Non ten avisos push activados en ningún dispositivo: só os verá no historial' }, 'Sen push'),
  );
  return chips;
}

const lastSeen = (u: AdminUser) => (u.lastSeenAt ? `Activo ${relativeTime(parseServerDate(u.lastSeenAt))}` : 'Sen actividade');

function balanceLine(u: AdminUser): HTMLSpanElement {
  return h(
    'span',
    { class: 'list-item__supporting' },
    'Debe ',
    h('span', { class: u.totals.owesCents > 0 ? 'amount-owe' : '' }, formatCents(u.totals.owesCents)),
    ' · Débenlle ',
    h('span', { class: u.totals.owedCents > 0 ? 'amount-owed' : '' }, formatCents(u.totals.owedCents)),
  );
}

function userItem(u: AdminUser): HTMLLIElement {
  const btn = h(
    'button',
    { class: `list-item${u.disabled ? ' list-item--settled' : ''}`, type: 'button' },
    userAvatar(u),
    h(
      'span',
      { class: 'list-item__content' },
      h(
        'span',
        { class: 'list-item__title-row' },
        h('span', { class: 'list-item__headline' }, u.id === myId ? `${u.username} (ti)` : u.username),
        ...chipsFor(u),
      ),
      balanceLine(u),
      h('span', { class: 'list-item__supporting' }, lastSeen(u)),
    ),
    svg(iconSvg('chevronRight')),
  );
  btn.addEventListener('click', () => openDetail(u));
  return h('li', null, btn);
}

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

// ---- Detalle de usuario ----

const dialog = $<HTMLDialogElement>('#user-dialog');
const errorBox = $('#ud-error');
const renameInput = $<HTMLInputElement>('#ud-username');
const renameSave = $<HTMLButtonElement>('#ud-rename-save');
const emailInput = $<HTMLInputElement>('#ud-email');
const emailSave = $<HTMLButtonElement>('#ud-email-save');
const adminSwitch = $<HTMLInputElement>('#ud-admin');
const disableBtn = $<HTMLButtonElement>('#ud-disable');
let current: AdminUser | null = null;
let changed = false;

function openDetail(u: AdminUser): void {
  changed = false;
  renameInput.value = u.username;
  setFieldError(renameInput, null);
  showError(null);
  renderDetail(u);
  dialog.showModal();
  $<HTMLButtonElement>('#ud-close').focus();
}

function renderDetail(u: AdminUser): void {
  if (current?.id !== u.id || current.email !== u.email || !dialog.open) {
    emailInput.value = u.email ?? '';
    setFieldError(emailInput, null);
    emailSave.disabled = true;
  }
  current = u;
  const isMe = u.id === myId;
  $('#ud-avatar').replaceChildren(userAvatar(u, 'avatar--md'));
  $('#ud-name').textContent = isMe ? `${u.username} (ti)` : u.username;
  $('#ud-chips').replaceChildren(...chipsFor(u));
  const n = u.ownedProducts;
  const m = u.participations;
  $('#ud-meta').replaceChildren(
    `${lastSeen(u)} · ${n} ${n === 1 ? 'produto propio' : 'produtos propios'} · participa en ${m}`,
    h('br'),
    balanceLine(u),
  );
  renameSave.disabled = true;
  adminSwitch.checked = u.isAdmin;
  // Un admin no puede quitarse el rol ni desactivarse (regla 18); el servidor también lo impide.
  adminSwitch.disabled = isMe;
  $('#ud-admin-hint').textContent = isMe
    ? 'Non podes quitarte o rol a ti mesmo.'
    : 'Controla usuarios, copias e axustes, e pode abrir calquera subscrición.';
  $('#ud-remove-photo').hidden = u.avatarVersion === null;
  disableBtn.hidden = isMe;
  disableBtn.replaceChildren(svg(iconSvg(u.disabled ? 'personAdd' : 'personRemove')), u.disabled ? 'Reactivar' : 'Desactivar');
  disableBtn.classList.toggle('btn--danger', !u.disabled);
}

function showError(message: string | null): void {
  errorBox.textContent = message ?? '';
  errorBox.hidden = message === null;
  if (message) errorBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/** PATCH con el error legible dentro del diálogo. Devuelve el usuario actualizado o null. */
async function patch(body: AdminUpdateUserRequest): Promise<AdminUser | null> {
  if (!current) return null;
  showError(null);
  try {
    const { user } = await adminApi<{ user: AdminUser }>('PATCH', `/users/${current.id}`, body);
    changed = true;
    renderDetail(user);
    return user;
  } catch (err) {
    const text = adminUserErrorText(err);
    if (text) showError(text);
    else throw err;
    return null;
  }
}

dialog.addEventListener('close', () => {
  if (changed) void loadUsers();
});
$('#ud-close').addEventListener('click', () => dialog.close());

renameInput.addEventListener('input', () => {
  const err = validateUsername(renameInput.value);
  setFieldError(renameInput, renameInput.value && err ? err.message : null);
  renameSave.disabled = err !== null || normalizeUsername(renameInput.value) === current?.username;
});

$('#ud-rename').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (renameSave.disabled) return;
  renameSave.disabled = true;
  try {
    const user = await patch({ username: normalizeUsername(renameInput.value) });
    if (user) {
      renameInput.value = user.username;
      toast('Nome actualizado');
    }
  } catch (err) {
    renameSave.disabled = false;
    if (err instanceof HttpError && err.code === 'username_taken') setFieldError(renameInput, 'Ese nome xa existe.');
    else if (err instanceof HttpError && err.field === 'username') setFieldError(renameInput, err.message);
    else handleError(err);
  }
});

emailInput.addEventListener('input', () => {
  setFieldError(emailInput, null);
  emailSave.disabled = validateEmail(emailInput.value) !== null || normalizeEmail(emailInput.value) === current?.email;
});

$('#ud-email-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (emailSave.disabled) return;
  emailSave.disabled = true;
  try {
    if (await patch({ email: normalizeEmail(emailInput.value) })) toast('Email actualizado');
  } catch (err) {
    emailSave.disabled = false;
    if (err instanceof HttpError && err.field === 'email') setFieldError(emailInput, err.message);
    else handleError(err);
  }
});

adminSwitch.addEventListener('change', async () => {
  const want = adminSwitch.checked;
  adminSwitch.disabled = true;
  try {
    const user = await patch({ isAdmin: want });
    if (user) toast(want ? `${user.username} agora é administrador` : `${user.username} xa non é administrador`);
    else adminSwitch.checked = !want;
  } catch (err) {
    adminSwitch.checked = !want;
    handleError(err);
  } finally {
    adminSwitch.disabled = current?.id === myId;
  }
});

$('#ud-remove-photo').addEventListener('click', async () => {
  if (!current) return;
  try {
    const { user } = await adminApi<{ user: AdminUser }>('DELETE', `/users/${current.id}/avatar`);
    changed = true;
    renderDetail(user);
    toast('Foto eliminada');
  } catch (err) {
    handleError(err);
  }
});

disableBtn.addEventListener('click', async () => {
  const u = current;
  if (!u) return;
  const ok = u.disabled
    ? await ask('Reactivar o usuario?', `${u.username} poderá volver entrar e aparecerá de novo no buscador.`, 'Reactivar', false)
    : await ask(
        'Desactivar o usuario?',
        `${u.username} non poderá entrar, pecharanse as súas sesións e deixará de aparecer no buscador. O seu historial de cargos consérvase.`,
        'Desactivar',
      );
  if (!ok) return;
  try {
    const user = await patch({ disabled: !u.disabled });
    if (user) toast(user.disabled ? `${user.username} desactivado` : `${user.username} reactivado`);
  } catch (err) {
    handleError(err);
  }
});

// ---- Avisos del admin (regla 30) ----

const chars = (s: string) => Array.from(s).length;
const messageDialog = $<HTMLDialogElement>('#message-dialog');
const messageForm = $<HTMLFormElement>('#message-form');
const subject = $<HTMLInputElement>('#message-subject');
const messageBody = $<HTMLTextAreaElement>('#message-body');
const messageSend = $<HTMLButtonElement>('#message-send');
const messageError = $('#message-error');
let recipients: { ids: number[] | 'all'; name: string } | null = null;

function updateMessage(): void {
  $('#message-subject-count').textContent = `${chars(subject.value)} / ${MAX_MESSAGE_TITLE}`;
  $('#message-body-count').textContent = `${chars(messageBody.value)} / ${MAX_MESSAGE_BODY}`;
  const checked = validateAdminMessage({ userIds: recipients?.ids ?? [], title: subject.value, body: messageBody.value });
  messageSend.disabled = !checked.ok;
  const touched = subject.value !== '' || messageBody.value !== '';
  // Solo se avisa de pasarse del límite; los campos vacíos ya dejan "Enviar" desactivado.
  const tooLong = chars(subject.value.trim()) > MAX_MESSAGE_TITLE || chars(messageBody.value.trim()) > MAX_MESSAGE_BODY;
  messageError.textContent = !checked.ok && touched && tooLong ? checked.error.message : '';
}

function openMessage(ids: number[] | 'all', name: string): void {
  recipients = { ids, name };
  messageForm.reset();
  $('#message-to').textContent = ids === 'all'
    ? 'Para todos os usuarios activos (menos ti). Chégalles como aviso no historial e no móbil.'
    : `Para ${name}. Chégalle como aviso no historial e no móbil.`;
  updateMessage();
  messageDialog.showModal();
  subject.focus();
}

subject.addEventListener('input', updateMessage);
messageBody.addEventListener('input', updateMessage);
$('#message-cancel').addEventListener('click', () => messageDialog.close());
$('#message-all').addEventListener('click', () => openMessage('all', 'todos'));
$('#ud-message').addEventListener('click', () => {
  if (current) openMessage([current.id], current.username);
});

messageForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const to = recipients;
  if (!to || messageSend.disabled) return;
  const body: AdminMessageRequest = { userIds: to.ids, title: subject.value, body: messageBody.value };
  const checked = validateAdminMessage(body);
  if (!checked.ok) {
    messageError.textContent = checked.error.message;
    return;
  }
  if (to.ids === 'all' && !(await ask('Enviar o aviso a todos?', `«${checked.value.title}» chegaralles a todos os usuarios activos.`, 'Enviar', false))) return;
  messageSend.disabled = true;
  try {
    const { sent } = await adminApi<AdminMessageResponse>('POST', '/messages', checked.value);
    messageDialog.close();
    toast(sent === 0 ? 'Ninguén o recibiu (usuario desactivado?)' : sent === 1 ? `Aviso enviado a ${to.ids === 'all' ? '1 usuario' : to.name}` : `Aviso enviado a ${sent} usuarios`);
  } catch (err) {
    messageSend.disabled = false;
    if (err instanceof HttpError && err.status === 400) messageError.textContent = err.message;
    else handleError(err);
  }
});
