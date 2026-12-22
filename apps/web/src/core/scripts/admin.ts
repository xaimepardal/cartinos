import type { AdminSettings } from '@colegas/shared';
import { adminApi } from '../lib/admin.ts';
import type { ModuleAdmin, WebModule } from '../lib/module.ts';
import { $, handleError, loadMe, toast } from '../lib/ui.ts';
import { initTabs } from '../lib/tabs.ts';
import { initBackups } from './admin-backups.ts';
import { initReports } from './admin-reports.ts';
import { initUsers } from './admin-users.ts';
import { tr } from '../i18n.ts';

const TABS = ['usuarios', 'denuncias', 'copias', 'axustes'] as const;
type Tab = (typeof TABS)[number];

const loaded = new Set<Tab>();
let myId = 0;
let modules: readonly WebModule[] = [];
let admin: readonly ModuleAdmin[] = [];

const tabs = initTabs<Tab>({
  root: $('#admin'),
  tabs: TABS,
  fallback: 'usuarios',
  active: () => !$('#admin').hidden,
  // Cada pestaña se carga la primera vez que se abre.
  onSelect: (tab) => {
    if (loaded.has(tab)) return;
    loaded.add(tab);
    load(tab);
  },
});

export async function initAdmin(mods: readonly WebModule[], modsAdmin: readonly ModuleAdmin[]): Promise<void> {
  modules = mods;
  admin = modsAdmin;
  try {
    const me = await loadMe();
    if (!me.isAdmin) return location.replace('/');
    myId = me.user.id;
  } catch (err) {
    return handleError(err);
  }
  $('#loading').hidden = true;
  $('#admin').hidden = false;
  tabs.select(tabs.fromHash());
}

function load(tab: Tab): void {
  if (tab === 'usuarios') initUsers(myId, admin);
  else if (tab === 'denuncias') initReports(modules);
  else if (tab === 'copias') initBackups();
  else void loadSettings();
}

// ---- Ajustes ----

const openReg = $<HTMLInputElement>('#open-registration');

async function loadSettings(): Promise<void> {
  try {
    openReg.checked = (await adminApi<AdminSettings>('GET', '/settings')).openRegistration;
    openReg.disabled = false;
  } catch (err) {
    handleError(err);
  }
}

openReg.addEventListener('change', async () => {
  const want = openReg.checked;
  openReg.disabled = true;
  try {
    openReg.checked = (await adminApi<AdminSettings>('PATCH', '/settings', { openRegistration: want })).openRegistration;
    toast(openReg.checked ? tr('Rexistro aberto') : tr('Rexistro pechado: só os administradores crean contas'));
  } catch (err) {
    openReg.checked = !want;
    handleError(err);
  } finally {
    openReg.disabled = false;
  }
});
