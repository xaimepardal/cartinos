import {
  normalizeUsername,
  validateUsername,
  type DeleteAccountRequest,
  type MyAccountResponse,
  type UpdateMeResponse,
  type UserPublic,
} from '@colegas/shared';
import { initTabs } from '../lib/tabs.ts';
import { hasEmail, initAccess } from './perfil-acceso.ts';
import { disablePush, initPush } from './push.ts';
import { hideQr, loadVpn } from './perfil-vpn.ts';
import { $, api, confirmDialog, handleError, HttpError, loadMe, processImage, setAppBarUser, setFieldError, toast, userAvatar } from '../lib/ui.ts';

const usernameInput = $<HTMLInputElement>('#username');
const usernameSave = $<HTMLButtonElement>('#username-save');
const hiddenToggle = $<HTMLInputElement>('#hidden-toggle');
const avatarInput = $<HTMLInputElement>('#avatar-input');
let user: UserPublic;

const tabs = initTabs({
  root: $('#profile'),
  tabs: ['perfil', 'vpn'] as const,
  fallback: 'perfil',
  active: () => !$('#profile').hidden,
  onSelect: (tab) => {
    // Al salir de la pestaña VPN el QR (con la clave privada) se borra del DOM.
    if (tab === 'vpn') void loadVpn();
    else hideQr();
  },
});

async function init(): Promise<void> {
  try {
    const [me, account] = await Promise.all([loadMe(), api<MyAccountResponse>('GET', '/me/account')]);
    setUser(me.user);
    usernameInput.value = me.user.username;
    initAccess(me.user, account.email);
    $('#admin-entry').hidden = !me.isAdmin;
    hiddenToggle.checked = me.hidden;
  } catch (err) {
    return handleError(err);
  }
  $('#loading').hidden = true;
  $('#profile').hidden = false;
  tabs.select(tabs.fromHash());
  void initPush();
}

function setUser(u: UserPublic): void {
  user = u;
  setAppBarUser(u);
  $('#avatar-preview').replaceChildren(userAvatar(u, 'avatar--lg'));
  $('#avatar-remove').hidden = u.avatarVersion === null;
}

// ---- Foto ----

$('#avatar-pick').addEventListener('click', () => avatarInput.click());
avatarInput.addEventListener('change', async () => {
  const file = avatarInput.files?.[0];
  avatarInput.value = '';
  if (!file) return;
  try {
    const blob = await processImage(file);
    setUser((await api<UpdateMeResponse>('PUT', '/me/avatar', blob)).user);
    toast('Foto actualizada');
  } catch (err) {
    handleError(err);
  }
});
$('#avatar-remove').addEventListener('click', async () => {
  try {
    setUser((await api<UpdateMeResponse>('DELETE', '/me/avatar')).user);
    toast('Foto eliminada');
  } catch (err) {
    handleError(err);
  }
});

// ---- Username ----

usernameInput.addEventListener('input', () => {
  const err = validateUsername(usernameInput.value);
  setFieldError(usernameInput, usernameInput.value && err ? err.message : null);
  usernameSave.disabled = err !== null || normalizeUsername(usernameInput.value) === user.username;
});

$('#username-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (usernameSave.disabled) return;
  usernameSave.disabled = true;
  try {
    const res = await api<UpdateMeResponse>('PATCH', '/me', { username: normalizeUsername(usernameInput.value) });
    setUser(res.user);
    usernameInput.value = res.user.username;
    toast('Nome actualizado');
  } catch (err) {
    usernameSave.disabled = false;
    if (err instanceof HttpError && err.status === 409) setFieldError(usernameInput, 'Ese nome xa existe.');
    else if (err instanceof HttpError && err.field === 'username') setFieldError(usernameInput, err.message);
    else handleError(err);
  }
});

// ---- Privacidade (regla 35) ----

hiddenToggle.addEventListener('change', async () => {
  hiddenToggle.disabled = true;
  try {
    await api<UpdateMeResponse>('PATCH', '/me', { hidden: hiddenToggle.checked });
    toast(hiddenToggle.checked ? 'Xa non te poden buscar nin invitar' : 'Xa te poden buscar e invitar');
  } catch (err) {
    hiddenToggle.checked = !hiddenToggle.checked;
    handleError(err);
  } finally {
    hiddenToggle.disabled = false;
  }
});

// ---- Sesión y cuenta ----

const leave = async () => {
  // Sin sesión este dispositivo no debe seguir recibiendo avisos del usuario.
  await disablePush().catch((err: unknown) => console.warn('No se pudo dar de baja la suscripción push', err));
};

$('#logout').addEventListener('click', async () => {
  if (!hasEmail() && !(await confirmDialog($<HTMLDialogElement>('#logout-dialog')))) return;
  await leave();
  try {
    await api<void>('POST', '/auth/logout');
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 401)) return handleError(err);
  }
  location.href = '/';
});

$('#logout-others').addEventListener('click', async () => {
  try {
    await api<void>('POST', '/auth/logout-others');
    toast('Sesión pechada nos demais dispositivos');
  } catch (err) {
    handleError(err);
  }
});

const deleteDialog = $<HTMLDialogElement>('#delete-dialog');
const deleteInput = $<HTMLInputElement>('#delete-username');
const deleteConfirm = $<HTMLButtonElement>('#delete-confirm');
$('#delete-account').addEventListener('click', () => {
  deleteInput.value = '';
  setFieldError(deleteInput, null);
  deleteConfirm.disabled = true;
  deleteDialog.showModal();
});
$('#delete-cancel').addEventListener('click', () => deleteDialog.close());
deleteInput.addEventListener('input', () => {
  setFieldError(deleteInput, null);
  deleteConfirm.disabled = normalizeUsername(deleteInput.value) !== user.username;
});
$('#delete-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (deleteConfirm.disabled) return;
  deleteConfirm.disabled = true;
  try {
    await api<void>('POST', '/me/delete', { username: deleteInput.value } satisfies DeleteAccountRequest);
  } catch (err) {
    if (err instanceof HttpError && err.status !== 401) return setFieldError(deleteInput, err.message);
    deleteConfirm.disabled = false;
    return handleError(err);
  }
  await leave();
  location.href = '/';
});

void init();
