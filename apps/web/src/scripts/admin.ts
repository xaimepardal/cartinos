import type { AdminSettings, AdminSettingsUpdate } from '@colegas/shared';
import { adminApi } from '../lib/admin.ts';
import { createPinInput, PIN_LENGTH } from '../lib/pin.ts';
import { $, formatUntil, handleError, HttpError, loadMe, parseServerDate, toast } from '../lib/ui.ts';
import { initTabs } from '../lib/tabs.ts';
import { initBackups } from './admin-backups.ts';
import { initUsers } from './admin-users.ts';

const TABS = ['usuarios', 'copias', 'axustes'] as const;
type Tab = (typeof TABS)[number];

const loaded = new Set<Tab>();
let myId = 0;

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
  tabs.select(tabs.fromHash());
}

function load(tab: Tab): void {
  if (tab === 'usuarios') initUsers(myId);
  else if (tab === 'copias') initBackups();
  else void loadSettings();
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

void init();
