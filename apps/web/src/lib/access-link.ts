import { iconSvg } from './icons.ts';
import { copyText, h, renderQr, svg, toast } from './ui.ts';

let seq = 0;

/** Enlace de acceso de otro usuario: campo de solo lectura, copiar, compartir (si existe) y QR. */
export function accessLinkPanel(link: string, username: string): HTMLDivElement {
  const id = `access-link-${++seq}`;
  const input = h('input', { id, class: 'text-field__input', placeholder: ' ', readonly: true });
  input.value = link;
  const copy = h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Copiar a ligazón' }, svg(iconSvg('copy')));
  copy.addEventListener('click', () => void copyText(link, input));

  const row = h(
    'div',
    { class: 'row', style: 'flex-wrap: nowrap' },
    h('div', { class: 'text-field', style: 'flex: 1; min-width: 0' }, input, h('label', { class: 'text-field__label', for: id }, 'Ligazón')),
    copy,
  );

  if (typeof navigator.share === 'function') {
    const share = h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Compartir a ligazón' }, svg(iconSvg('share')));
    share.addEventListener('click', async () => {
      try {
        await navigator.share({ title: 'Cartiños', text: `A túa ligazón de acceso a Cartiños, ${username}:`, url: link });
      } catch (err) {
        // Cancelar el diálogo de compartir no es un error.
        if (!(err instanceof DOMException && err.name === 'AbortError')) toast('Non se puido compartir a ligazón');
      }
    });
    row.append(share);
  }

  const qr = h('div', { class: 'qr' });
  renderQr(qr, link, `Código QR da ligazón de acceso de ${username}`);
  return h('div', { class: 'stack' }, row, qr);
}
