// Ficha de un usuario para el admin (regla 20): lo común; cada módulo añade su panel.
import {
  normalizeEmail,
  normalizeUsername,
  validateEmail,
  validateUsername,
  type AdminInvitation,
  type AdminUpdateUserRequest,
  type AdminUser,
  type AdminUserDetail,
  type AppNotification,
  type NotificationListResponse,
} from '@colegas/shared';
import { openMessage } from '../lib/admin-message.ts';
import { chip, fill, iconButton, lastSeen, line, row, userChips, when } from '../lib/admin-user.ts';
import { adminApi, adminUserErrorText, ask } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import type { ModuleAdmin, WebModule } from '../lib/module.ts';
import { initTabs } from '../lib/tabs.ts';
import { $, api, h, handleError, HttpError, loadMe, setFieldError, svg, toast, userAvatar } from '../lib/ui.ts';

const id = Number(new URLSearchParams(location.search).get('id'));
let myId = 0;
let data: AdminUserDetail;
let modules: readonly WebModule[] = [];
let lines: NonNullable<ModuleAdmin['userLine']>[] = [];
let panels: ReturnType<NonNullable<ModuleAdmin['userPanel']>>[] = [];

const tabs = initTabs({
  root: $('#user'),
  tabs: [...document.querySelectorAll<HTMLElement>('#user [role=tab]')].map((b) => b.dataset['tab']!),
  fallback: 'conta',
  active: () => !$('#user').hidden,
  onSelect: (tab) => {
    if (tab === 'avisos') void loadNotifications();
    for (const p of panels) void p.tabs?.[tab]?.();
  },
});

async function load(): Promise<void> {
  data = await adminApi<AdminUserDetail>('GET', `/users/${id}`);
  render();
}

export async function initUser(mods: readonly WebModule[], admin: readonly ModuleAdmin[]): Promise<void> {
  modules = mods;
  lines = admin.flatMap((m) => m.userLine ?? []);
  panels = admin.flatMap((m) => m.userPanel?.({ id, act, reload: load }) ?? []);
  try {
    const me = await loadMe();
    if (!me.isAdmin) return location.replace('/');
    if (!Number.isSafeInteger(id) || id <= 0) return location.replace('/admin');
    myId = me.user.id;
    await load();
    $('#user').hidden = false;
    tabs.select(tabs.fromHash());
  } catch (err) {
    handleError(err);
  } finally {
    $('#loading').hidden = true;
  }
}

/** Hace un cambio, avisa y vuelve a cargar la ficha (también si falla: puede que otro ya lo cambiara). */
async function act(fn: () => Promise<unknown>, done: string): Promise<void> {
  try {
    await fn();
    toast(done);
  } catch (err) {
    handleError(err);
  }
  await load().catch(handleError);
}

// ---- Cabecera y cuenta ----

const usernameInput = $<HTMLInputElement>('#username');
const renameSave = $<HTMLButtonElement>('#rename-save');
const emailInput = $<HTMLInputElement>('#email');
const emailSave = $<HTMLButtonElement>('#email-save');
const adminSwitch = $<HTMLInputElement>('#is-admin');
const hiddenSwitch = $<HTMLInputElement>('#is-hidden');
const disableBtn = $<HTMLButtonElement>('#disable');
let shown: { username: string; email: string | null } | null = null;

function render(): void {
  renderUser(data.user);
  renderAccess();
  for (const p of panels) p.render(data);
  fill('#invitation-list', data.invitations.map(invitationItem), 'Ningunha.');
}

function renderUser(u: AdminUser): void {
  const isMe = u.id === myId;
  $('#u-avatar').replaceChildren(userAvatar(u, 'avatar--md'));
  $('#u-name').textContent = isMe ? `${u.username} (ti)` : u.username;
  $('#u-chips').replaceChildren(...userChips(u));
  $('#u-meta').replaceChildren(...lines.flatMap((l) => [l(u), h('br')]), `${lastSeen(u)} · conta creada `, when(u.createdAt));
  // No se pisa lo que se esté escribiendo en el otro campo.
  if (shown?.username !== u.username) {
    usernameInput.value = u.username;
    setFieldError(usernameInput, null);
    renameSave.disabled = true;
  }
  if (!shown || shown.email !== u.email) {
    emailInput.value = u.email ?? '';
    setFieldError(emailInput, null);
    emailSave.disabled = true;
  }
  shown = { username: u.username, email: u.email };
  adminSwitch.checked = u.isAdmin;
  // Un admin no puede quitarse el rol ni desactivarse (regla 18); el servidor también lo impide.
  adminSwitch.disabled = isMe;
  $('#admin-hint').textContent = isMe ? 'Non podes quitarte o rol a ti mesmo.' : 'Ve e corrixe todo o de calquera usuario, as copias e os axustes.';
  hiddenSwitch.checked = u.hidden;
  $('#remove-photo').hidden = u.avatarVersion === null;
  disableBtn.hidden = isMe;
  disableBtn.replaceChildren(svg(iconSvg(u.disabled ? 'personAdd' : 'personRemove')), u.disabled ? 'Reactivar' : 'Desactivar');
  disableBtn.classList.toggle('btn--danger', !u.disabled);
}

