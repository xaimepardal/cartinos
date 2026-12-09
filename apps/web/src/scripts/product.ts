import {
  formatCents,
  formatPercent,
  type ChargeResponse,
  type MeResponse,
  type PayAllResponse,
  type ProductDetail,
  type ShareDetail,
} from '@cartinos/shared';
import { iconSvg } from '../lib/icons.ts';
import { $, api, confirmDialog, h, handleError, HttpError, loadMe, monthLabel, productThumb, svg, toast, userAvatar } from '../lib/ui.ts';

const id = Number(new URLSearchParams(location.search).get('id'));
let product: ProductDetail;
let me: MeResponse;

async function init(): Promise<void> {
  if (!Number.isSafeInteger(id) || id <= 0) return notFound();
  try {
    [me, product] = await Promise.all([loadMe(), api<ProductDetail>('GET', `/products/${id}`)]);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return notFound();
    $('#loading').hidden = true;
    return handleError(err);
  }
  $('#loading').hidden = true;
  renderHeader();
  renderShares();
  $('#product').hidden = false;
}

function notFound(): void {
  $('#loading').hidden = true;
  $('#not-found').hidden = false;
}

function renderHeader(): void {
  const p = product;
  document.title = `${p.name} · Cartiños`;
  $('#p-thumb').replaceChildren(productThumb(p, 'avatar--lg'));
  $('#p-name').textContent = p.name;
  $('#p-price').textContent = `${formatCents(p.monthlyCostCents)} al mes${p.archived ? ' · Archivado' : ''}`;
  $('#p-billing').textContent = `Se paga el día ${p.billingDay}`;
  if (p.group) {
    const g = $<HTMLAnchorElement>('#p-group');
    g.textContent = `Grupo: ${p.group.name}`;
    g.href = `/group?id=${p.group.id}`;
    g.hidden = false;
  }
  const mine = p.owner.id === me.user.id;
  $('#p-owner').textContent =
    mine && p.ownerPartCents !== null
      ? `Tu parte: ${formatCents(p.ownerPartCents)}`
      : `De ${p.owner.username}${p.ownerPartCents !== null ? ` · su parte: ${formatCents(p.ownerPartCents)}` : ''}`;
  $('#admin-view').hidden = !(me.isAdmin && !mine);

  if (canManage()) {
    $('#owner-actions').hidden = false;
    $<HTMLAnchorElement>('#edit-link').href = `/product/edit?id=${p.id}`;
    $('#archive-btn').hidden = p.archived;
    $('#edit-link').hidden = p.archived;
  }
  $('#shares-title').textContent = canManage() ? 'Meses pendientes por persona' : 'Tus meses pendientes';
}

function renderShares(): void {
  const container = $('#shares');
  container.replaceChildren(...product.shares.map(shareCard));
  $('#no-shares').hidden = product.shares.length > 0 || !canManage();
}

/** El propietario o un admin (regla 19). La API ya debería marcar isOwner para admins; isAdmin es el respaldo. */
const canManage = (): boolean => product.isOwner || me.isAdmin;

function shareCard(s: ShareDetail): HTMLElement {
  const isMe = s.user.id === me.user.id;
  const part = `${formatCents(s.monthlyCents)}/mes${s.kind === 'percent' ? ` (${formatPercent(s.value)})` : ''}`;
  const header = h(
    'li',
    { class: 'share-header' },
    userAvatar(s.user),
    h(
      'span',
      { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, isMe ? `${s.user.username} (tú)` : s.user.username),
      h('span', { class: 'list-item__supporting' }, part),
    ),
  );

  if (s.unpaid.length === 0) {
    header.append(h('span', { class: 'chip chip--plain chip--success' }, svg(iconSvg('check')), 'Al día'));
    return h('ul', { class: 'list', 'aria-label': s.user.username }, header);
  }

  const payAll = h('button', { class: 'btn btn--text', type: 'button' }, svg(iconSvg('doneAll')), 'Marcar todo');
  payAll.addEventListener('click', () => void payAllShare(s));
  header.append(
    h('span', { class: 'stack', style: 'gap:0;align-items:flex-end' }, h('span', { class: 'amount-owe' }, formatCents(s.unpaidCents)), payAll),
  );

  const rows = s.unpaid.map((c) => {
    const box = h('input', { type: 'checkbox', class: 'checkbox' });
    box.addEventListener('change', () => void payCharge(s, c.id));
    return h(
      'li',
      null,
      h(
        'label',
        { class: 'list-item', style: 'cursor:pointer;padding-block:4px' },
        box,
        h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, monthLabel(c.period))),
        h('span', { class: 'list-item__trailing' }, formatCents(c.amountCents)),
      ),
    );
  });
  return h('ul', { class: 'list', 'aria-label': `Pendiente de ${s.user.username}` }, header, ...rows);
}

/** Actualiza el estado local, re-renderiza y deshace si la petición falla. */
async function optimistic(s: ShareDetail, mutate: () => void, request: () => Promise<unknown>, ok: string): Promise<void> {
  const before = { unpaid: s.unpaid, unpaidCents: s.unpaidCents };
  mutate();
  s.unpaidCents = s.unpaid.reduce((sum, c) => sum + c.amountCents, 0);
  renderShares();
  try {
    await request();
    toast(ok);
  } catch (err) {
    Object.assign(s, before);
    renderShares();
    handleError(err);
  }
}

function payCharge(s: ShareDetail, chargeId: number): Promise<void> {
  const charge = s.unpaid.find((c) => c.id === chargeId);
  return optimistic(
    s,
    () => (s.unpaid = s.unpaid.filter((c) => c.id !== chargeId)),
    () => api<ChargeResponse>('POST', `/charges/${chargeId}/pay`),
    charge ? `${monthLabel(charge.period)} marcado como pagado` : 'Marcado como pagado',
  );
}

function payAllShare(s: ShareDetail): Promise<void> {
  return optimistic(
    s,
    () => (s.unpaid = []),
    () => api<PayAllResponse>('POST', `/shares/${s.id}/pay-all`),
    'Todo marcado como pagado',
  );
}

$('#archive-btn').addEventListener('click', async () => {
  if (!(await confirmDialog($<HTMLDialogElement>('#archive-dialog')))) return;
  try {
    await api<void>('DELETE', `/products/${id}`);
    location.href = '/';
  } catch (err) {
    handleError(err);
  }
});

void init();
