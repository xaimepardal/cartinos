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
import { initUserUsage } from './admin-usage.ts';
import { chip, fill, iconButton, lastSeen, line, row, userChips, when } from '../lib/admin-user.ts';
import { adminApi, adminUserErrorText, ask } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import type { ModuleAdmin, WebModule } from '../lib/module.ts';
import { renderStorage } from '../lib/meter.ts';
import { bindTopics } from '../lib/notification-topics.ts';
import { initTabs } from '../lib/tabs.ts';
import { $, api, h, handleError, HttpError, loadMe, setFieldError, svg, toast, userAvatar } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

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
    if (tab === 'avisos') {
      void loadNotifications();
      void loadTopics();
    }
    if (tab === 'uso') initUserUsage(id);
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
  renderStorage(data.storage);
  renderAccess();
  for (const p of panels) p.render(data);
  fill('#invitation-list', data.invitations.map(invitationItem), tr('Ningunha.'));
}

function renderUser(u: AdminUser): void {
  const isMe = u.id === myId;
  $('#u-avatar').replaceChildren(userAvatar(u, 'avatar--md'));
  $('#u-name').textContent = isMe ? tr('{user} (ti)', { user: u.username }) : u.username;
  $('#u-chips').replaceChildren(...userChips(u));
  $('#u-meta').replaceChildren(...lines.flatMap((l) => [l(u), h('br')]), tr('{activity} · conta creada ', { activity: lastSeen(u) }), when(u.createdAt));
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
  $('#admin-hint').textContent = isMe ? tr('Non podes quitarte o rol a ti mesmo.') : tr('Ve e corrixe todo o de calquera usuario, as copias e os axustes.');
  hiddenSwitch.checked = u.hidden;
  $('#remove-photo').hidden = u.avatarVersion === null;
  disableBtn.hidden = isMe;
  disableBtn.replaceChildren(svg(iconSvg(u.disabled ? 'personAdd' : 'personRemove')), u.disabled ? tr('Reactivar') : tr('Desactivar'));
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
    await patch({ username: normalizeUsername(usernameInput.value) }, tr('Nome actualizado'));
  } catch (err) {
    renameSave.disabled = false;
    if (err instanceof HttpError && err.code === 'username_taken') setFieldError(usernameInput, tr('Ese nome xa existe.'));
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
    await patch({ email: normalizeEmail(emailInput.value) }, tr('Email actualizado'));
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
bindSwitch(adminSwitch, (isAdmin) => ({ isAdmin }), (on) => (on ? tr('Agora é administrador') : tr('Xa non é administrador')));
bindSwitch(hiddenSwitch, (hidden) => ({ hidden }), (on) => (on ? tr('Xa non recibirá invitacións') : tr('Volve recibir invitacións')));

$('#send-message').addEventListener('click', () => openMessage([id], data.user.username));
$('#remove-photo').addEventListener('click', () => act(() => adminApi('DELETE', `/users/${id}/avatar`), tr('Foto eliminada')));
disableBtn.addEventListener('click', async () => {
  const u = data.user;
  const ok = u.disabled
    ? await ask(tr('Reactivar o usuario?'), tr('{user} poderá volver entrar e aparecerá de novo no buscador.', { user: u.username }), tr('Reactivar'), false)
    : await ask(
        tr('Desactivar o usuario?'),
        tr('{user} non poderá entrar, pecharanse as súas sesións e deixará de aparecer no buscador. O seu historial de cargos consérvase.', { user: u.username }),
        tr('Desactivar'),
      );
  if (ok) await patch({ disabled: !u.disabled }, u.disabled ? tr('Usuario reactivado') : tr('Usuario desactivado')).catch(handleError);
});

/** "Chrome en Android" a partir del user-agent. */
function deviceName(ua: string | null): string {
  if (!ua) return tr('Dispositivo descoñecido');
  const find = (list: [RegExp, string][]) => list.find(([re]) => re.test(ua))?.[1];
  const browser = find([[/Edg/, 'Edge'], [/OPR|Opera/, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
  const os = find([[/Android/, 'Android'], [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']]);
  return browser || os ? [browser ?? tr('Navegador'), os].filter(Boolean).join(tr(' en ')) : ua.slice(0, 40);
}

const SERVICES: [RegExp, string][] = [
  [/googleapis\.com$/, tr('Chrome ou Android')], [/mozilla\.com$/, 'Firefox'], [/apple\.com$/, tr('iPhone, iPad ou Mac')], [/windows\.com$/, 'Windows'],
];

function renderAccess(): void {
  const remove = (kind: string, itemId: number, done: string) => act(() => adminApi('DELETE', `/users/${id}/${kind}/${itemId}`), done);
  fill('#session-list', data.sessions.map((s) => row(null, deviceName(s.userAgent), [
    line(tr('Último uso '), when(s.lastSeenAt), tr(' · aberta '), when(s.createdAt)),
  ], s.current ? chip(tr('Esta sesión'), 'chip--success') : iconButton('logout', tr('Pechar a sesión'), () => remove('sessions', s.id, tr('Sesión pechada'))))), tr('Ningunha.'));
  $('#sessions-close-row').hidden = data.sessions.every((s) => s.current);
  fill('#passkey-list', data.passkeys.map((p) => row(null, p.name, [
    line(tr('Creada '), when(p.createdAt), ' · ', ...(p.lastUsedAt ? [tr('usada '), when(p.lastUsedAt)] : [tr('sen usar')])),
  ], iconButton('delete', tr('Eliminar a passkey {name}', { name: p.name }), async () => {
    if (await ask(tr('Eliminar a passkey?'), tr('{user} non poderá entrar con «{name}». Seguirá podendo entrar co email.', { user: data.user.username, name: p.name }), tr('Eliminar'))) {
      await remove('passkeys', p.id, tr('Passkey eliminada'));
    }
  }))), tr('Ningunha.'));
  fill('#push-list', data.pushDevices.map((p) => row(null, SERVICES.find(([re]) => re.test(p.service))?.[1] ?? p.service, [line(tr('Activado '), when(p.createdAt))],
    iconButton('delete', tr('Quitar os avisos deste dispositivo'), () => remove('push', p.id, tr('Avisos quitados dese dispositivo'))))), tr('Ningún: só verá os avisos no historial.'));
}

$('#sessions-close').addEventListener('click', async () => {
  if (await ask(tr('Pechar todas as sesións?'), id === myId ? tr('Terás que volver entrar nos demais dispositivos.') : tr('{user} terá que volver entrar.', { user: data.user.username }), tr('Pechar'))) {
    await act(() => adminApi('DELETE', `/users/${id}/sessions`), tr('Sesións pechadas'));
  }
});

// ---- Invitacións e avisos ----

function invitationItem(i: AdminInvitation): HTMLLIElement {
  const received = i.to.id === id;
  const kind = modules.map((m) => m.invitations[i.type]).find(Boolean);
  const to = kind?.to ?? '';
  return row(userAvatar(received ? i.from : i.to, 'avatar--sm'), i.name, [
    line(`${received ? tr('{user} invitouno {to}', { user: i.from.username, to }) : tr('Invitou a {user} {to}', { user: i.to.username, to })} `, when(i.createdAt)),
    kind?.details ? line(kind.details(i, false)) : null,
  ], iconButton('close', tr('Cancelar a invitación a {name}', { name: i.name }), () => act(() => api('DELETE', `/invitations/${i.id}`), tr('Invitación cancelada'))));
}

const loadTopics = bindTopics((method, body) => adminApi(method, `/users/${id}/notification-settings`, body));

const notificationList = $('#notification-list');
const notificationsMore = $<HTMLButtonElement>('#notifications-more');
let lastNotification: number | null = null;

async function loadNotifications(more = false): Promise<void> {
  notificationsMore.disabled = true;
  try {
    const res = await adminApi<NotificationListResponse>('GET', `/users/${id}/notifications${more ? `?before=${lastNotification}` : ''}`);
    const items = res.notifications.map(notificationItem);
    if (more) notificationList.append(...items);
    else fill('#notification-list', items, tr('Ningún.'));
    lastNotification = res.notifications.at(-1)?.id ?? lastNotification;
    notificationsMore.hidden = !res.hasMore;
  } catch (err) {
    handleError(err);
  } finally {
    notificationsMore.disabled = false;
  }
}

function notificationItem(n: AppNotification): HTMLLIElement {
  const li = row(null, n.title, [line(n.body), line(when(n.createdAt), n.read ? tr(' · lido') : tr(' · sen ler'))],
    iconButton('delete', tr('Borrar o aviso «{title}»', { title: n.title }), async () => {
      try {
        await adminApi('DELETE', `/users/${id}/notifications/${n.id}`);
        li.remove();
        toast(tr('Aviso borrado'));
      } catch (err) {
        handleError(err);
      }
    }));
  li.classList.add('notification');
  return li;
}
notificationsMore.addEventListener('click', () => void loadNotifications(true));