/** PATCH con los 409 legibles en la página. false si no se aplicó. */
async function patch(body: AdminUpdateUserRequest, done: string): Promise<boolean> {
  const box = $('#u-error');
  box.hidden = true;
  try {
    await adminApi('PATCH', `/users/${id}`, body);
  } catch (err) {
    const text = adminUserErrorText(err);
    if (!text) throw err;
    box.textContent = text;
    box.hidden = false;
    return false;
  }
  toast(done);
  await load();
  return true;
}

usernameInput.addEventListener('input', () => {
  const err = validateUsername(usernameInput.value);
  setFieldError(usernameInput, usernameInput.value && err ? err.message : null);
  renameSave.disabled = err !== null || normalizeUsername(usernameInput.value) === data.user.username;
});
$('#rename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (renameSave.disabled) return;
  renameSave.disabled = true;
  try {
    await patch({ username: normalizeUsername(usernameInput.value) }, 'Nome actualizado');
  } catch (err) {
    renameSave.disabled = false;
    if (err instanceof HttpError && err.code === 'username_taken') setFieldError(usernameInput, 'Ese nome xa existe.');
    else handleError(err);
  }
});

emailInput.addEventListener('input', () => {
  setFieldError(emailInput, null);
  emailSave.disabled = validateEmail(emailInput.value) !== null || normalizeEmail(emailInput.value) === data.user.email;
});
$('#email-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (emailSave.disabled) return;
  emailSave.disabled = true;
  try {
    await patch({ email: normalizeEmail(emailInput.value) }, 'Email actualizado');
  } catch (err) {
    emailSave.disabled = false;
    if (err instanceof HttpError && err.field === 'email') setFieldError(emailInput, err.message);
    else handleError(err);
  }
});

function bindSwitch(input: HTMLInputElement, body: (on: boolean) => AdminUpdateUserRequest, done: (on: boolean) => string): void {
  input.addEventListener('change', async () => {
    const want = input.checked;
    input.disabled = true;
    let ok = false;
    try {
      ok = await patch(body(want), done(want));
    } catch (err) {
      handleError(err);
    }
    if (!ok) input.checked = !want;
    input.disabled = input === adminSwitch && id === myId;
  });
}
bindSwitch(adminSwitch, (isAdmin) => ({ isAdmin }), (on) => (on ? 'Agora é administrador' : 'Xa non é administrador'));
bindSwitch(hiddenSwitch, (hidden) => ({ hidden }), (on) => (on ? 'Xa non recibirá invitacións' : 'Volve recibir invitacións'));

$('#send-message').addEventListener('click', () => openMessage([id], data.user.username));
$('#remove-photo').addEventListener('click', () => act(() => adminApi('DELETE', `/users/${id}/avatar`), 'Foto eliminada'));
disableBtn.addEventListener('click', async () => {
  const u = data.user;
  const ok = u.disabled
    ? await ask('Reactivar o usuario?', `${u.username} poderá volver entrar e aparecerá de novo no buscador.`, 'Reactivar', false)
    : await ask(
        'Desactivar o usuario?',
        `${u.username} non poderá entrar, pecharanse as súas sesións e deixará de aparecer no buscador. O seu historial de cargos consérvase.`,
        'Desactivar',
      );
  if (ok) await patch({ disabled: !u.disabled }, u.disabled ? 'Usuario reactivado' : 'Usuario desactivado').catch(handleError);
});

