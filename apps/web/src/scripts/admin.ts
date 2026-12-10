import type { AdminGroupListResponse, AdminProductListResponse, AdminSettings, AdminSettingsUpdate } from '@cartinos/shared';
import { adminApi } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import { initPurgeDialog, purgeProduct, unarchiveProduct } from '../lib/archived.ts';
import { adminProductItem } from '../lib/products.ts';
import { createPinInput, PIN_LENGTH } from '../lib/pin.ts';
import { $, formatUntil, h, handleError, HttpError, loadMe, parseServerDate, svg, toast, userAvatar } from '../lib/ui.ts';
import { initBackups } from './admin-backups.ts';
import { initUsers } from './admin-users.ts';

const TABS = ['usuarios', 'produtos', 'grupos', 'copias', 'axustes'] as const;
type Tab = (typeof TABS)[number];

const isTab = (s: string): s is Tab => (TABS as readonly string[]).includes(s);
const tabButtons = [...document.querySelectorAll<HTMLButtonElement>('[role=tab]')];
const loaded = new Set<Tab>();
let myId = 0;

async function init(): Promise<void> {
  try {
    const me = await loadMe();
    if (!me.isAdmin) return location.replace('/');
    myId = me.user.id;
  } catch (err) {
    return handleError(err);
  }
  $('#loading').hidden = true;
  $('#admin').hidden = false;
  select(tabFromHash(), false);
}

const tabFromHash = (): Tab => {
  const t = location.hash.slice(1);
  return isTab(t) ? t : 'usuarios';
};

// ---- Pestañas (patrón ARIA tabs con activación automática) ----

function select(tab: Tab, focus: boolean): void {
  for (const btn of tabButtons) {
    const on = btn.dataset['tab'] === tab;
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
    $(`#panel-${btn.dataset['tab']}`).hidden = !on;
    if (on) {
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (focus) btn.focus();
    }
  }
  if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
  if (!loaded.has(tab)) {
    loaded.add(tab);
    load(tab);
  }
}

function load(tab: Tab): void {
  if (tab === 'usuarios') initUsers(myId);
  else if (tab === 'produtos') void loadProducts();
  else if (tab === 'grupos') void loadGroups();
  else if (tab === 'copias') initBackups();
  else void loadSettings();
}

for (const btn of tabButtons) {
  btn.addEventListener('click', () => select(btn.dataset['tab'] as Tab, false));
  btn.addEventListener('keydown', (e) => {
    const i = tabButtons.indexOf(btn);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (i + 1) % tabButtons.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + tabButtons.length) % tabButtons.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabButtons.length - 1;
    if (next === null) return;
    e.preventDefault();
    select(tabButtons[next]!.dataset['tab'] as Tab, true);
  });
}
addEventListener('hashchange', () => {
  if (!$('#admin').hidden) select(tabFromHash(), false);
});

// ---- Productos ----

async function loadProducts(): Promise<void> {
  try {
    const { products } = await adminApi<AdminProductListResponse>('GET', '/products');
    // Activos primero; dentro, por nombre.
    const sorted = [...products].sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, 'gl'));
    const list = $('#product-list');
    list.replaceChildren(...sorted.map((p) => adminProductItem(p, p.archived ? archivedActions(p) : null)));
    list.hidden = sorted.length === 0;
    $('#products-empty').hidden = sorted.length > 0;
    const archived = sorted.filter((p) => p.archived).length;
    const count = $('#products-count');
    count.textContent = `${sorted.length} ${sorted.length === 1 ? 'produto' : 'produtos'}${archived ? ` · ${archived} ${archived === 1 ? 'arquivado' : 'arquivados'}` : ''}`;
    count.hidden = sorted.length === 0;
  } catch (err) {
    handleError(err);
  } finally {
    $('#products-loading').hidden = true;
  }
}

/** Desarchivar y borrar definitivamente (regla 24) bajo la fila de un archivado. */
function archivedActions(p: AdminProductListResponse['products'][number]): HTMLElement {
  const unarchive = h('button', { class: 'btn btn--text', type: 'button', 'aria-label': `Desarquivar ${p.name}` }, svg(iconSvg('unarchive')), 'Desarquivar');
  unarchive.addEventListener('click', async () => {
    if (await unarchiveProduct(p)) void loadProducts();
  });
  const purge = h('button', { class: 'btn btn--text btn--danger', type: 'button', 'aria-label': `Eliminar ${p.name} definitivamente` }, svg(iconSvg('deleteForever')), 'Eliminar definitivamente');
  purge.addEventListener('click', async () => {
    if (await purgeProduct(p)) void loadProducts();
  });
  return h('div', { class: 'backup-item__actions' }, unarchive, purge);
}

// ---- Grupos ----

type AdminGroup = AdminGroupListResponse['groups'][number];

