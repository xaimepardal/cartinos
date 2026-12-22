import { addMonths, comparePeriods, formatCents, formatPercent, parseEuros, periodRange, type MeResponse, type Period } from '@colegas/shared';
import {
  freeMonths,
  lastDuePeriod,
  MAX_ADVANCE_MONTHS,
  planAdvance,
  priceAt,
  shareAmountCents,
  type AddChargesRequest,
  type AddChargesResponse,
  type AdvancePlan,
  type AdvanceRequest,
  type AdvanceResponse,
  type RefundResponse,
  type Charge,
  type ChargeResponse,
  type PayAllResponse,
  type ProductDetail,
  type ShareDetail,
  type UpdateChargeRequest,
} from '@colegas/shared/subs';
import { initPurgeDialog, purgeProduct, unarchiveProduct } from './archived.ts';
import { iconSvg } from '../../core/lib/icons.ts';
import { pendingInviteItem } from '../../core/lib/invitations.ts';
import { flagButton, flagPerson, initReports } from '../../core/lib/moderation.ts';
import {
  $,
  api,
  confirmDialog,
  currentPeriod,
  h,
  handleError,
  HttpError,
  hundredthsToInput,
  loadMe,
  monthLabel,
  monthName,
  monthsText,
  parseServerDate,
  relativeTime,
  setFieldError,
  svg,
  toast,
  userAvatar,
} from '../../core/lib/ui.ts';
import { productThumb } from './products.ts';
import { renderMembers } from './product-members.ts';
import { loadVpn } from './product-vpn.ts';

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
  renderAll();
  await loadVpn(id);
  $('#product').hidden = false;
  if (location.hash === '#vpn') $('#vpn').scrollIntoView();
}

function renderAll(): void {
  renderHeader();
  renderShares();
  renderMembers(product, me.user.id, canManage(), (p) => {
    product = p;
    renderAll();
  });
  renderPrices();
}

/** Relee el detalle tras una acción que cambia cargos o estado. */
async function reload(): Promise<void> {
  try {
    product = await api<ProductDetail>('GET', `/products/${id}`);
    renderAll();
  } catch (err) {
    handleError(err);
  }
}

function notFound(): void {
  $('#loading').hidden = true;
  $('#not-found').hidden = false;
}

function renderHeader(): void {
  const p = product;
  document.title = `${p.name} · Colegas`;
  $('#p-thumb').replaceChildren(productThumb(p, 'avatar--lg'));
  $('#p-name').textContent = p.name;
  $('#p-price').textContent = `${formatCents(p.monthlyCostCents)} ao mes${p.archived ? ' · Arquivado' : ''}`;
  $('#p-billing').textContent = `Págase o día ${p.billingDay}`;
  const mine = p.owner.id === me.user.id;
  $('#p-owner').textContent =
    mine && p.ownerPartCents !== null
      ? `A túa parte: ${formatCents(p.ownerPartCents)}`
      : `De ${p.owner.username}${p.ownerPartCents !== null ? ` · a súa parte: ${formatCents(p.ownerPartCents)}` : ''}`;
  $('#admin-view').hidden = !canManage() || mine;
  if (!mine && p.shares.some((s) => s.user.id === me.user.id)) {
    $('#p-report').replaceChildren(flagButton({ type: 'product', id: p.id, name: p.name, person: p.owner }));
  }

  $('#owner-actions').hidden = !canManage();
  if (canManage()) {
    $<HTMLAnchorElement>('#edit-link').href = `/product/edit?id=${p.id}`;
    $('#archive-btn').hidden = p.archived;
    $('#edit-link').hidden = p.archived;
    $('#unarchive-btn').hidden = !p.archived;
    $('#purge-btn').hidden = !p.archived;
  }
  $('#shares-title').textContent = canManage() ? 'Meses pendentes por persoa' : 'Os teus meses pendentes';
}

function renderShares(): void {
  const container = $('#shares');
  container.replaceChildren(...product.shares.map(shareCard));
  $('#no-shares').hidden = product.shares.length + product.invited.length > 0 || !canManage();
  $('#invited-block').hidden = product.invited.length === 0;
  $('#invited-list').replaceChildren(...product.invited.map((i) => pendingInviteItem(i, reload, `Pendente de aceptar · ${formatCents(i.monthlyCents)}/mes`)));
}

