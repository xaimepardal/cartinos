import type { BackupKind } from '@cartinos/shared';
import { api, HttpError } from './api.ts';
import { formatDecimal } from '@cartinos/shared';
import { $, confirmDialog, formatDateTime as formatDateTimeIn } from './ui.ts';

/** api() para /admin/*: un 403 (ya no es admin, o nunca lo fue) manda al inicio y deja la promesa pendiente. */
export async function adminApi<T>(method: string, path: string, body?: unknown): Promise<T> {
  try {
    return await api<T>(method, `/admin${path}`, body);
  } catch (err) {
    if (err instanceof HttpError && err.status === 403) {
      location.replace('/');
      return new Promise<T>(() => {});
    }
    throw err;
  }
}

/** Mensaje legible para los 409 de PATCH /admin/users/:id. */
export function adminUserErrorText(err: unknown): string | null {
  if (!(err instanceof HttpError)) return null;
  if (err.code === 'last_admin') return 'Debe quedar polo menos un administrador activo. Nomea antes outro administrador.';
  if (err.code === 'self') return 'Non podes desactivarte nin quitarte o rol de administrador a ti mesmo.';
  return null;
}

/** 12345 → "12,1 KB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${formatDecimal(v, 1)} ${units[i]}`;
}

/** Fecha y hora de Madrid: "10 de decembro de 2026, 14:05". */
export const formatDateTime = (d: Date): string => formatDateTimeIn(d, 'Europe/Madrid');

export const BACKUP_KIND_LABEL: Record<BackupKind, string> = {
  auto: 'Automática',
  manual: 'Manual',
  'pre-restore': 'Antes de restaurar',
};

/** Diálogo de confirmación genérico de /admin (#confirm-dialog). */
export function ask(title: string, body: string, ok: string, danger = true): Promise<boolean> {
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  const btn = $('#confirm-ok');
  btn.textContent = ok;
  btn.classList.toggle('btn--danger', danger);
  return confirmDialog($<HTMLDialogElement>('#confirm-dialog'));
}