function groupItem(g: AdminGroup): HTMLLIElement {
  const members = `${g.memberCount} ${g.memberCount === 1 ? 'membro' : 'membros'}`;
  const products = `${g.productCount} ${g.productCount === 1 ? 'produto' : 'produtos'}`;
  return h(
    'li',
    null,
    h(
      'a',
      { class: 'list-item', href: `/group?id=${g.id}` },
      userAvatar(g.admin),
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, g.name),
        h('span', { class: 'list-item__supporting' }, `Administrado por ${g.admin.id === myId ? 'ti' : g.admin.username}`),
        h('span', { class: 'list-item__supporting' }, `${members} · ${products}`),
      ),
      svg(iconSvg('chevronRight')),
    ),
  );
}

async function loadGroups(): Promise<void> {
  try {
    const { groups } = await adminApi<AdminGroupListResponse>('GET', '/groups');
    const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name, 'gl'));
    const list = $('#group-list');
    list.replaceChildren(...sorted.map(groupItem));
    list.hidden = sorted.length === 0;
    $('#groups-empty').hidden = sorted.length > 0;
    const count = $('#groups-count');
    count.textContent = `${sorted.length} ${sorted.length === 1 ? 'grupo' : 'grupos'}`;
    count.hidden = sorted.length === 0;
  } catch (err) {
    handleError(err);
  } finally {
    $('#groups-loading').hidden = true;
  }
}

// ---- Ajustes ----

const openReg = $<HTMLInputElement>('#open-registration');
const pinSave = $<HTMLButtonElement>('#pin-save');
const pinForm = $<HTMLFormElement>('#pin-settings-form');
let settings: AdminSettings | null = null;
const newPin = createPinInput($('#pin-new'), {
  onChange: (v) => (pinSave.disabled = v.length !== PIN_LENGTH),
  onComplete: () => pinSave.focus(),
});

function renderSettings(s: AdminSettings): void {
  settings = s;
  openReg.checked = s.openRegistration;
  // Sin PIN no se puede abrir (409 pin_required); si ya estuviera abierto, se deja cerrarlo.
  openReg.disabled = !s.registrationPinSet && !s.openRegistration;
  $('#open-registration-hint').hidden = s.registrationPinSet;

  const locked = s.registrationLockedUntil !== null && parseServerDate(s.registrationLockedUntil).getTime() > Date.now();
  const status: string[] = [s.registrationPinSet ? 'PIN configurado' : 'Sen PIN: o rexistro non se pode abrir'];
  if (s.failedPinAttempts > 0 && !locked) status.push(`${s.failedPinAttempts} ${s.failedPinAttempts === 1 ? 'fallo seguido' : 'fallos seguidos'} de 3`);
  $('#pin-status').textContent = status.join(' · ');
  $('#pin-locked').hidden = !locked;
  if (locked) $('#pin-locked-text').textContent = `Rexistro bloqueado por 3 fallos de PIN ata ${formatUntil(parseServerDate(s.registrationLockedUntil!))}.`;
  $('#pin-new-label').textContent = s.registrationPinSet ? 'Cambiar PIN' : 'Novo PIN';
}

async function loadSettings(): Promise<void> {
  try {
    renderSettings(await adminApi<AdminSettings>('GET', '/settings'));
  } catch (err) {
    handleError(err);
  }
}

async function patchSettings(body: AdminSettingsUpdate): Promise<AdminSettings | null> {
  try {
    const s = await adminApi<AdminSettings>('PATCH', '/settings', body);
    renderSettings(s);
    return s;
  } catch (err) {
    if (err instanceof HttpError && err.code === 'pin_required') toast('Fixa antes un PIN de rexistro para poder abrilo');
    else handleError(err);
    if (settings) renderSettings(settings);
    return null;
  }
}

openReg.addEventListener('change', async () => {
  const want = openReg.checked;
  openReg.disabled = true;
  const s = await patchSettings({ openRegistration: want });
  if (s) toast(s.openRegistration ? 'Rexistro aberto' : 'Rexistro pechado: só os administradores crean contas');
});

pinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = newPin.value();
  if (!/^\d{4}$/.test(pin)) return;
  pinSave.disabled = true;
  const hadPin = settings?.registrationPinSet ?? false;
  const s = await patchSettings({ registrationPin: pin });
  if (s) {
    newPin.clear();
    toast(hadPin ? 'PIN cambiado' : 'PIN gardado. Xa podes abrir o rexistro.');
  } else {
    newPin.error();
    pinSave.disabled = false;
  }
});

$('#pin-unlock').addEventListener('click', async () => {
  const btn = $<HTMLButtonElement>('#pin-unlock');
  btn.disabled = true;
  const s = await patchSettings({ unlockRegistration: true });
  btn.disabled = false;
  if (s) toast('Rexistro desbloqueado');
});

initPurgeDialog();
void init();
