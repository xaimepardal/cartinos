import { formatDecimal, type AdminBackupListResponse, type BackupInfo } from '@cartinos/shared';
import { adminApi, ask, BACKUP_KIND_LABEL, formatBytes, formatDateTime } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import { $, confirmDialog, h, handleError, HttpError, parseServerDate, relativeTime, svg, toast } from '../lib/ui.ts';

const list = $('#backup-list');
const createBtn = $<HTMLButtonElement>('#backup-create');
const fileInput = $<HTMLInputElement>('#backup-file');
const restoreDialog = $<HTMLDialogElement>('#restore-dialog');
const restoreInput = $<HTMLInputElement>('#restore-confirm-input');
const restoreOk = $<HTMLButtonElement>('#restore-ok');
const CONFIRM_WORD = 'RESTAURAR';

export function initBackups(): void {
  void loadBackups();
}

async function loadBackups(): Promise<void> {
  try {
    const { backups } = await adminApi<AdminBackupListResponse>('GET', '/backups');
    list.replaceChildren(...backups.map(backupItem));
    list.hidden = backups.length === 0;
    $('#backups-empty').hidden = backups.length > 0;
  } catch (err) {
    handleError(err);
  } finally {
    $('#backups-loading').hidden = true;
  }
}

const backupDate = (b: BackupInfo) => parseServerDate(b.createdAt);

function backupItem(b: BackupInfo): HTMLLIElement {
  const date = backupDate(b);
  const download = h(
    'a',
    { class: 'btn btn--text', href: `/api/admin/backups/${encodeURIComponent(b.id)}/download`, download: true },
    svg(iconSvg('download')),
    'Descargar',
  );
  const restore = h('button', { class: 'btn btn--text', type: 'button' }, svg(iconSvg('restore')), 'Restaurar');
  restore.addEventListener('click', () => void restoreFrom(`a copia do ${formatDateTime(date)}`, () => adminApi<void>('POST', `/backups/${encodeURIComponent(b.id)}/restore`)));
  const del = h('button', { class: 'btn btn--text btn--danger', type: 'button' }, svg(iconSvg('delete')), 'Eliminar');
  del.addEventListener('click', () => void remove(b));

  return h(
    'li',
    { class: 'backup-item' },
    h(
      'div',
      { class: 'list-item' },
      h('span', { class: 'notification__icon' }, svg(iconSvg('backup'))),
      h(
        'span',
        { class: 'list-item__content' },
        h(
          'span',
          { class: 'list-item__title-row' },
          h('time', { class: 'list-item__headline', datetime: date.toISOString() }, formatDateTime(date)),
          h('span', { class: `chip chip--plain chip--small${b.kind === 'manual' ? ' chip--success' : ''}` }, BACKUP_KIND_LABEL[b.kind]),
        ),
        h(
          'span',
          { class: 'list-item__supporting' },
          `${relativeTime(date)} · ${formatBytes(b.sizeBytes)} · ${formatDecimal(b.rows, 0)} ${b.rows === 1 ? 'fila' : 'filas'}`,
        ),
      ),
    ),
    h('div', { class: 'backup-item__actions' }, download, restore, del),
  );
}

/** Mientras dura una operación: botones del panel deshabilitados y el que se pulsó con indicador de progreso. */
async function busy<T>(button: HTMLButtonElement, label: string, task: () => Promise<T>): Promise<T> {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('#panel-copias button')];
  const original = [...button.childNodes];
  for (const b of buttons) b.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), label);
  try {
    return await task();
  } finally {
    button.replaceChildren(...original);
    button.removeAttribute('aria-busy');
    for (const b of buttons) b.disabled = false;
  }
}

createBtn.addEventListener('click', async () => {
  try {
    await busy(createBtn, 'Creando copia…', () => adminApi<BackupInfo>('POST', '/backups'));
    toast('Copia creada');
    await loadBackups();
  } catch (err) {
    handleError(err);
  }
});

async function remove(b: BackupInfo): Promise<void> {
  const ok = await ask('Eliminar a copia?', `Eliminarase a copia do ${formatDateTime(backupDate(b))}. Non se pode desfacer.`, 'Eliminar');
  if (!ok) return;
  try {
    await adminApi<void>('DELETE', `/backups/${encodeURIComponent(b.id)}`);
    toast('Copia eliminada');
    await loadBackups();
  } catch (err) {
    handleError(err);
  }
}

// ---- Restaurar ----

restoreInput.addEventListener('input', () => {
  restoreOk.disabled = restoreInput.value.trim() !== CONFIRM_WORD;
});
restoreInput.addEventListener('keydown', (e) => {
  // Enter enviaría el formulario con el primer botón (Cancelar): se confirma solo si la palabra es correcta.
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (!restoreOk.disabled) restoreDialog.close('confirm');
});

async function restoreFrom(source: string, request: () => Promise<void>): Promise<void> {
  $('#restore-source').textContent = `Vas a restaurar ${source}.`;
  restoreInput.value = '';
  restoreOk.disabled = true;
  const confirmed = confirmDialog(restoreDialog);
  restoreInput.focus();
  if (!(await confirmed)) return;

  for (const b of document.querySelectorAll<HTMLButtonElement>('#panel-copias button')) b.disabled = true;
  toast('Restaurando…');
  try {
    await request();
    // La restauración cierra todas las sesiones, también la nuestra.
    location.replace('/');
  } catch (err) {
    for (const b of document.querySelectorAll<HTMLButtonElement>('#panel-copias button')) b.disabled = false;
    if (err instanceof HttpError && err.code === 'incompatible_backup') toast('A copia non é compatible con esta versión');
    else handleError(err);
  }
}

$('#backup-upload').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (!file) return;
  if (!/\.gz$/i.test(file.name)) {
    toast('Escolle un ficheiro .json.gz descargado dende Copias');
    return;
  }
  // Se fuerza el tipo: según el sistema llega vacío o como application/x-gzip, y la API espera application/gzip.
  const blob = new Blob([file], { type: 'application/gzip' });
  void restoreFrom(`o ficheiro «${file.name}»`, () => adminApi<void>('POST', '/backups/restore-upload', blob));
});