/** "Chrome en Android" a partir del user-agent. */
function deviceName(ua: string | null): string {
  if (!ua) return 'Dispositivo descoñecido';
  const find = (list: [RegExp, string][]) => list.find(([re]) => re.test(ua))?.[1];
  const browser = find([[/Edg/, 'Edge'], [/OPR|Opera/, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
  const os = find([[/Android/, 'Android'], [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']]);
  return browser || os ? [browser ?? 'Navegador', os].filter(Boolean).join(' en ') : ua.slice(0, 40);
}

const SERVICES: [RegExp, string][] = [
  [/googleapis\.com$/, 'Chrome ou Android'], [/mozilla\.com$/, 'Firefox'], [/apple\.com$/, 'iPhone, iPad ou Mac'], [/windows\.com$/, 'Windows'],
];

function renderAccess(): void {
  const remove = (kind: string, itemId: number, done: string) => act(() => adminApi('DELETE', `/users/${id}/${kind}/${itemId}`), done);
  fill('#session-list', data.sessions.map((s) => row(null, deviceName(s.userAgent), [
    line('Último uso ', when(s.lastSeenAt), ' · aberta ', when(s.createdAt)),
  ], s.current ? chip('Esta sesión', 'chip--success') : iconButton('logout', 'Pechar a sesión', () => remove('sessions', s.id, 'Sesión pechada')))), 'Ningunha.');
  $('#sessions-close-row').hidden = data.sessions.every((s) => s.current);
  fill('#passkey-list', data.passkeys.map((p) => row(null, p.name, [
    line('Creada ', when(p.createdAt), ' · ', ...(p.lastUsedAt ? ['usada ', when(p.lastUsedAt)] : ['sen usar'])),
  ], iconButton('delete', `Eliminar a passkey ${p.name}`, async () => {
    if (await ask('Eliminar a passkey?', `${data.user.username} non poderá entrar con «${p.name}». Seguirá podendo entrar co email.`, 'Eliminar')) {
      await remove('passkeys', p.id, 'Passkey eliminada');
    }
  }))), 'Ningunha.');
  fill('#push-list', data.pushDevices.map((p) => row(null, SERVICES.find(([re]) => re.test(p.service))?.[1] ?? p.service, [line('Activado ', when(p.createdAt))],
    iconButton('delete', 'Quitar os avisos deste dispositivo', () => remove('push', p.id, 'Avisos quitados dese dispositivo')))), 'Ningún: só verá os avisos no historial.');
}

$('#sessions-close').addEventListener('click', async () => {
  if (await ask('Pechar todas as sesións?', `${data.user.username} terá que volver entrar${id === myId ? ' nos demais dispositivos' : ''}.`, 'Pechar')) {
    await act(() => adminApi('DELETE', `/users/${id}/sessions`), 'Sesións pechadas');
  }
});

// ---- Invitacións e avisos ----

function invitationItem(i: AdminInvitation): HTMLLIElement {
  const received = i.to.id === id;
  const kind = modules.map((m) => m.invitations[i.type]).find(Boolean);
  return row(userAvatar(received ? i.from : i.to, 'avatar--sm'), i.name, [
    line(`${received ? `${i.from.username} invitouno` : `Invitou a ${i.to.username}`} ${kind?.to ?? ''} `, when(i.createdAt)),
    kind?.details ? line(kind.details(i, false)) : null,
  ], iconButton('close', `Cancelar a invitación a ${i.name}`, () => act(() => api('DELETE', `/invitations/${i.id}`), 'Invitación cancelada')));
}

const notificationList = $('#notification-list');
const notificationsMore = $<HTMLButtonElement>('#notifications-more');
let lastNotification: number | null = null;

async function loadNotifications(more = false): Promise<void> {
  notificationsMore.disabled = true;
  try {
    const res = await adminApi<NotificationListResponse>('GET', `/users/${id}/notifications${more ? `?before=${lastNotification}` : ''}`);
    const items = res.notifications.map(notificationItem);
    if (more) notificationList.append(...items);
    else fill('#notification-list', items, 'Ningún.');
    lastNotification = res.notifications.at(-1)?.id ?? lastNotification;
    notificationsMore.hidden = !res.hasMore;
  } catch (err) {
    handleError(err);
  } finally {
    notificationsMore.disabled = false;
  }
}

function notificationItem(n: AppNotification): HTMLLIElement {
  const li = row(null, n.title, [line(n.body), line(when(n.createdAt), n.read ? ' · lido' : ' · sen ler')],
    iconButton('delete', `Borrar o aviso «${n.title}»`, async () => {
      try {
        await adminApi('DELETE', `/users/${id}/notifications/${n.id}`);
        li.remove();
        toast('Aviso borrado');
      } catch (err) {
        handleError(err);
      }
    }));
  li.classList.add('notification');
  return li;
}
notificationsMore.addEventListener('click', () => void loadNotifications(true));
