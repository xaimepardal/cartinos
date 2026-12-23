import {
  isLang,
  normalizeUsername,
  validateUsername,
  type DeleteAccountRequest,
  type MyAccountResponse,
  type UpdateMeRequest,
  type UpdateMeResponse,
  type UserPublic,
} from '@colegas/shared';
import { initAccess } from './perfil-acceso.ts';
import { disablePush, initPush } from './push.ts';
import { loadBlocks } from './perfil-bloqueos.ts';
import { renderStorage } from '../lib/meter.ts';
import { applyLocale } from '../lib/lang.ts';
import { $, api, handleError, HttpError, loadMe, processImage, setAppBarUser, setFieldError, toast, userAvatar } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

const usernameInput = $<HTMLInputElement>('#username');
const usernameSave = $<HTMLButtonElement>('#username-save');
const hiddenToggle = $<HTMLInputElement>('#hidden-toggle');
const usageToggle = $<HTMLInputElement>('#usage-toggle');
const localeSelect = $<HTMLSelectElement>('#locale');
const avatarInput = $<HTMLInputElement>('#avatar-input');
let user: UserPublic;

async function init(): Promise<void> {
  try {
    const [me, account] = await Promise.all([loadMe(), api<MyAccountResponse>('GET', '/me/account')]);
    setUser(me.user);
    usernameInput.value = me.user.username;
    renderStorage(account.storage);
    initAccess(me.user, account.email);
    $('#admin-entry').hidden = !me.isAdmin;
    hiddenToggle.checked = me.hidden;
    usageToggle.checked = me.usage;
    localeSelect.value = me.locale ?? '';
  } catch (err) {
    return handleError(err);
  }
  $('#loading').hidden = true;
  $('#profile').hidden = false;
  void initPush();
  void loadBlocks().catch(handleError);
}

const refreshStorage = async () => renderStorage((await api<MyAccountResponse>('GET', '/me/account')).storage);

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
    toast(tr('Foto actualizada'));
    await refreshStorage();
  } catch (err) {
    handleError(err);
  }
});
$('#avatar-remove').addEventListener('click', async () => {
  try {
    setUser((await api<UpdateMeResponse>('DELETE', '/me/avatar')).user);
    toast(tr('Foto eliminada'));
    await refreshStorage();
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
    toast(tr('Nome actualizado'));
  } catch (err) {
    usernameSave.disabled = false;
    if (err instanceof HttpError && err.status === 409) setFieldError(usernameInput, tr('Ese nome xa existe.'));
    else if (err instanceof HttpError && err.field === 'username') setFieldError(usernameInput, err.message);
    else handleError(err);
  }
});

// ---- Idioma (regla 38) ----

localeSelect.addEventListener('change', async () => {
  const locale = isLang(localeSelect.value) ? localeSelect.value : null;
  try {
    await api<UpdateMeResponse>('PATCH', '/me', { locale });
    toast(tr('Idioma gardado'));
    applyLocale(locale);
  } catch (err) {
    handleError(err);
  }
});

// ---- Privacidade (reglas 35 y 41) ----

function bindToggle(input: HTMLInputElement, body: (on: boolean) => UpdateMeRequest, done: (on: boolean) => string): void {
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      await api<UpdateMeResponse>('PATCH', '/me', body(input.checked));
      toast(done(input.checked));
    } catch (err) {
      input.checked = !input.checked;
      handleError(err);
    } finally {
      input.disabled = false;
    }
  });
}
bindToggle(hiddenToggle, (hidden) => ({ hidden }), (on) => (on ? tr('Xa non te poden buscar nin invitar') : tr('Xa te poden buscar e invitar')));
bindToggle(usageToggle, (usage) => ({ usage }), (on) => (on ? tr('Rexistrarase o teu uso') : tr('Xa non se rexistra o teu uso, e borrouse o gardado')));

// ---- Sesión y cuenta ----

const leave = async () => {
  // Sin sesión este dispositivo no debe seguir recibiendo avisos del usuario.
  await disablePush().catch((err: unknown) => console.warn('No se pudo dar de baja la suscripción push', err));
};

$('#logout').addEventListener('click', async () => {
  await leave();
  try {
    await api<void>('POST', '/auth/logout');
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 401)) return handleError(err);
  }
  location.href = '/?entrar';
});

$('#logout-others').addEventListener('click', async () => {
  try {
    await api<void>('POST', '/auth/logout-others');
    toast(tr('Sesión pechada nos demais dispositivos'));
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
