import {
  formatCents,
  formatPercent,
  normalizeEmail,
  normalizeUsername,
  parseEuros,
  validateEmail,
  validateUsername,
  type AdminCharge,
  type AdminChargeListResponse,
  type AdminInvitation,
  type AdminUpdateUserRequest,
  type AdminUser,
  type AdminUserDetail,
  type AppNotification,
  type NotificationListResponse,
  type SummaryItem,
} from '@colegas/shared';
import { openMessage } from '../lib/admin-message.ts';
import { balanceLine, lastSeen, userChips } from '../lib/admin-user.ts';
import { adminApi, adminUserErrorText, ask, formatDateTime } from '../lib/admin.ts';
import { dayLabel } from '../lib/calendar.ts';
import { iconSvg, type IconName } from '../lib/icons.ts';
import { initTabs } from '../lib/tabs.ts';
import {
  $, api, h, handleError, HttpError, hundredthsToInput, loadMe, monthLabel, parseServerDate, productThumb, relativeTime, setFieldError, svg, toast, userAvatar,
} from '../lib/ui.ts';

const TABS = ['conta', 'subscricions', 'cargos', 'grupos', 'avisos'] as const;
type Tab = (typeof TABS)[number];

const id = Number(new URLSearchParams(location.search).get('id'));
let myId = 0;
let data: AdminUserDetail;

const tabs = initTabs<Tab>({
  root: $('#user'),
  tabs: TABS,
  fallback: 'conta',
  active: () => !$('#user').hidden,
  onSelect: (tab) => {
    if (tab === 'cargos') void loadCharges();
    if (tab === 'avisos') void loadNotifications();
  },
});

async function load(): Promise<void> {
  data = await adminApi<AdminUserDetail>('GET', `/users/${id}`);
  render();
}

async function init(): Promise<void> {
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

// ---- Piezas comunes ----

const when = (iso: string) => {
  const date = parseServerDate(iso);
  return h('time', { datetime: date.toISOString(), title: formatDateTime(date) }, relativeTime(date));
};
const line = (...children: (Node | string | null)[]) => h('span', { class: 'list-item__supporting' }, ...children);
const chip = (text: string, cls = '') => h('span', { class: `chip chip--plain chip--small ${cls}` }, text);

function iconButton(icon: IconName, label: string, onClick: () => unknown): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label }, svg(iconSvg(icon)));
  b.addEventListener('click', onClick);
  return b;
}

const row = (lead: Node | null, headline: string, lines: (Node | null)[], ...actions: (Node | null)[]) =>
  h('li', { class: 'list-item' }, lead, h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, headline), ...lines), ...actions);

const linkRow = (href: string, lead: Node | null, headline: string, chips: Node[], lines: (Node | null)[]) =>
  h('li', null, h('a', { class: 'list-item', href }, lead,
    h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__title-row' }, h('span', { class: 'list-item__headline' }, headline), ...chips), ...lines),
    svg(iconSvg('chevronRight'))));

/** Rellena una lista; vacía, muestra `empty`. */
function fill(selector: string, items: HTMLElement[], empty: string): void {
  $(selector).replaceChildren(...(items.length > 0 ? items : [h('li', { class: 'list-item' }, line(empty))]));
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
  renderProducts();
  renderGroups();
  fill('#invitation-list', data.invitations.map(invitationItem), 'Ningunha.');
}

