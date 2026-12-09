import type { AdminGroupListResponse, AdminProductListResponse, AdminSettings } from '@cartinos/shared';
import { adminApi } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import { adminProductItem } from '../lib/products.ts';
import { $, h, handleError, loadMe, svg, toast, userAvatar } from '../lib/ui.ts';
import { initBackups } from './admin-backups.ts';
import { initUsers } from './admin-users.ts';

const TABS = ['usuarios', 'productos', 'grupos', 'copias', 'ajustes'] as const;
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
  else if (tab === 'productos') void loadProducts();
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
    const sorted = [...products].sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, 'es'));
    const list = $('#product-list');
    list.replaceChildren(...sorted.map(adminProductItem));
    list.hidden = sorted.length === 0;
    $('#products-empty').hidden = sorted.length > 0;
    const archived = sorted.filter((p) => p.archived).length;
    const count = $('#products-count');
    count.textContent = `${sorted.length} ${sorted.length === 1 ? 'producto' : 'productos'}${archived ? ` · ${archived} archivados` : ''}`;
    count.hidden = sorted.length === 0;
  } catch (err) {
    handleError(err);
  } finally {
    $('#products-loading').hidden = true;
  }
}

// ---- Grupos ----

type AdminGroup = AdminGroupListResponse['groups'][number];

function groupItem(g: AdminGroup): HTMLLIElement {
  const members = `${g.memberCount} ${g.memberCount === 1 ? 'miembro' : 'miembros'}`;
  const products = `${g.productCount} ${g.productCount === 1 ? 'producto' : 'productos'}`;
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
        h('span', { class: 'list-item__supporting' }, `Administra ${g.admin.id === myId ? 'tú' : g.admin.username}`),
        h('span', { class: 'list-item__supporting' }, `${members} · ${products}`),
      ),
      svg(iconSvg('chevronRight')),
    ),
  );
}

async function loadGroups(): Promise<void> {
  try {
    const { groups } = await adminApi<AdminGroupListResponse>('GET', '/groups');
    const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name, 'es'));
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

async function loadSettings(): Promise<void> {
  try {
    const s = await adminApi<AdminSettings>('GET', '/settings');
    openReg.checked = s.openRegistration;
    openReg.disabled = false;
  } catch (err) {
    handleError(err);
  }
}

openReg.addEventListener('change', async () => {
  const want = openReg.checked;
  openReg.disabled = true;
  try {
    const s = await adminApi<AdminSettings>('PATCH', '/settings', { openRegistration: want } satisfies AdminSettings);
    openReg.checked = s.openRegistration;
    toast(s.openRegistration ? 'Registro abierto' : 'Registro cerrado: solo los administradores crean cuentas');
  } catch (err) {
    openReg.checked = !want;
    handleError(err);
  } finally {
    openReg.disabled = false;
  }
});

void init();
