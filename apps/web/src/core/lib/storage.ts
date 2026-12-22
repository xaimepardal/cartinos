// Regla 39: barra de almacenamiento usado (StorageBar.astro), en el perfil y en la ficha del admin.
import type { StorageUsage } from '@colegas/shared';
import { tr } from '../i18n.ts';
import { $, formatBytes } from './ui.ts';

export function renderStorage({ usedBytes, limitBytes }: StorageUsage): void {
  const text = tr('{used} de {limit}', { used: formatBytes(usedBytes), limit: formatBytes(limitBytes) });
  const share = Math.min(1, usedBytes / limitBytes);
  const bar = $('#storage-bar');
  bar.style.setProperty('--spend', String(share));
  bar.classList.toggle('spend-bar--full', share >= 0.9);
  bar.setAttribute('aria-valuenow', String(Math.round(share * 100)));
  bar.setAttribute('aria-valuetext', text);
  $('#storage-text').textContent = text;
}
