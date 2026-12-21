import {
  formatCents,
  normalizeEmail,
  validateEmail,
  normalizeUsername,
  validateUsername,
  validateAdminMessage,
  validateVpnConfig,
  validateVpnExtras,
  MAX_MESSAGE_BODY,
  MAX_MESSAGE_TITLE,
  MAX_VPN_LINKS,
  MAX_VPN_NOTES,
  type AdminMessageRequest,
  type AdminMessageResponse,
  type AdminVpnExtrasRequest,
  type AdminVpnRequest,
  type MyVpnResponse,
  type VpnInfo,
  type VpnLink,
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
  if (u.hasVpn) chips.push(h('span', { class: 'chip chip--plain chip--small chip--info', title: 'Ten VPN WireGuard' }, 'VPN'));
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
  void loadVpn(u.id);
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
    : 'Controla usuarios, produtos, copias e axustes.';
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
  vpnSeq++;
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

// ---- VPN (regla 29): el admin sube, sustituye o elimina el .conf (nunca lo descarga) y edita notas y enlaces ----

const vpnUpload = $<HTMLButtonElement>('#ud-vpn-upload');
const vpnDelete = $<HTMLButtonElement>('#ud-vpn-delete');
const vpnFile = $<HTMLInputElement>('#ud-vpn-file');
const vpnError = $('#ud-vpn-error');
const extrasForm = $<HTMLFormElement>('#ud-vpn-extras');
const notesInput = $<HTMLTextAreaElement>('#ud-vpn-notes');
const linksBox = $('#ud-vpn-links');
const linkAdd = $<HTMLButtonElement>('#ud-vpn-link-add');
const extrasSave = $<HTMLButtonElement>('#ud-vpn-extras-save');
const extrasError = $('#ud-vpn-extras-error');
let vpnSeq = 0;
let savedExtras = '';

const chars = (s: string) => Array.from(s).length;

function renderConf(vpn: VpnInfo | null): void {
  $('#ud-vpn-name').textContent = vpn ? vpn.fileName : 'Sen VPN';
  $('#ud-vpn-date').textContent = vpn ? `Actualizada o ${formatDateTime(parseServerDate(vpn.updatedAt))} · ${formatBytes(vpn.sizeBytes)}` : '';
  vpnUpload.querySelector('span')!.textContent = vpn ? 'Substituír' : 'Subir .conf';
  vpnUpload.disabled = false;
  vpnDelete.hidden = vpn === null;
}

function renderVpn(res: MyVpnResponse): void {
  renderConf(res.vpn);
  notesInput.value = res.notes;
  linksBox.replaceChildren(...res.links.map(linkRow));
  extrasForm.hidden = false;
  savedExtras = JSON.stringify(readExtras());
  extrasError.textContent = '';
  updateExtras();
}

let linkSeqId = 0;
function linkRow(l: VpnLink = { label: '', url: '' }): HTMLDivElement {
  const n = ++linkSeqId;
  const field = (id: string, label: string, value: string, attrs: Record<string, string>) => {
    const input = h('input', { id, class: 'text-field__input', placeholder: ' ', autocomplete: 'off', spellcheck: 'false', ...attrs });
    input.value = value;
    input.addEventListener('input', updateExtras);
    return h('div', { class: 'text-field text-field--dense' }, input, h('label', { class: 'text-field__label', for: id }, label));
  };
  const remove = h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Quitar a ligazón' }, svg(iconSvg('close')));
  const row = h(
    'div',
    { class: 'vpn-link-row' },
    h(
      'div',
      { class: 'vpn-link-row__fields' },
      field(`vpn-link-label-${n}`, 'Texto', l.label, { 'data-link': 'label' }),
      field(`vpn-link-url-${n}`, 'Enderezo (https://…)', l.url, { 'data-link': 'url', type: 'url', inputmode: 'url', autocapitalize: 'none' }),
    ),
    remove,
  );
  remove.addEventListener('click', () => {
    row.remove();
    updateExtras();
    linkAdd.focus();
  });
  return row;
}

function readExtras(): { notes: string; links: VpnLink[] } {
  const links = [...linksBox.querySelectorAll('.vpn-link-row')].map((row) => ({
    label: row.querySelector<HTMLInputElement>('[data-link=label]')!.value,
    url: row.querySelector<HTMLInputElement>('[data-link=url]')!.value,
  }));
  return { notes: notesInput.value, links };
}

function updateExtras(): void {
  const n = chars(notesInput.value);
  $('#ud-vpn-notes-count').textContent = `${n} / ${MAX_VPN_NOTES}`;
  linkAdd.disabled = linksBox.childElementCount >= MAX_VPN_LINKS;
  const checked = validateVpnExtras(readExtras());
  const unchanged = JSON.stringify(readExtras()) === savedExtras;
  extrasSave.disabled = unchanged || !checked.ok;
  extrasError.textContent = !checked.ok && !unchanged ? checked.error.message : '';
}

notesInput.addEventListener('input', updateExtras);
linkAdd.addEventListener('click', () => {
  const row = linkRow();
  linksBox.append(row);
  updateExtras();
  row.querySelector('input')!.focus();
});

extrasForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const u = current;
  if (!u || extrasSave.disabled) return;
  const body: AdminVpnExtrasRequest = readExtras();
  const checked = validateVpnExtras(body);
  if (!checked.ok) {
    extrasError.textContent = checked.error.message;
    return;
  }
  extrasSave.disabled = true;
  const mine = ++vpnSeq;
  try {
    const res = await adminApi<MyVpnResponse>('PATCH', `/users/${u.id}/vpn`, checked.value);
    if (mine !== vpnSeq) return;
    renderVpn(res);
    toast(`Notas e ligazóns gardadas para ${u.username}`);
  } catch (err) {
    if (mine !== vpnSeq) return;
    extrasSave.disabled = false;
    if (err instanceof HttpError && err.status === 400) extrasError.textContent = err.message;
    else handleError(err);
  }
});