/** El propietario o un admin (reglas 19 y 36). La API ya debería marcar isOwner para admins; isAdmin es el respaldo. */
const canManage = (): boolean => product.isOwner || me.isAdmin;

/** Corregir importes y añadir meses: propietario/admin y producto no archivado (409 archived). */
const canEditAmounts = (): boolean => canManage() && !product.archived;

/** Condonado (regla 23): llega en `paid` con importe 0 y sin pago. No es deuda ni se desmarca. */
const isWaived = (c: Charge): boolean => c.amountCents === 0 && c.paidAt === null;

function editAmountButton(s: ShareDetail, c: Charge): HTMLButtonElement {
  const label = monthLabel(c.period);
  const btn = h('button', { class: 'icon-button', type: 'button', 'aria-label': `Editar o importe de ${label}`, title: 'Editar o importe' }, svg(iconSvg('edit')));
  btn.addEventListener('click', () => void openEditCharge(s, c));
  return btn;
}

/** Pendientes que cuentan como deuda (los condonados, importe 0, no; regla 28). */
const owing = (s: ShareDetail): Charge[] => s.unpaid.filter((c) => c.amountCents > c.paidCents);

/** Lo que falta por pagar de un cargo (regla 31: puede estar pagado en parte). */
const due = (c: Charge): number => c.amountCents - c.paidCents;

/** Pagar por adelantado: el deudor, el propietario o un admin, con la share activa y el producto sin archivar. */
const canAdvance = (s: ShareDetail): boolean => s.active && !product.archived && (s.user.id === me.user.id || canManage());

/** Pagado solo con saldo a favor: nadie lo marcó (regla 31). */
const byCredit = (c: Charge): boolean => c.paidBy === null && c.fromCreditCents > 0 && c.fromCreditCents >= c.paidCents;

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
      h('span', { class: 'list-item__headline' }, isMe ? `${s.user.username} (ti)` : s.user.username),
      h('span', { class: 'list-item__supporting' }, part),
    ),
  );
  const items: (HTMLElement | null)[] = [header];

  if (product.isAdmin && s.active && s.user.id !== me.user.id) header.append(flagPerson(s.user));
  if (s.unpaid.length === 0) {
    header.append(h('span', { class: 'chip chip--plain chip--success' }, svg(iconSvg('check')), 'Ao día'));
  } else {
    const payAll = h('button', { class: 'btn btn--text', type: 'button' }, svg(iconSvg('doneAll')), 'Marcar todo');
    payAll.addEventListener('click', () => void payAllShare(s));
    header.append(h('span', { class: 'share-header__trailing' }, h('span', { class: 'amount-owe' }, formatCents(s.unpaidCents)), payAll));
    items.push(debtSince(s, isMe), ...unpaidRows(s));
  }
  items.push(aheadInfo(s), creditInfo(s, isMe));

  const actions: HTMLButtonElement[] = [];
  if (canAdvance(s)) {
    const adv = h('button', { class: 'btn btn--tonal', type: 'button' }, svg(iconSvg('savings')), 'Pagar por adiantado');
    adv.addEventListener('click', () => openAdvance(s));
    actions.push(adv);
  }
  if (canEditAmounts()) {
    const add = h('button', { class: 'btn btn--text', type: 'button' }, svg(iconSvg('history')), 'Engadir meses anteriores');
    add.addEventListener('click', () => void openAddCharges(s));
    actions.push(add);
  }
  if (actions.length > 0) items.push(h('li', { class: 'share-actions' }, ...actions));
  items.push(aheadSection(s), paidSection(s));
  return h('ul', { class: 'list', 'aria-label': isMe ? 'Os teus meses' : `Meses de ${s.user.username}` }, ...items);
}

/** "No paga desde marzo 2026 · 9 meses · 36,00 €" (regla 28). */
function debtSince(s: ShareDetail, isMe: boolean): HTMLLIElement | null {
  const charges = owing(s);
  // Del estado local (más antiguo primero): tras marcar o desmarcar sin recargar, unpaidSince del servidor queda obsoleto.
  const since = charges[0]?.period ?? s.unpaidSince;
  if (!since || charges.length === 0) return null;
  return h(
    'li',
    { class: 'debt-since' },
    `${isMe ? 'Non pagas' : 'Non paga'} dende ${monthLabel(since)} · ${monthsText(charges.length)} · `,
    h('span', { class: 'amount-owe' }, formatCents(s.unpaidCents)),
  );
}

