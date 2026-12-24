import { minLimit, type AdminSettingsResponse, type AdminSettingsUpdate, type AppLimits } from '@colegas/shared';
import { adminApi } from '../lib/admin.ts';
import type { ModuleAdmin, WebModule } from '../lib/module.ts';
import { renderMeter } from '../lib/meter.ts';
import { $, formatBytes, handleError, loadMe, setFieldError, toast } from '../lib/ui.ts';
import './admin-release.ts';
import { initTabs } from '../lib/tabs.ts';
import { initBackups } from './admin-backups.ts';
import { initReports } from './admin-reports.ts';
import { initUsage } from './admin-usage.ts';
import { initUsers } from './admin-users.ts';
import { tr } from '../i18n.ts';

const TABS = ['usuarios', 'uso', 'denuncias', 'copias', 'axustes'] as const;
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
  else if (tab === 'uso') initUsage();
  else if (tab === 'denuncias') initReports(modules);
  else if (tab === 'copias') initBackups();
  else void loadSettings();
}

// ---- Ajustes ----

const openReg = $<HTMLInputElement>('#open-registration');
const limitForms = [...document.querySelectorAll<HTMLFormElement>('.limits-form')];
/** Unidad en la que se escribe cada límite. */
const UNIT: Record<keyof AppLimits, number> = { maxUsers: 1, userStorageBytes: 1024 ** 2, totalStorageBytes: 1024 ** 3, ticketsPerUser: 1, ticketsPerDay: 1 };
let current: AdminSettingsResponse;

const limitInputs = (form: HTMLFormElement) => [...form.querySelectorAll('input')];
const unitOf = (input: HTMLInputElement) => UNIT[input.name as keyof AppLimits];
const shownLimit = (input: HTMLInputElement) => String(current[input.name as keyof AppLimits] / unitOf(input));
const min = (input: HTMLInputElement) => minLimit(input.name as keyof AppLimits);
const validLimit = (input: HTMLInputElement) => Number.isSafeInteger(input.valueAsNumber * unitOf(input)) && input.valueAsNumber >= min(input);

function showSettings(s: AdminSettingsResponse): void {
  current = s;
  openReg.checked = s.openRegistration;
  renderMeter('users-bar', s.usage.users, s.maxUsers);
  renderMeter('total-storage-bar', s.usage.storageBytes, s.totalStorageBytes, formatBytes);
  renderMeter('tickets-bar', s.usage.ticketsToday, s.ticketsPerDay);
}

async function loadSettings(): Promise<void> {
  try {
    showSettings(await adminApi<AdminSettingsResponse>('GET', '/settings'));
    for (const input of limitForms.flatMap(limitInputs)) input.value = shownLimit(input);
    openReg.disabled = false;
  } catch (err) {
    handleError(err);
  }
}

const patchSettings = async (update: AdminSettingsUpdate) => showSettings(await adminApi<AdminSettingsResponse>('PATCH', '/settings', update));

openReg.addEventListener('change', async () => {
  const want = openReg.checked;
  openReg.disabled = true;
  try {
    await patchSettings({ openRegistration: want });
    toast(openReg.checked ? tr('Rexistro aberto') : tr('Rexistro pechado: só os administradores crean contas'));
  } catch (err) {
    openReg.checked = !want;
    handleError(err);
  } finally {
    openReg.disabled = false;
  }
});

for (const form of limitForms) {
  const inputs = limitInputs(form);
  const submit = $<HTMLButtonElement>('button[type=submit]', form);
  const changed = () => inputs.filter((i) => i.value !== shownLimit(i));
  form.addEventListener('input', (e) => {
    const input = e.target as HTMLInputElement;
    setFieldError(input, validLimit(input) ? null : min(input) === 0 ? tr('Escribe un número enteiro.') : tr('Escribe un número enteiro maior ca 0.'));
    submit.disabled = current === undefined || changed().length === 0 || !inputs.every(validLimit);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await patchSettings(Object.fromEntries(changed().map((i) => [i.name, i.valueAsNumber * unitOf(i)])));
      toast(tr('Límites gardados'));
    } catch (err) {
      submit.disabled = false;
      handleError(err);
    }
  });
}
