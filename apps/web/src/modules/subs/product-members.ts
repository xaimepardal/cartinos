// Regla 36: administradores dunha subscrición e VPN de cada persoa.
import { type UserPublic } from '@colegas/shared';
import {
  MAX_VPN_LINKS,
  MAX_VPN_NOTES,
  validateVpnConfig,
  validateVpnExtras,
  type AdminVpnExtrasRequest,
  type AdminVpnRequest,
  type MyVpnResponse,
  type ProductDetail,
  type VpnInfo,
  type VpnLink,
} from '@colegas/shared/subs';
import { ask, formatDateTime } from '../../core/lib/admin.ts';
import { iconSvg } from '../../core/lib/icons.ts';
import { lang } from '../../core/lib/lang.ts';
import { setMembersTitle } from '../../core/lib/members.ts';
import { $, api, formatBytes, h, handleError, HttpError, parseServerDate, svg, toast, userAvatar } from '../../core/lib/ui.ts';
import { loadVpn as loadMyVpn } from './product-vpn.ts';
import { tr } from './i18n.ts';

const dialog = $<HTMLDialogElement>('#mv-dialog');
let productId = 0;
let myId = 0;
let current: UserPublic | null = null;

/** `canManage`: propietario, administrador ou admin da app (este nomea, pero non pon a VPN). */
export function renderMembers(p: ProductDetail, meId: number, canManage: boolean, update: (p: ProductDetail) => void): void {
  productId = p.id;
  myId = meId;
  $('#members-section').hidden = !canManage;
  if (!canManage) return;
  const row = (user: UserPublic, isAdmin: boolean, isOwner: boolean) => {
    const buttons: HTMLElement[] = [];
    if (p.isAdmin && !p.archived) {
      const vpn = h('button', { class: 'btn btn--text', type: 'button', 'aria-label': tr('VPN de {user}', { user: user.username }) }, svg(iconSvg('vpnKey')), 'VPN');
      vpn.addEventListener('click', () => openVpn(user));
      buttons.push(vpn);
    }
    if (!isOwner) {
      const toggle = h('button', { class: 'btn btn--text', type: 'button' }, isAdmin ? tr('Quitar admin') : tr('Facer admin'));
      toggle.addEventListener('click', async () => {
        toggle.disabled = true;
        try {
          update(await api<ProductDetail>('PATCH', `/products/${p.id}/members/${user.id}`, { isAdmin: !isAdmin }));
        } catch (err) {
          toggle.disabled = false;
          handleError(err);
        }
      });
      buttons.push(toggle);
    }
    return h(
      'li',
      { class: 'list-item list-item--actions' },
      userAvatar(user),
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, user.id === meId ? tr('{user} (ti)', { user: user.username }) : user.username),
        isOwner || isAdmin ? h('span', { class: 'list-item__supporting' }, isOwner ? tr('Creador · administrador') : tr('Administrador')) : null,
      ),
      h('span', { class: 'list-item__actions' }, ...buttons),
    );
  };
  const rows = [row(p.owner, true, true), ...p.shares.filter((s) => s.active).map((s) => row(s.user, s.isAdmin, false))];
  setMembersTitle(rows.length);
  $('#members').replaceChildren(...rows);
}

function openVpn(u: UserPublic): void {
  current = u;
  $('#mv-title').textContent = u.id === myId ? tr('A túa VPN') : tr('VPN de {user}', { user: u.username });
  void loadVpn(u);
  dialog.showModal();
}

const vpnPath = (u: UserPublic) => `/products/${productId}/members/${u.id}/vpn`;
/** Se cambio a miña, refresca a sección "A túa VPN". */
const onChange = (u: UserPublic) => {
  if (u.id === myId) void loadMyVpn(productId);
};

dialog.addEventListener('close', () => vpnSeq++);
$('#mv-close').addEventListener('click', () => dialog.close());

// ---- VPN (regla 29): se sube, sustituye o elimina el .conf (nunca se descarga) y se editan notas y enlaces ----

