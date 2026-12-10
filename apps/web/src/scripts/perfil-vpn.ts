// Perfil → VPN (regla 29). El .conf solo se pide al pulsar "Mostrar QR" (o al descargarlo) y no se guarda: el QR se
// borra del DOM al ocultarlo, al cambiar de pestaña y al salir de la página.
import { safeHttpsUrl, type MyVpnResponse, type VpnLink } from '@cartinos/shared';
import { renderSVG } from 'uqr';
import { formatBytes } from '../lib/admin.ts';
import { iconSvg } from '../lib/icons.ts';
import { $, api, formatDateTime, h, handleError, HttpError, parseServerDate, svg, toast } from '../lib/ui.ts';

const qrBox = $('#vpn-qr-box');
const qr = $('#vpn-qr');
const showBtn = $<HTMLButtonElement>('#vpn-qr-show');
let showSeq = 0;

/** Estado de la VPN; se vuelve a pedir cada vez que se abre la pestaña (el admin puede haberla cambiado). */
export async function loadVpn(): Promise<void> {
  try {
    render(await api<MyVpnResponse>('GET', '/me/vpn'));
  } catch (err) {
    handleError(err);
  }
}

/** Enlace externo: solo https:// (se vuelve a comprobar aquí) y en otra pestaña sin opener ni referer. */
function linkItem(l: VpnLink): HTMLLIElement | null {
  const url = safeHttpsUrl(l.url);
  if (!url) return null;
  return h(
    'li',
    null,
    h(
      'a',
      { class: 'list-item', href: url, target: '_blank', rel: 'noopener noreferrer' },
      svg(iconSvg('link')),
      h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, l.label), h('span', { class: 'list-item__supporting' }, new URL(url).host)),
      svg(iconSvg('linkOut')),
    ),
  );
}

function render({ vpn, notes, links }: MyVpnResponse): void {
  $('#vpn-loading').hidden = true;
  $('#vpn-empty').hidden = vpn !== null;
  $('#vpn-info').hidden = vpn === null;
  // Texto plano (textContent): nunca HTML.
  $('#vpn-notes').textContent = notes;
  $('#vpn-notes-card').hidden = notes === '';
  const items = links.map(linkItem).filter((x) => x !== null);
  $('#vpn-links').replaceChildren(...items);
  $('#vpn-links-card').hidden = items.length === 0;
  hideQr();
  if (!vpn) return;
  $('#vpn-name').textContent = vpn.fileName;
  $('#vpn-date').textContent = `Actualizada o ${formatDateTime(parseServerDate(vpn.updatedAt))} · ${formatBytes(vpn.sizeBytes)}`;
}

/** Oculta el QR y lo quita del DOM (también invalida un "Mostrar QR" en curso). */
export function hideQr(): void {
  showSeq++;
  qr.replaceChildren();
  qr.removeAttribute('role');
  qr.removeAttribute('aria-label');
  qrBox.hidden = true;
  showBtn.hidden = false;
  showBtn.setAttribute('aria-expanded', 'false');
}

async function showQr(): Promise<void> {
  const mine = ++showSeq;
  showBtn.disabled = true;
  try {
    const res = await fetch('/api/me/vpn/config', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) {
      const body = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null;
      throw new HttpError(res.status, body);
    }
    const config = await res.text();
    if (mine !== showSeq) return;
    // Nivel L: es para leerlo de una pantalla (sin daños físicos) y así los módulos son más grandes; boostEcc sube el
    // nivel si cabe en la misma versión. Unos 500 B → versión 15 (77 módulos): ≥ 3 px por módulo a 360 px de ancho.
    qr.replaceChildren(svg(renderSVG(config, { ecc: 'L', boostEcc: true, border: 2, pixelSize: 4 })));
    qr.setAttribute('role', 'img');
    qr.setAttribute('aria-label', 'Código QR da túa configuración WireGuard');
    qrBox.hidden = false;
    showBtn.hidden = true;
    showBtn.setAttribute('aria-expanded', 'true');
    $<HTMLButtonElement>('#vpn-qr-hide').focus();
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) {
      toast('Xa non tes VPN configurada');
      void loadVpn();
    } else {
      handleError(err);
    }
  } finally {
    showBtn.disabled = false;
  }
}

showBtn.addEventListener('click', () => void showQr());
$('#vpn-qr-hide').addEventListener('click', () => {
  hideQr();
  showBtn.focus();
});
// Salir de la página o pasar a segundo plano también lo borra.
addEventListener('pagehide', hideQr);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') hideQr();
});
