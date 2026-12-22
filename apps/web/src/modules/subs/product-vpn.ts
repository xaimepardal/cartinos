// A miña VPN nunha subscrición (regla 29). El .conf solo se pide al pulsar "Mostrar QR" (o al descargarlo) y no se guarda:
// el QR se borra del DOM al ocultarlo y al salir de la página.
import { safeHttpsUrl, type MyVpnResponse, type VpnLink } from '@colegas/shared/subs';
import { renderSVG } from 'uqr';
import { formatBytes } from '../../core/lib/admin.ts';
import { request } from '../../core/lib/api.ts';
import { iconSvg } from '../../core/lib/icons.ts';
import { lang } from '../../core/lib/lang.ts';
import { $, api, formatDateTime, h, handleError, HttpError, parseServerDate, svg, toast } from '../../core/lib/ui.ts';
import { tr } from './i18n.ts';

const qrBox = $('#vpn-qr-box');
const qr = $('#vpn-qr');
const showBtn = $<HTMLButtonElement>('#vpn-qr-show');
let showSeq = 0;
let path = '';

/** La sección solo se ve si hay VPN, notas o enlaces. */
export async function loadVpn(productId: number): Promise<void> {
  path = `/products/${productId}/vpn`;
  $<HTMLAnchorElement>('#vpn-download').href = `/api${path}/config`;
  try {
    render(await api<MyVpnResponse>('GET', path));
  } catch (err) {
    // 404: el admin de la app mirando una suscripción en la que no participa.
    if (!(err instanceof HttpError && err.status === 404)) return handleError(err);
    $('#vpn').hidden = true;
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
  $('#vpn').hidden = vpn === null && notes === '' && links.length === 0;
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
  $('#vpn-date').textContent = tr('Actualizada o {date} · {size}', { date: formatDateTime(parseServerDate(vpn.updatedAt)), size: formatBytes(vpn.sizeBytes) });
}

/** Oculta el QR y lo quita del DOM (también invalida un "Mostrar QR" en curso). */
function hideQr(): void {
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
    const res = await request(`${path}/config`, { credentials: 'same-origin', cache: 'no-store', headers: { 'accept-language': lang } });
    if (!res.ok) {
      const body = res.headers.get('content-type')?.includes('application/json') ? await res.json().catch(() => null) : null;
      throw new HttpError(res.status, body);
    }
    const config = await res.text();
    if (mine !== showSeq) return;
    // Nivel L: es para leerlo de una pantalla (sin daños físicos) y así los módulos son más grandes; boostEcc sube el
    // nivel si cabe en la misma versión. Unos 500 B → versión 15 (77 módulos): ≥ 3 px por módulo a 360 px de ancho.
    qr.replaceChildren(svg(renderSVG(config, { ecc: 'L', boostEcc: true, border: 2, pixelSize: 4 })));
    qr.setAttribute('role', 'img');
    qr.setAttribute('aria-label', tr('Código QR da túa configuración WireGuard'));
    qrBox.hidden = false;
    showBtn.hidden = true;
    showBtn.setAttribute('aria-expanded', 'true');
    $<HTMLButtonElement>('#vpn-qr-hide').focus();
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) {
      toast(tr('Xa non tes VPN configurada'));
      render(await api<MyVpnResponse>('GET', path));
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