const vpnUpload = $<HTMLButtonElement>('#mv-upload');
const vpnDelete = $<HTMLButtonElement>('#mv-delete');
const vpnFile = $<HTMLInputElement>('#mv-file');
const vpnError = $('#mv-error');
const extrasForm = $<HTMLFormElement>('#mv-extras');
const notesInput = $<HTMLTextAreaElement>('#mv-notes');
const linksBox = $('#mv-links');
const linkAdd = $<HTMLButtonElement>('#mv-link-add');
const extrasSave = $<HTMLButtonElement>('#mv-extras-save');
const extrasError = $('#mv-extras-error');
let vpnSeq = 0;
let savedExtras = '';

const chars = (s: string) => Array.from(s).length;

function renderConf(vpn: VpnInfo | null): void {
  $('#mv-name').textContent = vpn ? vpn.fileName : tr('Sen VPN');
  $('#mv-date').textContent = vpn ? tr('Actualizada o {date} · {size}', { date: formatDateTime(parseServerDate(vpn.updatedAt)), size: formatBytes(vpn.sizeBytes) }) : '';
  vpnUpload.querySelector('span')!.textContent = vpn ? tr('Substituír') : tr('Subir .conf');
  vpnUpload.disabled = false;
  vpnDelete.hidden = vpn === null;
}

function renderVpn(res: MyVpnResponse): void {
  renderConf(res.vpn);
  notesInput.value = res.notes;
  linksBox.replaceChildren(...res.links.map(linkRow));
  extrasForm.hidden = false;
  savedExtras = JSON.stringify(readExtras());
  extrasError.textContent = '';
  updateExtras();
}

let linkSeqId = 0;
function linkRow(l: VpnLink = { label: '', url: '' }): HTMLDivElement {
  const n = ++linkSeqId;
  const field = (id: string, label: string, value: string, attrs: Record<string, string>) => {
    const input = h('input', { id, class: 'text-field__input', placeholder: ' ', autocomplete: 'off', spellcheck: 'false', ...attrs });
    input.value = value;
    input.addEventListener('input', updateExtras);
    return h('div', { class: 'text-field text-field--dense' }, input, h('label', { class: 'text-field__label', for: id }, label));
  };
  const remove = h('button', { class: 'icon-button', type: 'button', 'aria-label': tr('Quitar a ligazón') }, svg(iconSvg('close')));
  const row = h(
    'div',
    { class: 'vpn-link-row' },
    h(
      'div',
      { class: 'vpn-link-row__fields' },
      field(`vpn-link-label-${n}`, tr('Texto'), l.label, { 'data-link': 'label' }),
      field(`vpn-link-url-${n}`, tr('Enderezo (https://…)'), l.url, { 'data-link': 'url', type: 'url', inputmode: 'url', autocapitalize: 'none' }),
    ),
    remove,
  );
  remove.addEventListener('click', () => {
    row.remove();
    updateExtras();
    linkAdd.focus();
  });
  return row;
}

function readExtras(): { notes: string; links: VpnLink[] } {
  const links = [...linksBox.querySelectorAll('.vpn-link-row')].map((row) => ({
    label: row.querySelector<HTMLInputElement>('[data-link=label]')!.value,
    url: row.querySelector<HTMLInputElement>('[data-link=url]')!.value,
  }));
  return { notes: notesInput.value, links };
}

function updateExtras(): void {
  const n = chars(notesInput.value);
  $('#mv-notes-count').textContent = `${n} / ${MAX_VPN_NOTES}`;
  linkAdd.disabled = linksBox.childElementCount >= MAX_VPN_LINKS;
  const checked = validateVpnExtras(readExtras());
  const unchanged = JSON.stringify(readExtras()) === savedExtras;
  extrasSave.disabled = unchanged || !checked.ok;
  extrasError.textContent = !checked.ok && !unchanged ? checked.error.message(lang) : '';
}