/** Meses pendientes agrupados por año, con encabezado por año. */
function unpaidRows(s: ShareDetail): HTMLLIElement[] {
  const out: HTMLLIElement[] = [];
  let year = '';
  for (const c of s.unpaid) {
    const y = c.period.slice(0, 4);
    if (y !== year) {
      year = y;
      out.push(h('li', { class: 'year-heading', role: 'presentation' }, h('span', { 'aria-hidden': 'true' }, y)));
    }
    out.push(chargeRow(s, c));
  }
  return out;
}

function chargeRow(s: ShareDetail, c: Charge): HTMLLIElement {
  const label = monthLabel(c.period);
  const box = h('input', { type: 'checkbox', class: 'checkbox', 'aria-label': `Marcar ${label} como pagado` });
  box.addEventListener('change', () => void payCharge(s, c.id));
  const amount =
    c.amountCents === 0
      ? h('span', { class: 'chip chip--plain chip--small' }, 'Condonado')
      : h('span', { class: 'list-item__trailing' }, formatCents(due(c)));
  // Regla 31: mes adelantado cuyo precio subió (diferencia ya vencida) o cubierto en parte con saldo a favor.
  const manual = c.paidCents - c.fromCreditCents;
  const partial = c.paidCents === 0 ? null
    : manual > 0 ? `Diferenza por cambio de prezo: +${formatCents(due(c))} (pagado ${formatCents(c.paidCents)} de ${formatCents(c.amountCents)})`
    : `${formatCents(c.fromCreditCents)} cubertos co saldo a favor`;
  let edit: HTMLButtonElement | null = null;
  if (canEditAmounts()) edit = editAmountButton(s, c);
  return h(
    'li',
    { class: 'charge-row' },
    h(
      'label',
      { class: 'list-item charge-row__main' },
      box,
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline charge-row__month' }, monthName(c.period)),
        partial && h('span', { class: 'list-item__supporting' }, partial),
      ),
      amount,
    ),
    edit,
  );
}

/** "Pagado ata xuño de 2027 · 6 meses · 24,00 €" y la diferencia pendiente de ajuste (regla 31); null si no hay adelantos. */
function aheadInfo(s: ShareDetail): HTMLLIElement | null {
  const last = s.ahead.at(-1);
  if (!last) return null;
  return h(
    'li',
    { class: 'ahead-info' },
    h('span', null, `Pagado ata ${monthLabel(last.period)} · ${monthsText(s.ahead.length)} · ${formatCents(s.aheadCents)}`),
    s.adjustCents > 0
      ? h('span', { class: 'ahead-info__adjust' }, `Diferenza por cambio de prezo: +${formatCents(s.adjustCents)}, pendente de axuste (conta como débeda ao chegar o seu día de pago)`)
      : null,
  );
}

/** Saldo a favor o "a devolver" (regla 31); el propietario o el admin pueden marcarlo como devuelto. */
function creditInfo(s: ShareDetail, isMe: boolean): HTMLLIElement | null {
  if (s.creditCents <= 0) return null;
  const label = s.creditToRefund ? 'A devolver' : 'A favor';
  const help = s.creditToRefund
    ? (isMe ? 'Pagaches por adiantado meses que xa non se cobrarán.' : 'Pagou por adiantado meses que xa non se cobrarán.')
    : 'Cobre automaticamente o próximo pendente.';
  let refund: HTMLButtonElement | null = null;
  if (canManage()) {
    refund = h('button', { class: 'btn btn--text', type: 'button' }, svg(iconSvg('check')), 'Marcar como devolto');
    refund.addEventListener('click', () => void refundShare(s));
  }
  return h(
    'li',
    { class: 'credit-info' },
    h('span', { class: 'chip chip--plain chip--small chip--info' }, `${label}: ${formatCents(s.creditCents)}`),
    h('span', { class: 'credit-info__help' }, help),
    refund,
  );
}

