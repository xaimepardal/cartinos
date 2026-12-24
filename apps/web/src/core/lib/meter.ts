import type { StorageUsage } from '@colegas/shared';
import { tr } from '../i18n.ts';
import { $, formatBytes } from './ui.ts';

/** Rellena un Meter.astro. */
export function renderMeter(id: string, used: number, limit: number, format: (n: number) => string = String): void {
  const text = tr('{used} de {limit}', { used: format(used), limit: format(limit) });
  const share = limit > 0 ? Math.min(1, used / limit) : 1;
  const bar = $(`#${id}`);
  bar.style.setProperty('--spend', String(share));
  bar.classList.toggle('spend-bar--full', share >= 0.9);
  bar.setAttribute('aria-valuenow', String(Math.round(share * 100)));
  bar.setAttribute('aria-valuetext', text);
  $(`#${id}-text`).textContent = text;
}

/** Regla 39: en el perfil y en la ficha del admin. */
export const renderStorage = ({ usedBytes, limitBytes }: StorageUsage): void => renderMeter('storage-bar', usedBytes, limitBytes, formatBytes);