notesInput.addEventListener('input', updateExtras);
linkAdd.addEventListener('click', () => {
  const row = linkRow();
  linksBox.append(row);
  updateExtras();
  row.querySelector('input')!.focus();
});

extrasForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const u = current;
  if (!u || extrasSave.disabled) return;
  const body: AdminVpnExtrasRequest = readExtras();
  const checked = validateVpnExtras(body);
  if (!checked.ok) {
    extrasError.textContent = checked.error.message(lang);
    return;
  }
  extrasSave.disabled = true;
  const mine = ++vpnSeq;
  try {
    const res = await api<MyVpnResponse>('PATCH', vpnPath(u), checked.value);
    if (mine !== vpnSeq) return;
    renderVpn(res);
    onChange(u);
    toast(tr('Notas e ligazóns gardadas para {user}', { user: u.username }));
  } catch (err) {
    if (mine !== vpnSeq) return;
    extrasSave.disabled = false;
    if (err instanceof HttpError && err.status === 400) extrasError.textContent = err.message;
    else handleError(err);
  }
});

async function loadVpn(u: UserPublic): Promise<void> {
  const mine = ++vpnSeq;
  vpnError.textContent = '';
  vpnUpload.disabled = true;
  vpnDelete.hidden = true;
  extrasForm.hidden = true;
  $('#mv-name').textContent = tr('Cargando…');
  $('#mv-date').textContent = '';
  try {
    const res = await api<MyVpnResponse>('GET', vpnPath(u));
    if (mine === vpnSeq) renderVpn(res);
  } catch (err) {
    if (mine !== vpnSeq) return;
    $('#mv-name').textContent = tr('Non se puido cargar a VPN');
    handleError(err);
  }
}

vpnUpload.addEventListener('click', () => {
  vpnError.textContent = '';
  vpnFile.click();
});

vpnFile.addEventListener('change', async () => {
  const file = vpnFile.files?.[0];
  vpnFile.value = '';
  const u = current;
  if (!file || !u) return;
  vpnError.textContent = '';
  // Sin leer ficheros enormes: el límite real (8 KB de texto) lo comprueba validateVpnConfig.
  if (file.size > 64 * 1024) {
    vpnError.textContent = tr('O ficheiro supera os 8 KB: non parece un .conf de WireGuard.');
    return;
  }
  const body: AdminVpnRequest = { fileName: file.name, config: await file.text() };
  const checked = validateVpnConfig(body);
  if (!checked.ok) {
    vpnError.textContent = checked.error.message(lang);
    return;
  }
  vpnUpload.disabled = true;
  const mine = ++vpnSeq;
  try {
    const res = await api<MyVpnResponse>('PUT', vpnPath(u), body);
    if (mine !== vpnSeq) return;
    renderConf(res.vpn);
    onChange(u);
    toast(tr('VPN gardada para {user}', { user: u.username }));
  } catch (err) {
    if (mine !== vpnSeq) return;
    vpnUpload.disabled = false;
    if (err instanceof HttpError && err.status === 400) vpnError.textContent = err.message;
    else handleError(err);
  }
});

vpnDelete.addEventListener('click', async () => {
  const u = current;
  if (!u) return;
  const ok = await ask(
    tr('Eliminar a VPN?'),
    tr('{user} deixará de ter a súa configuración WireGuard en Colegas (as notas e ligazóns quedan). Avisarémoslle.', { user: u.username }),
    tr('Eliminar'),
  );
  if (!ok) return;
  vpnError.textContent = '';
  const mine = ++vpnSeq;
  try {
    await api<void>('DELETE', vpnPath(u));
    if (mine !== vpnSeq) return;
    renderConf(null);
    onChange(u);
    toast(tr('VPN eliminada'));
  } catch (err) {
    if (mine !== vpnSeq) return;
    // 404: xa non tiña (outro admin eliminouna).
    if (err instanceof HttpError && err.status === 404) renderConf(null);
    else handleError(err);
  }
});