/** Meses futuros pagados por adelantado, con su diferencia pendiente y desmarcar (regla 31). */
function aheadSection(s: ShareDetail): HTMLLIElement | null {
  if (s.ahead.length === 0) return null;
  const rows = s.ahead.map((c) => {
    let unpay: HTMLButtonElement | null = null;
    if (c.canUnpay) {
      unpay = h('button', { class: 'btn btn--text', type: 'button', 'aria-label': `Desmarcar ${monthLabel(c.period)}` }, svg(iconSvg('undo')), 'Desmarcar');
      unpay.addEventListener('click', () => void unpayAhead(s, c));
    }
    const diff = due(c);
    const who = c.paidBy === null ? null : c.paidBy.id === me.user.id ? 'ti' : c.paidBy.username;
    return h(
      'li',
      { class: 'list-item paid-item' },
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, monthLabel(c.period)),
        diff > 0 ? h('span', { class: 'list-item__supporting' }, `Diferenza por cambio de prezo: +${formatCents(diff)} (pendente de axuste)`) : null,
        who ? h('span', { class: 'list-item__supporting' }, `Marcado por ${who}`) : null,
      ),
      h('span', { class: 'list-item__trailing' }, formatCents(c.paidCents)),
      unpay,
    );
  });
  const key = -s.id;
  const details = h(
    'details',
    { class: 'paid-history', open: openPaid.has(key) },
    h('summary', null, svg(iconSvg('chevronRight')), `Pagados por adiantado (${s.ahead.length})`),
    h('ul', { class: 'paid-history__list', 'aria-label': `Pagados por adiantado de ${s.user.username}` }, ...rows),
  );
  details.addEventListener('toggle', () => (details.open ? openPaid.add(key) : openPaid.delete(key)));
  return h('li', null, details);
}

