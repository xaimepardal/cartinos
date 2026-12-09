import {
  formatCents,
  formatPercent,
  type Charge,
  type ChargeResponse,
  type MeResponse,
  type PayAllResponse,
  type ProductDetail,
  type ShareDetail,
} from '@cartinos/shared';
import { iconSvg } from '../lib/icons.ts';
import {
  $,
  api,
  confirmDialog,
  h,
  handleError,
  HttpError,
  loadMe,
  monthLabel,
  parseServerDate,
  productThumb,
  relativeTime,
  svg,
  toast,
  userAvatar,
} from '../lib/ui.ts';

const id = Number(new URLSearchParams(location.search).get('id'));
let product: ProductDetail;
let me: MeResponse;
/** Shares con la sección "Pagados" desplegada (se conserva al re-renderizar). */
const openPaid = new Set<number>();
/** Como la API (regla 8): últimos 12 pagados por share. */
const PAID_SHOWN = 12;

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

  const paid = paidSection(s);
  if (s.unpaid.length === 0) {
    header.append(h('span', { class: 'chip chip--plain chip--success' }, svg(iconSvg('check')), 'Al día'));
    return h('ul', { class: 'list', 'aria-label': s.user.username }, header, paid);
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
  return h('ul', { class: 'list', 'aria-label': `Pendiente de ${s.user.username}` }, header, ...rows, paid);
}

/** Sección plegable con los últimos pagados de la share (regla 8); null si no hay ninguno. */
function paidSection(s: ShareDetail): HTMLLIElement | null {
  if (s.paid.length === 0) return null;
  const rows = s.paid.map((c) => {
    const who = c.paidBy === null ? null : c.paidBy.id === me.user.id ? 'ti' : c.paidBy.username;
    const when = c.paidAt === null ? null : relativeTime(parseServerDate(c.paidAt));
    const detail = [who && `Marcado por ${who}`, when].filter(Boolean).join(' · ');
    let unpay: HTMLButtonElement | null = null;
    if (c.canUnpay) {
      unpay = h('button', { class: 'btn btn--text', type: 'button', 'aria-label': `Desmarcar ${monthLabel(c.period)}` }, svg(iconSvg('undo')), 'Desmarcar');
      unpay.addEventListener('click', () => void unpayCharge(s, c));
    }
    return h(
      'li',
      { class: 'list-item paid-item' },
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, monthLabel(c.period)),
        detail && h('span', { class: 'list-item__supporting' }, detail),
      ),
      h('span', { class: 'list-item__trailing' }, formatCents(c.amountCents)),
      unpay,
    );
  });
  const label = s.paid.length >= PAID_SHOWN ? `Pagados (últimos ${PAID_SHOWN})` : `Pagados (${s.paid.length})`;
  const details = h(
    'details',
    { class: 'paid-history', open: openPaid.has(s.id) },
    h('summary', null, svg(iconSvg('chevronRight')), label),
    h('ul', { class: 'paid-history__list', 'aria-label': `Pagados de ${s.user.username}` }, ...rows),
  );
  details.addEventListener('toggle', () => (details.open ? openPaid.add(s.id) : openPaid.delete(s.id)));
  return h('li', null, details);
}

const byPeriodDesc = (a: Charge, b: Charge) => b.period.localeCompare(a.period);
const sumCents = (cs: Charge[]) => cs.reduce((sum, c) => sum + c.amountCents, 0);

/** Actualiza el estado local, re-renderiza y deshace si la petición falla. `done` aplica la respuesta. */
async function optimistic<T>(s: ShareDetail, mutate: () => void, request: () => Promise<T>, ok: string, done?: (r: T) => void): Promise<void> {
  const before = { unpaid: s.unpaid, paid: s.paid, unpaidCents: s.unpaidCents };
  mutate();
  s.unpaidCents = sumCents(s.unpaid);
  renderShares();
  try {
    const r = await request();
    done?.(r);
    renderShares();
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
    ({ charge: paid }) => (s.paid = [paid, ...s.paid.filter((c) => c.id !== paid.id)].sort(byPeriodDesc).slice(0, PAID_SHOWN)),
  );
}

function payAllShare(s: ShareDetail): Promise<void> {
  return optimistic(
    s,
    () => (s.unpaid = []),
    async () => {
      await api<PayAllResponse>('POST', `/shares/${s.id}/pay-all`);
      // La respuesta solo trae el nº de pagos: se relee el detalle para la lista de pagados.
      return api<ProductDetail>('GET', `/products/${id}`).catch(() => null);
    },
    'Todo marcado como pagado',
    (fresh) => {
      if (fresh) product = fresh;
    },
  );
}

/** A quién avisará el servidor (deudor y propietario, salvo yo). */
function unpayRecipients(s: ShareDetail): string {
  const names = [s.user, product.owner].filter((u) => u.id !== me.user.id).map((u) => u.username);
  return names.length === 2 ? `${names[0]} y ${names[1]}` : (names[0] ?? '');
}

async function unpayCharge(s: ShareDetail, charge: Charge): Promise<void> {
  const who = unpayRecipients(s);
  const month = monthLabel(charge.period);
  $('#unpay-body').textContent = `${month.charAt(0).toUpperCase()}${month.slice(1)} (${formatCents(charge.amountCents)}) se volverá a contar como pendiente`
    + (who ? ` y se avisará a ${who}.` : '.');
  if (!(await confirmDialog($<HTMLDialogElement>('#unpay-dialog')))) return;
  return optimistic(
    s,
    () => {
      s.paid = s.paid.filter((c) => c.id !== charge.id);
      s.unpaid = [...s.unpaid, { ...charge, paidAt: null, paidBy: null, canUnpay: false }].sort((a, b) => a.period.localeCompare(b.period));
    },
    () => api<ChargeResponse>('POST', `/charges/${charge.id}/unpay`),
    `${monthLabel(charge.period)} vuelve a estar pendiente`,
    ({ charge: c }) => {
      // Si entre medias otro lo volvió a marcar, el servidor lo devuelve pagado: se respeta.
      if (c.paidAt !== null) {
        s.unpaid = s.unpaid.filter((x) => x.id !== c.id);
        s.paid = [c, ...s.paid.filter((x) => x.id !== c.id)].sort(byPeriodDesc).slice(0, PAID_SHOWN);
        s.unpaidCents = sumCents(s.unpaid);
      }
    },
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