/** Tras subir o eliminar: chip "VPN" en la ficha y en la lista (al cerrar). */
function setHasVpn(has: boolean): void {
  if (!current || current.hasVpn === has) return;
  changed = true;
  renderDetail({ ...current, hasVpn: has });
}

async function loadVpn(id: number): Promise<void> {
  const mine = ++vpnSeq;
  vpnError.textContent = '';
  vpnUpload.disabled = true;
  vpnDelete.hidden = true;
  extrasForm.hidden = true;
  $('#ud-vpn-name').textContent = 'Cargando…';
  $('#ud-vpn-date').textContent = '';
  try {
    const res = await adminApi<MyVpnResponse>('GET', `/users/${id}/vpn`);
    if (mine === vpnSeq) renderVpn(res);
  } catch (err) {
    if (mine !== vpnSeq) return;
    $('#ud-vpn-name').textContent = 'Non se puido cargar a VPN';
    handleError(err);
  }
}

vpnUpload.addEventListener('click', () => {
  vpnError.textContent = '';
  vpnFile.click();
});

vpnFile.addEventListener('change', async () => {
  const file = vpnFile.files?.[0];
  vpnFile.value = '';
  const u = current;
  if (!file || !u) return;
  vpnError.textContent = '';
  // Sin leer ficheros enormes: el límite real (8 KB de texto) lo comprueba validateVpnConfig.
  if (file.size > 64 * 1024) {
    vpnError.textContent = 'O ficheiro supera os 8 KB: non parece un .conf de WireGuard.';
    return;
  }
  const body: AdminVpnRequest = { fileName: file.name, config: await file.text() };
  const checked = validateVpnConfig(body);
  if (!checked.ok) {
    vpnError.textContent = checked.error.message;
    return;
  }
  vpnUpload.disabled = true;
  const mine = ++vpnSeq;
  try {
    const res = await adminApi<MyVpnResponse>('PUT', `/users/${u.id}/vpn`, body);
    if (mine !== vpnSeq) return;
    renderConf(res.vpn);
    setHasVpn(true);
    toast(`VPN gardada para ${u.username}`);
  } catch (err) {
    if (mine !== vpnSeq) return;
    vpnUpload.disabled = false;
    if (err instanceof HttpError && err.status === 400) vpnError.textContent = err.message;
    else handleError(err);
  }
});

vpnDelete.addEventListener('click', async () => {
  const u = current;
  if (!u) return;
  const ok = await ask(
    'Eliminar a VPN?',
    `${u.username} deixará de ter a súa configuración WireGuard en Colegas (as notas e ligazóns quedan). Avisarémoslle.`,
    'Eliminar',
  );
  if (!ok) return;
  vpnError.textContent = '';
  const mine = ++vpnSeq;
  try {
    await adminApi<void>('DELETE', `/users/${u.id}/vpn`);
    if (mine !== vpnSeq) return;
    renderConf(null);
    setHasVpn(false);
    toast('VPN eliminada');
  } catch (err) {
    if (mine !== vpnSeq) return;
    // 404: xa non tiña (outro admin eliminouna).
    if (err instanceof HttpError && err.status === 404) {
      renderConf(null);
      setHasVpn(false);
    } else {
      handleError(err);
    }
  }
});

// ---- Avisos del admin (regla 30) ----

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