function renderUser(u: AdminUser): void {
  const isMe = u.id === myId;
  $('#u-avatar').replaceChildren(userAvatar(u, 'avatar--md'));
  $('#u-name').textContent = isMe ? `${u.username} (ti)` : u.username;
  $('#u-chips').replaceChildren(...userChips(u));
  $('#u-meta').replaceChildren(balanceLine(u), h('br'), `${lastSeen(u)} · conta creada `, when(u.createdAt));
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

// ---- Subscricións ----

function renderProducts(): void {
  const t = data.summary.totals;
  const cell = (label: string, cents: number, cls: string) => h('div', null, h('dt', null, label), h('dd', { class: cents > 0 ? cls : '' }, formatCents(cents)));
  $('#totals').replaceChildren(
    cell('Pagado', t.paidCents, ''), cell('Debe', t.owedCents, 'amount-owe'), cell('Débenlle', t.receivableCents, 'amount-owed'),
    ...(t.creditCents > 0 ? [cell('A favor', t.creditCents, 'amount-owed')] : []),
  );
  fill('#product-list', data.summary.items.map(productItem), 'Ningunha.');
}

function productItem(it: SummaryItem): HTMLLIElement {
  const owner = it.role === 'owner';
  const amount = owner ? it.receivableCents : it.owedCents;
  return linkRow(`/product?id=${it.product.id}`, productThumb(it.product), it.product.name, [
    ...(owner ? [chip('Propietario', 'chip--success')] : []),
    ...(it.product.archived ? [chip('Arquivada')] : !owner && it.shareBasisPoints === 0 ? [chip('Xa non participa')] : []),
  ], [
    line(owner ? 'Custoulle ' : 'Pagou ', formatCents(it.paidCents), ` · a súa parte: ${formatPercent(it.shareBasisPoints)}`),
    amount > 0 ? line(owner ? 'Débenlle ' : 'Debe ', h('span', { class: owner ? 'amount-owed' : 'amount-owe' }, formatCents(amount))) : line('Ao día'),
    it.creditCents > 0 ? line(owner ? 'Saldo a favor dos participantes: ' : 'A favor: ', formatCents(it.creditCents)) : null,
  ]);
}

// ---- Cargos ----

const chargesMore = $<HTMLButtonElement>('#charges-more');
let charges: AdminCharge[] = [];
let chargeSeq = 0;

/** Con `more` añade una página; si no, vuelve a pedir lo que ya se veía. */
async function loadCharges(more = false): Promise<void> {
  const mine = ++chargeSeq;
  const pending = $<HTMLInputElement>('input[name=charges]:checked').value === 'pending' ? 1 : 0;
  const page = (offset: number) => adminApi<AdminChargeListResponse>('GET', `/users/${id}/charges?pending=${pending}&offset=${offset}`);
  chargesMore.disabled = true;
  try {
    const next = more ? [...charges] : [];
    const target = more ? next.length + 1 : Math.max(1, charges.length);
    let hasMore = true;
    while (hasMore && next.length < target) {
      const res = await page(next.length);
      if (mine !== chargeSeq) return;
      next.push(...res.charges);
      hasMore = res.hasMore;
    }
    charges = next;
    fill('#charge-list', charges.map(chargeItem), pending ? 'Non debe nada.' : 'Aínda non ten cargos.');
    chargesMore.hidden = !hasMore;
  } catch (err) {
    handleError(err);
  } finally {
    if (mine === chargeSeq) chargesMore.disabled = false;
  }
}

function chargeItem(c: AdminCharge): HTMLLIElement {
  const due = c.amountCents - c.paidCents;
  const paid = c.paidAt !== null;
  const waived = !paid && c.amountCents === 0;
  const month = monthLabel(c.period);
  const what = `${c.product.name}, ${month}`;
  const status = paid
    ? line('Pagado ', when(c.paidAt!), c.paidBy ? ` · marcouno ${c.paidBy.username}` : c.fromCreditCents > 0 ? ' · con saldo a favor' : null)
    : waived ? line('Condonado')
      : line('Débelle ', h('span', { class: 'amount-owe' }, formatCents(due)), ` a ${c.owner.username}`, c.paidCents > 0 ? ` (pagou ${formatCents(c.paidCents)} de ${formatCents(c.amountCents)})` : null);
  const change = async (path: string, done: string) => {
    await act(() => api('POST', `/charges/${c.id}/${path}`), done);
    await loadCharges();
  };
  return h('li', { class: 'list-item' },
    productThumb(c.product, 'avatar--sm'),
    h('span', { class: 'list-item__content' },
      h('a', { class: 'list-item__headline', href: `/product?id=${c.product.id}` }, c.product.name),
      line(paid ? `${month} · ${formatCents(c.amountCents)}` : month),
      status),
    // Un archivado no se corrige (regla 24).
    !paid && !c.product.archived ? iconButton('edit', `Corrixir o importe de ${what}`, () => editCharge(c)) : null,
    !paid && !waived ? iconButton('check', `Marcar como pagado ${what}`, () => change('pay', `${month} marcado como pagado`)) : null,
    c.canUnpay ? iconButton('undo', `Desmarcar o pagamento de ${what}`, async () => {
      if (await ask('Desmarcar o pagamento?', `${c.product.name}, ${month} (${formatCents(c.paidCents)}). Se é dun mes futuro, bórrase o adianto.`, 'Desmarcar')) {
        await change('unpay', 'Pagamento desmarcado');
      }
    }) : null);
}

for (const input of document.querySelectorAll('input[name=charges]')) {
  input.addEventListener('change', () => {
    charges = [];
    void loadCharges();
  });
}
chargesMore.addEventListener('click', () => void loadCharges(true));

const chargeDialog = $<HTMLDialogElement>('#charge-dialog');
const chargeAmount = $<HTMLInputElement>('#charge-amount');
const chargeOk = $<HTMLButtonElement>('#charge-ok');
let editing: AdminCharge | null = null;

function editCharge(c: AdminCharge): void {
  editing = c;
  $('#charge-intro').textContent = `${c.product.name}, ${monthLabel(c.period)}. Só cambia este mes e avisarase a ${data.user.username}.`;
  chargeAmount.value = hundredthsToInput(c.amountCents);
  setFieldError(chargeAmount, null);
  chargeOk.disabled = false;
  chargeDialog.showModal();
  chargeAmount.select();
}

chargeAmount.addEventListener('input', () => {
  const invalid = parseEuros(chargeAmount.value) === null;
  setFieldError(chargeAmount, chargeAmount.value && invalid ? 'Importe non válido (p. ex. 4,99).' : null);
  chargeOk.disabled = invalid;
});
$('#charge-cancel').addEventListener('click', () => chargeDialog.close());
$('#charge-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amountCents = parseEuros(chargeAmount.value);
  if (!editing || amountCents === null) return;
  const charge = editing;
  chargeOk.disabled = true;
  try {
    await api('PATCH', `/charges/${charge.id}`, { amountCents });
    chargeDialog.close();
    toast(amountCents === 0 ? 'Mes condonado' : 'Importe corrixido');
    await Promise.all([load(), loadCharges()]);
  } catch (err) {
    chargeOk.disabled = false;
    if (err instanceof HttpError && err.status === 400) setFieldError(chargeAmount, err.message);
    else handleError(err);
  }
});