/** Sección plegable con los últimos pagados de la share (regla 8); null si no hay ninguno. */
function paidSection(s: ShareDetail): HTMLLIElement | null {
  if (s.paid.length === 0) return null;
  const rows = s.paid.map((c) => {
    if (isWaived(c)) {
      return h(
        'li',
        { class: 'list-item paid-item' },
        h(
          'span',
          { class: 'list-item__content' },
          h('span', { class: 'list-item__headline' }, monthLabel(c.period)),
          h('span', { class: 'list-item__supporting' }, 'Non conta como débeda'),
        ),
        h('span', { class: 'chip chip--plain chip--small' }, 'Condonado'),
        canEditAmounts() ? editAmountButton(s, c) : null,
      );
    }
    const who = c.paidBy === null ? null : c.paidBy.id === me.user.id ? 'ti' : c.paidBy.username;
    const when = c.paidAt === null ? null : relativeTime(parseServerDate(c.paidAt));
    const detail = [byCredit(c) ? 'Pagado co saldo a favor' : who && `Marcado por ${who}`, when].filter(Boolean).join(' · ');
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
const sumCents = (cs: Charge[]) => cs.reduce((sum, c) => sum + due(c), 0);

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
  return names.length === 2 ? `${names[0]} e ${names[1]}` : (names[0] ?? '');
}

async function unpayCharge(s: ShareDetail, charge: Charge): Promise<void> {
  const who = unpayRecipients(s);
  const month = monthLabel(charge.period);
  $('#unpay-body').textContent = `${month.charAt(0).toUpperCase()}${month.slice(1)} (${formatCents(charge.paidCents - charge.fromCreditCents)}) volverá contar como pendente`
    + (who ? ` e avisarase a ${who}.` : '.');
  if (!(await confirmDialog($<HTMLDialogElement>('#unpay-dialog')))) return;
  return optimistic(
    s,
    () => {
      s.paid = s.paid.filter((c) => c.id !== charge.id);
      s.unpaid = [...s.unpaid, { ...charge, paidAt: null, paidBy: null, canUnpay: false, paidCents: charge.fromCreditCents }]
        .sort((a, b) => a.period.localeCompare(b.period));
    },
    () => api<ChargeResponse>('POST', `/charges/${charge.id}/unpay`),
    `${monthLabel(charge.period)} volve estar pendente`,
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

/** Regla 31: desmarcar un mes adelantado lo borra (y lo que cubrió el saldo vuelve a él). */
async function unpayAhead(s: ShareDetail, charge: Charge): Promise<void> {
  const who = unpayRecipients(s);
  const month = monthLabel(charge.period);
  const back = charge.fromCreditCents > 0 ? ` ${formatCents(charge.fromCreditCents)} volven ao saldo a favor.` : '';
  $('#unpay-body').textContent = `${month.charAt(0).toUpperCase()}${month.slice(1)} deixará de estar pagado por adiantado.${back}`
    + (who ? ` Avisarase a ${who}.` : '');
  if (!(await confirmDialog($<HTMLDialogElement>('#unpay-dialog')))) return;
  try {
    await api<ChargeResponse>('POST', `/charges/${charge.id}/unpay`);
    toast(`${month.charAt(0).toUpperCase()}${month.slice(1)} xa non está pagado`);
    await reload();
  } catch (err) {
    handleError(err);
  }
}

async function refundShare(s: ShareDetail): Promise<void> {
  const who = s.user.id === me.user.id ? 'ti' : s.user.username;
  $('#refund-body').textContent = `Confirmas que se lle devolveron ${formatCents(s.creditCents)} a ${who}? O seu saldo a favor neste produto quedará a 0`
    + (s.user.id === me.user.id ? '.' : ' e avisaráselle.');
  if (!(await confirmDialog($<HTMLDialogElement>('#refund-dialog')))) return;
  try {
    const r = await api<RefundResponse>('POST', `/shares/${s.id}/refund`);
    toast(`Devolto: ${formatCents(r.refundedCents)}`);
    await reload();
  } catch (err) {
    handleError(err);
  }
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

$('#unarchive-btn').addEventListener('click', async () => {
  const detail = await unarchiveProduct(product);
  if (!detail) return;
  product = detail;
  renderAll();
});

$('#purge-btn').addEventListener('click', async () => {
  if (await purgeProduct(product)) location.href = '/';
});
initPurgeDialog();
initReports();

// ---- Historial de precios (regla 25) ----

function renderPrices(): void {
  const prices = product.prices ?? [];
  $('#prices-section').hidden = prices.length === 0;
  const now = currentPeriod();
  // Tramo vigente: el último que empieza en o antes del mes en curso.
  const current = prices.filter((p) => comparePeriods(p.from, now) <= 0).at(-1);
  const rows = [...prices].reverse().map((p) => {
    const future = comparePeriods(p.from, now) > 0;
    const chip = future
      ? h('span', { class: 'chip chip--plain chip--small chip--success' }, 'Programado')
      : p === current
        ? h('span', { class: 'chip chip--plain chip--small' }, 'Vixente')
        : null;
    return h(
      'li',
      { class: `list-item price-item${!future && p !== current ? ' list-item--settled' : ''}` },
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__title-row' }, h('span', { class: 'list-item__headline' }, `Dende ${monthLabel(p.from)}`), chip),
      ),
      h('span', { class: 'price-item__amount' }, `${formatCents(p.monthlyCostCents)}/mes`),
    );
  });
  $('#prices').replaceChildren(...rows);
}

// ---- Meses anteriores (regla 23) ----

const MAX_BACK_MONTHS = 36;
const YEARS_BACK = 10;
const addDialog = $<HTMLDialogElement>('#add-charges-dialog');
const addForm = $<HTMLFormElement>('#add-charges-form');
const fromMonth = $<HTMLSelectElement>('#from-month');
const fromYear = $<HTMLSelectElement>('#from-year');
const toMonth = $<HTMLSelectElement>('#to-month');
const toYear = $<HTMLSelectElement>('#to-year');
const addAmount = $<HTMLInputElement>('#add-amount');
const addSummary = $('#add-charges-summary');
const addOk = $<HTMLButtonElement>('#add-charges-ok');
let addShare: ShareDetail | null = null;

{
  const months = Array.from({ length: 12 }, (_, i) => {
    const m = String(i + 1).padStart(2, '0');
    const name = monthName(`2000-${m}`);
    return h('option', { value: m }, name.charAt(0).toUpperCase() + name.slice(1));
  });
  fromMonth.replaceChildren(...months.map((o) => o.cloneNode(true)));
  toMonth.replaceChildren(...months);
  const y = Number(currentPeriod().slice(0, 4));
  const years = Array.from({ length: YEARS_BACK }, (_, i) => h('option', { value: String(y - i) }, String(y - i)));
  fromYear.replaceChildren(...years.map((o) => o.cloneNode(true)));
  toYear.replaceChildren(...years);
}

const readPeriod = (m: HTMLSelectElement, y: HTMLSelectElement): Period => `${y.value}-${m.value}`;
function setPeriod(m: HTMLSelectElement, y: HTMLSelectElement, p: Period): void {
  y.value = p.slice(0, 4);
  m.value = p.slice(5, 7);
  // Fuera del rango de años del select: el más antiguo disponible.
  if (y.value !== p.slice(0, 4)) y.selectedIndex = y.options.length - 1;
}

/** Valida el diálogo y pinta "Se crearán N meses (total X)". */
function updateAddSummary(): { from: Period; to: Period; amountCents: number } | null {
  const s = addShare;
  if (!s) return null;
  const from = readPeriod(fromMonth, fromYear);
  const to = readPeriod(toMonth, toYear);
  const amount = parseEuros(addAmount.value);
  setFieldError(addAmount, addAmount.value && (amount === null || amount === 0) ? 'Importe non válido (p. ex. 4,99).' : null);
  let error: string | null = null;
  const n = comparePeriods(to, from) + 1;
  if (comparePeriods(to, currentPeriod()) > 0) error = 'Non se poden engadir meses futuros.';
  else if (n < 1) error = '«Dende» ten que ser anterior ou igual a «Ata».';
  else if (n > MAX_BACK_MONTHS) error = `Como moito ${MAX_BACK_MONTHS} meses dunha vez (escolliches ${n}).`;
  addSummary.classList.toggle('summary--error', error !== null);
  if (error) {
    addSummary.textContent = error;
    addOk.disabled = true;
    return null;
  }
  // Los que ya sé que tienen cargo (pendientes o últimos pagados) se omitirán; el servidor tiene la última palabra.
  const known = new Set([...s.unpaid, ...s.paid].map((c) => c.period));
  const existing = periodRange(from, to).filter((p) => known.has(p)).length;
  const created = n - existing;
  const total = amount ? formatCents(amount * created) : '–';
  addSummary.textContent =
    `${created === 1 ? 'Crearase' : 'Crearanse'} ${monthsText(created)} (total ${total}).` + (existing ? ` ${existing === 1 ? 'Un xa ten cargo e omitirase' : `${existing} xa teñen cargo e omitiranse`}.` : '');
  const ok = amount !== null && amount > 0 && created > 0;
  addOk.disabled = !ok;
  return ok ? { from, to, amountCents: amount } : null;
}

for (const el of [fromMonth, fromYear, toMonth, toYear]) el.addEventListener('change', () => void updateAddSummary());
addAmount.addEventListener('input', () => void updateAddSummary());
$('#add-charges-cancel').addEventListener('click', () => addDialog.close());

function openAddCharges(s: ShareDetail): void {
  addShare = s;
  const now = currentPeriod();
  const periods = [...s.unpaid, ...s.paid].map((c) => c.period).sort(comparePeriods);
  // Por defecto, el mes justo antes del cargo más antiguo conocido (o el anterior al actual).
  let to = periods[0] ? addMonths(periods[0], -1) : addMonths(now, -1);
  if (comparePeriods(to, now) > 0) to = now;
  setPeriod(toMonth, toYear, to);
  setPeriod(fromMonth, fromYear, to);
  addAmount.value = hundredthsToInput(s.monthlyCents);
  $('#add-charges-intro').textContent =
    `Dá de alta meses sen pagar de ${s.user.id === me.user.id ? 'ti' : s.user.username}: anteriores á alta no produto ou que falten. Nunca meses futuros; os que xa existan omítense.`;
  updateAddSummary();
  addDialog.showModal();
  fromMonth.focus();
}

addForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const s = addShare;
  const req = updateAddSummary();
  if (!s || !req) return;
  addOk.disabled = true;
  try {
    const res = await api<AddChargesResponse>('POST', `/shares/${s.id}/charges`, req satisfies AddChargesRequest);
    addDialog.close();
    const created = res.created.length;
    const skipped = res.skipped.length;
    toast(
      (created ? `${created === 1 ? 'Creado 1 mes' : `Creados ${created} meses`}` : 'Non se creou ningún mes') +
        (skipped ? ` · ${skipped === 1 ? 'omitido 1 que xa existía' : `omitidos ${skipped} que xa existían`}` : ''),
    );
    await reload();
  } catch (err) {
    addOk.disabled = false;
    if (err instanceof HttpError && err.code === 'archived') {
      addDialog.close();
      toast('O produto está arquivado: non se poden engadir meses');
      await reload();
    } else if (err instanceof HttpError && err.code === 'invalid_period') {
      addSummary.textContent = err.message;
      addSummary.classList.add('summary--error');
    } else handleError(err);
  }
});

// ---- Corregir importe (regla 23) ----

const editDialog = $<HTMLDialogElement>('#edit-charge-dialog');
const editAmount = $<HTMLInputElement>('#edit-amount');
const editOk = $<HTMLButtonElement>('#edit-charge-ok');
let editTarget: { s: ShareDetail; c: Charge } | null = null;

const editValue = (): number | null => parseEuros(editAmount.value);
editAmount.addEventListener('input', () => {
  const v = editValue();
  setFieldError(editAmount, editAmount.value && v === null ? 'Importe non válido (p. ex. 4,99 ou 0).' : null);
  editOk.disabled = v === null;
  editOk.textContent = v === 0 ? 'Condonar' : 'Gardar';
});
$('#edit-charge-cancel').addEventListener('click', () => editDialog.close());

function openEditCharge(s: ShareDetail, c: Charge): void {
  editTarget = { s, c };
  $('#edit-charge-intro').textContent = `${monthLabel(c.period).replace(/^./, (x) => x.toUpperCase())} · ${s.user.id === me.user.id ? 'o teu cargo' : `cargo de ${s.user.username}`}. ${isWaived(c) ? 'Está condonado: cun importe maior que 0 volve quedar pendente' : 'Só cambia este mes'}. Avisaráselle.`;
  editAmount.value = hundredthsToInput(c.amountCents);
  setFieldError(editAmount, null);
  editOk.disabled = false;
  editOk.textContent = c.amountCents === 0 ? 'Condonar' : 'Gardar';
  editDialog.showModal();
  editAmount.select();
}

$('#edit-charge-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = editValue();
  if (!editTarget || v === null) return;
  const { c } = editTarget;
  editOk.disabled = true;
  try {
    await api<ChargeResponse>('PATCH', `/charges/${c.id}`, { amountCents: v } satisfies UpdateChargeRequest);
    editDialog.close();
    toast(v === 0 ? `${monthLabel(c.period)} condonado` : `${monthLabel(c.period)}: agora ${formatCents(v)}`);
    await reload();
  } catch (err) {
    editOk.disabled = false;
    if (err instanceof HttpError && err.code === 'archived') {
      editDialog.close();
      toast('O produto está arquivado: non se poden cambiar importes');
      await reload();
    } else if (err instanceof HttpError && err.code === 'already_paid') {
      editDialog.close();
      toast('Ese mes xa está marcado como pagado: desmárcao antes de cambiar o importe');
      await reload();
    } else if (err instanceof HttpError && err.status === 400) setFieldError(editAmount, err.message);
    else handleError(err);
  }
});

void init();

// ---- Pagar por adelantado (regla 31) ----

const advDialog = $<HTMLDialogElement>('#advance-dialog');
const advForm = $<HTMLFormElement>('#advance-form');
const advTo = $<HTMLSelectElement>('#advance-to');
const advAmount = $<HTMLInputElement>('#advance-amount');
const advPreview = $('#advance-preview');
const advOk = $<HTMLButtonElement>('#advance-ok');
let advShare: ShareDetail | null = null;

const radioValue = (name: string): string => advForm.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? '';

/** Estado de la share para planAdvance (el mismo cálculo que hace el servidor). */
function advanceState(s: ShareDetail) {
  const current = lastDuePeriod(new Date(), product.billingDay);
  return {
    current,
    start: addMonths(current, 1),
    debts: owing(s).map((c) => ({ id: c.id, period: c.period, cents: due(c) })),
    taken: s.ahead.map((c) => c.period),
    monthly: (p: Period) => shareAmountCents(priceAt(product.prices, p), s.kind, s.value),
  };
}

/** Petición según el modo elegido, o null si falta algo (p. ej. importe no válido). */
function advanceRequest(): AdvanceRequest | null {
  if (radioValue('advance-mode') === 'amount') {
    const cents = parseEuros(advAmount.value);
    setFieldError(advAmount, advAmount.value && (cents === null || cents === 0) ? 'Importe non válido (p. ex. 25 ou 12,50).' : null);
    return cents ? { amountCents: cents } : null;
  }
  const n = radioValue('advance-n');
  if (n === 'to') return advTo.value ? { to: advTo.value } : null;
  return { months: Number(n) };
}

const until = (plan: AdvancePlan) => monthLabel(plan.months.at(-1)!.period);

/** "Cubre: débeda de 2 meses + 3 meses ata marzo de 2027 · A favor: 1,50 €". */
function previewText(plan: AdvancePlan, debts: number): string {
  const parts: string[] = [];
  if (plan.debtIds.length > 0) parts.push(`débeda de ${monthsText(plan.debtIds.length)} (${formatCents(plan.debtCents)})`);
  if (plan.months.length > 0) parts.push(`${monthsText(plan.months.length)} ata ${until(plan)} (${formatCents(plan.monthsCents)})`);
  let text = parts.length > 0 ? `Cubre: ${parts.join(' + ')}` : '';
  if (plan.creditCents > 0) {
    const rest = plan.debtIds.length < debts ? ' (cobre parte da débeda que queda)' : '';
    text += `${text ? ' · ' : ''}A favor: ${formatCents(plan.creditCents)}${rest}`;
  }
  return `${text}.`;
}

function updateAdvance(): AdvanceRequest | null {
  const s = advShare;
  if (!s) return null;
  const amountMode = radioValue('advance-mode') === 'amount';
  $('#advance-months').hidden = amountMode;
  $('#advance-amount-field').hidden = !amountMode;
  $('#advance-to-field').hidden = amountMode || radioValue('advance-n') !== 'to';
  const state = advanceState(s);
  const req = advanceRequest();
  const plan = req && planAdvance(state, req);
  advPreview.classList.toggle('summary--error', false);
  if (!req) {
    advPreview.textContent = amountMode ? 'Escribe o importe que se pagou.' : '';
  } else if (!plan) {
    advPreview.textContent = `Xa están pagados todos os meses ata ${monthLabel(addMonths(state.current, MAX_ADVANCE_MONTHS))}.`;
    advPreview.classList.add('summary--error');
  } else {
    advPreview.textContent = previewText(plan, state.debts.length);
  }
  const total = req && 'amountCents' in req ? req.amountCents : plan?.monthsCents ?? 0;
  advOk.disabled = !plan;
  advOk.textContent = plan ? `Rexistrar ${formatCents(total)}` : 'Rexistrar';
  return plan ? req : null;
}

for (const el of advForm.querySelectorAll('input[type=radio]')) el.addEventListener('change', () => void updateAdvance());
advTo.addEventListener('change', () => void updateAdvance());
advAmount.addEventListener('input', () => void updateAdvance());
$('#advance-cancel').addEventListener('click', () => advDialog.close());

function openAdvance(s: ShareDetail): void {
  advShare = s;
  const state = advanceState(s);
  const free = freeMonths(state);
  advTo.replaceChildren(...free.map((p) => {
    const label = monthLabel(p);
    return h('option', { value: p }, label.charAt(0).toUpperCase() + label.slice(1));
  }));
  advTo.selectedIndex = Math.min(free.length - 1, 2);
  advAmount.value = '';
  setFieldError(advAmount, null);
  const whose = s.user.id === me.user.id ? 'teu' : `de ${s.user.username}`;
  $('#advance-intro').textContent = `Rexistra un pagamento ${whose} de meses seguintes (como moito ${MAX_ADVANCE_MONTHS} despois do mes en curso) ou dun importe. ` +
    `A parte mensual é ${formatCents(s.monthlyCents)}${s.unpaidCents > 0 ? `; débense ${formatCents(s.unpaidCents)}` : ''}.`;
  updateAdvance();
  advDialog.showModal();
  advForm.querySelector<HTMLInputElement>('input[name="advance-mode"]:checked')?.focus();
}

advForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const s = advShare;
  const req = updateAdvance();
  if (!s || !req) return;
  advOk.disabled = true;
  try {
    const r = await api<AdvanceResponse>('POST', `/shares/${s.id}/advance`, req satisfies AdvanceRequest);
    advDialog.close();
    const parts = [
      r.debtPeriods.length > 0 ? `débeda de ${monthsText(r.debtPeriods.length)}` : '',
      r.months.length > 0 ? `pagado ata ${monthLabel(r.months.at(-1)!)}` : '',
      r.creditCents > 0 ? `a favor ${formatCents(r.creditCents)}` : '',
    ].filter(Boolean);
    toast(`Rexistrado: ${parts.join(' · ')}`);
    await reload();
  } catch (err) {
    advOk.disabled = false;
    if (err instanceof HttpError && (err.code === 'conflict' || err.code === 'nothing_to_pay' || err.code === 'archived' || err.code === 'share_ended')) {
      advDialog.close();
      toast(err.message);
      await reload();
    } else if (err instanceof HttpError && err.status === 400) {
      advPreview.textContent = err.message;
      advPreview.classList.add('summary--error');
    } else handleError(err);
  }
});
