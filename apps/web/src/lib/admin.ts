import type { BackupKind } from '@cartinos/shared';
import { api, HttpError } from './api.ts';
import { $, confirmDialog } from './ui.ts';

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
  if (err.code === 'last_admin') return 'Debe quedar al menos un administrador activo. Nombra a otro administrador antes.';
  if (err.code === 'self') return 'No puedes desactivarte ni quitarte el rol de administrador a ti mismo.';
  return null;
}

const sizeFmt = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });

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
  return `${sizeFmt.format(v)} ${units[i]}`;
}

const dateFmt = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Madrid' });

export const formatDateTime = (d: Date): string => dateFmt.format(d);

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