// ---- Botes e quedadas ----

function renderGroups(): void {
  const people = (n: number) => `${n} ${n === 1 ? 'persoa' : 'persoas'}`;
  const role = (isAdmin: boolean) => (isAdmin ? [chip('Admin', 'chip--success')] : []);
  fill('#pot-list', data.pots.map((p) => linkRow(`/botes?id=${p.id}`, svg(iconSvg('savings')), p.name, role(p.isAdmin), [
    line(`${p.visibility === 'private' ? 'Privado' : 'Público'} · ${people(p.members)}`),
    p.balanceCents === 0 ? line('En paz')
      : line(p.balanceCents < 0 ? 'Debe ' : 'Débenlle ', h('span', { class: p.balanceCents < 0 ? 'amount-owe' : 'amount-owed' }, formatCents(Math.abs(p.balanceCents)))),
  ])), 'Non está en ningún.');
  fill('#calendar-list', data.calendars.map((c) => linkRow(`/quedadas?id=${c.id}&como=${id}`, svg(iconSvg('event')), c.name, role(c.isAdmin), [
    line(people(c.members)),
    c.nextMeetup ? line(`Próxima: ${c.nextMeetup.title}, ${dayLabel(c.nextMeetup.day)}`) : null,
  ])), 'Non está en ningún.');
}

// ---- Invitacións e avisos ----

const INVITED_TO: Record<AdminInvitation['type'], string> = { product: 'á subscrición', calendar: 'ao calendario', pot: 'ao bote' };

function invitationItem(i: AdminInvitation): HTMLLIElement {
  const received = i.to.id === id;
  return row(userAvatar(received ? i.from : i.to, 'avatar--sm'), i.name, [
    line(`${received ? `${i.from.username} invitouno` : `Invitou a ${i.to.username}`} ${INVITED_TO[i.type]} `, when(i.createdAt)),
    i.share ? line(`${formatCents(i.share.monthlyCents)} ao mes`) : null,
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

void init();
