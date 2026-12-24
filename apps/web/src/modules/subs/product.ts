import { addMonths, capitalize, comparePeriods, listJoin, parseEuros, periodRange, type MeResponse, type Period } from '@colegas/shared';
import {
  freeMonths,
  lastDuePeriod,
  MAX_ADVANCE_MONTHS,
  planAdvance,
  priceAt,
  scheduledPrices,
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
import { lang } from '../../core/lib/lang.ts';
import { flagButton, flagPerson, initReports } from '../../core/lib/moderation.ts';
import {
  $,
  api,
  confirmDialog,
  currentPeriod,
  formatCents,
  formatPercent,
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
import { inviteToProduct } from './product-link.ts';
import { renderMembers } from './product-members.ts';
import { loadVpn } from './product-vpn.ts';
import { tr } from './i18n.ts';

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
  $('#p-price').textContent = `${tr('{amount} ao mes', { amount: formatCents(p.monthlyCostCents) })}${p.archived ? ` · ${tr('Arquivado')}` : ''}`;
  $('#p-billing').textContent = tr('Págase o día {billingDay}', { billingDay: p.billingDay });
  const mine = p.owner.id === me.user.id;
  $('#p-owner').textContent =
    mine && p.ownerPartCents !== null
      ? `${tr('A túa parte')}: ${formatCents(p.ownerPartCents)}`
      : `${tr('De {user}', { user: p.owner.username })}${p.ownerPartCents !== null ? ` · ${tr('a súa parte: {part}', { part: formatCents(p.ownerPartCents) })}` : ''}`;
  $('#admin-view').hidden = !canManage() || mine;
  if (!mine && p.shares.some((s) => s.user.id === me.user.id)) {
    $('#p-report').replaceChildren(flagButton({ type: 'product', id: p.id, name: p.name, person: p.owner }));
  }

  $('#owner-actions').hidden = !canManage();
  if (canManage()) {
    $<HTMLAnchorElement>('#edit-link').href = `/product/edit?id=${p.id}`;
    $('#archive-btn').hidden = p.archived;
    $('#edit-link').hidden = p.archived;
    $('#invite-link').hidden = p.archived;
    $('#unarchive-btn').hidden = !p.archived;
    $('#purge-btn').hidden = !p.archived;
  }
  $('#shares-title').textContent = canManage() ? tr('Meses pendentes por persoa') : tr('Os teus meses pendentes');
}

$('#invite-link').addEventListener('click', () => inviteToProduct(product));

const perMonth = (cents: number): string => tr('{amount}/mes', { amount: formatCents(cents) });

function renderShares(): void {
  const container = $('#shares');
  container.replaceChildren(...product.shares.map(shareCard));
  $('#no-shares').hidden = product.shares.length + product.invited.length > 0 || !canManage();
  $('#invited-block').hidden = product.invited.length === 0;
  $('#invited-list').replaceChildren(...product.invited.map((i) => pendingInviteItem(i, reload, `${tr('Pendente de aceptar')} · ${perMonth(i.monthlyCents)}`)));
}

/** El propietario o un admin (reglas 19 y 36). La API ya debería marcar isOwner para admins; isAdmin es el respaldo. */
const canManage = (): boolean => product.isOwner || me.isAdmin;

/** Corregir importes y añadir meses: propietario/admin y producto no archivado (409 archived). */
const canEditAmounts = (): boolean => canManage() && !product.archived;

/** Condonado (regla 23): llega en `paid` con importe 0 y sin pago. No es deuda ni se desmarca. */
const isWaived = (c: Charge): boolean => c.amountCents === 0 && c.paidAt === null;

function editAmountButton(s: ShareDetail, c: Charge): HTMLButtonElement {
  const label = monthLabel(c.period);
  const btn = h('button', { class: 'icon-button', type: 'button', 'aria-label': tr('Editar o importe de {label}', { label }), title: tr('Editar o importe') }, svg(iconSvg('edit')));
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
  const part = `${perMonth(s.monthlyCents)}${s.kind === 'percent' ? ` (${formatPercent(s.value)})` : ''}`;
  const header = h(
    'li',
    { class: 'share-header' },
    userAvatar(s.user),
    h(
      'span',
      { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, isMe ? tr('{user} (ti)', { user: s.user.username }) : s.user.username),
      h('span', { class: 'list-item__supporting' }, part),
    ),
  );
  const items: (HTMLElement | null)[] = [header];

  if (product.isAdmin && s.active && s.user.id !== me.user.id) header.append(flagPerson(s.user));
  if (s.unpaid.length === 0) {
    header.append(h('span', { class: 'chip chip--plain chip--success' }, svg(iconSvg('check')), tr('Ao día')));
  } else {
    const payAll = h('button', { class: 'btn btn--text', type: 'button' }, svg(iconSvg('doneAll')), tr('Marcar todo'));
    payAll.addEventListener('click', () => void payAllShare(s));
    header.append(h('span', { class: 'share-header__trailing' }, h('span', { class: 'amount-owe' }, formatCents(s.unpaidCents)), payAll));
    items.push(debtSince(s, isMe), ...unpaidRows(s));
  }
  items.push(aheadInfo(s), creditInfo(s, isMe));

  const actions: HTMLButtonElement[] = [];
  if (canAdvance(s)) {
    const adv = h('button', { class: 'btn btn--tonal', type: 'button' }, svg(iconSvg('savings')), tr('Pagar por adiantado'));
    adv.addEventListener('click', () => openAdvance(s));
    actions.push(adv);
  }
  if (canEditAmounts()) {
    const add = h('button', { class: 'btn btn--text', type: 'button' }, svg(iconSvg('history')), tr('Engadir meses anteriores'));
    add.addEventListener('click', () => void openAddCharges(s));
    actions.push(add);
  }
  if (actions.length > 0) items.push(h('li', { class: 'share-actions' }, ...actions));
  items.push(aheadSection(s), paidSection(s));
  return h('ul', { class: 'list', 'aria-label': isMe ? tr('Os teus meses') : tr('Meses de {user}', { user: s.user.username }) }, ...items);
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
    `${isMe ? tr('Non pagas dende {month}', { month: monthLabel(since) }) : tr('Non paga dende {month}', { month: monthLabel(since) })} · ${monthsText(charges.length)} · `,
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

const priceDiff = (cents: number): string => tr('Diferenza por cambio de prezo: +{amount}', { amount: formatCents(cents) });

function chargeRow(s: ShareDetail, c: Charge): HTMLLIElement {
  const label = monthLabel(c.period);
  const box = h('input', { type: 'checkbox', class: 'checkbox', 'aria-label': tr('Marcar {label} como pagado', { label }) });
  box.addEventListener('change', () => void payCharge(s, c.id));
  const amount =
    c.amountCents === 0
      ? h('span', { class: 'chip chip--plain chip--small' }, tr('Condonado'))
      : h('span', { class: 'list-item__trailing' }, formatCents(due(c)));
  // Regla 31: mes adelantado cuyo precio subió (diferencia ya vencida) o cubierto en parte con saldo a favor.
  const manual = c.paidCents - c.fromCreditCents;
  const partial = c.paidCents === 0 ? null
    : manual > 0 ? `${priceDiff(due(c))} (${tr('pagado {paid} de {total}', { paid: formatCents(c.paidCents), total: formatCents(c.amountCents) })})`
    : tr('{amount} cubertos co saldo a favor', { amount: formatCents(c.fromCreditCents) });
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
    h('span', null, `${tr('Pagado ata {month}', { month: monthLabel(last.period) })} · ${monthsText(s.ahead.length)} · ${formatCents(s.aheadCents)}`),
    s.adjustCents > 0
      ? h('span', { class: 'ahead-info__adjust' }, `${priceDiff(s.adjustCents)}, ${tr('pendente de axuste (conta como débeda ao chegar o seu día de pago)')}`)
      : null,
  );
}

/** Saldo a favor o "a devolver" (regla 31); el propietario o el admin pueden marcarlo como devuelto. */
function creditInfo(s: ShareDetail, isMe: boolean): HTMLLIElement | null {
  if (s.creditCents <= 0) return null;
  const label = s.creditToRefund ? tr('A devolver') : tr('A favor');
  const help = s.creditToRefund
    ? (isMe ? tr('Pagaches por adiantado meses que xa non se cobrarán.') : tr('Pagou por adiantado meses que xa non se cobrarán.'))
    : tr('Cobre automaticamente o próximo pendente.');
  let refund: HTMLButtonElement | null = null;
  if (canManage()) {
    refund = h('button', { class: 'btn btn--text', type: 'button' }, svg(iconSvg('check')), tr('Marcar como devolto'));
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
      unpay = h('button', { class: 'btn btn--text', type: 'button', 'aria-label': tr('Desmarcar {month}', { month: monthLabel(c.period) }) }, svg(iconSvg('undo')), tr('Desmarcar'));
      unpay.addEventListener('click', () => void unpayAhead(s, c));
    }
    const diff = due(c);
    const who = c.paidBy === null ? null : c.paidBy.id === me.user.id ? tr('ti') : c.paidBy.username;
    return h(
      'li',
      { class: 'list-item paid-item' },
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, monthLabel(c.period)),
        diff > 0 ? h('span', { class: 'list-item__supporting' }, `${priceDiff(diff)} (${tr('pendente de axuste')})`) : null,
        who ? h('span', { class: 'list-item__supporting' }, tr('Marcado por {user}', { user: who })) : null,
      ),
      h('span', { class: 'list-item__trailing' }, formatCents(c.paidCents)),
      unpay,
    );
  });
  const key = -s.id;
  const details = h(
    'details',
    { class: 'paid-history', open: openPaid.has(key) },
    h('summary', null, svg(iconSvg('chevronRight')), tr('Pagados por adiantado ({n})', { n: s.ahead.length })),
    h('ul', { class: 'paid-history__list', 'aria-label': tr('Pagados por adiantado de {user}', { user: s.user.username }) }, ...rows),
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
          h('span', { class: 'list-item__supporting' }, tr('Non conta como débeda')),
        ),
        h('span', { class: 'chip chip--plain chip--small' }, tr('Condonado')),
        canEditAmounts() ? editAmountButton(s, c) : null,
      );
    }
    const who = c.paidBy === null ? null : c.paidBy.id === me.user.id ? tr('ti') : c.paidBy.username;
    const when = c.paidAt === null ? null : relativeTime(parseServerDate(c.paidAt));
    const detail = [byCredit(c) ? tr('Pagado co saldo a favor') : who && tr('Marcado por {user}', { user: who }), when].filter(Boolean).join(' · ');
    let unpay: HTMLButtonElement | null = null;
    if (c.canUnpay) {
      unpay = h('button', { class: 'btn btn--text', type: 'button', 'aria-label': tr('Desmarcar {month}', { month: monthLabel(c.period) }) }, svg(iconSvg('undo')), tr('Desmarcar'));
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
  const label = s.paid.length >= PAID_SHOWN ? tr('Pagados (últimos {n})', { n: PAID_SHOWN }) : tr('Pagados ({n})', { n: s.paid.length });
  const details = h(
    'details',
    { class: 'paid-history', open: openPaid.has(s.id) },
    h('summary', null, svg(iconSvg('chevronRight')), label),
    h('ul', { class: 'paid-history__list', 'aria-label': tr('Pagados de {user}', { user: s.user.username }) }, ...rows),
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
    charge ? tr('{month} marcado como pagado', { month: monthLabel(charge.period) }) : tr('Marcado como pagado'),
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
    tr('Todo marcado como pagado'),
    (fresh) => {
      if (fresh) product = fresh;
    },
  );
}

/** A quién avisará el servidor (deudor y propietario, salvo yo). */
function unpayRecipients(s: ShareDetail): string {
  const names = [s.user, product.owner].filter((u) => u.id !== me.user.id).map((u) => u.username);
  return listJoin(names, lang);
}

async function unpayCharge(s: ShareDetail, charge: Charge): Promise<void> {
  const who = unpayRecipients(s);
  const month = capitalize(monthLabel(charge.period));
  $('#unpay-body').textContent = [
    tr('{month} ({amount}) volverá contar como pendente.', { month, amount: formatCents(charge.paidCents - charge.fromCreditCents) }),
    who && tr('Avisarase a {user}.', { user: who }),
  ].filter(Boolean).join(' ');
  if (!(await confirmDialog($<HTMLDialogElement>('#unpay-dialog')))) return;
  return optimistic(
    s,
    () => {
      s.paid = s.paid.filter((c) => c.id !== charge.id);
      s.unpaid = [...s.unpaid, { ...charge, paidAt: null, paidBy: null, canUnpay: false, paidCents: charge.fromCreditCents }]
        .sort((a, b) => a.period.localeCompare(b.period));
    },
    () => api<ChargeResponse>('POST', `/charges/${charge.id}/unpay`),
    tr('{month} volve estar pendente', { month: monthLabel(charge.period) }),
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
  const month = capitalize(monthLabel(charge.period));
  $('#unpay-body').textContent = [
    tr('{month} deixará de estar pagado por adiantado.', { month }),
    charge.fromCreditCents > 0 && tr('{amount} volven ao saldo a favor.', { amount: formatCents(charge.fromCreditCents) }),
    who && tr('Avisarase a {user}.', { user: who }),
  ].filter(Boolean).join(' ');
  if (!(await confirmDialog($<HTMLDialogElement>('#unpay-dialog')))) return;
  try {
    await api<ChargeResponse>('POST', `/charges/${charge.id}/unpay`);
    toast(tr('{month} xa non está pagado', { month }));
    await reload();
  } catch (err) {
    handleError(err);
  }
}

async function refundShare(s: ShareDetail): Promise<void> {
  const who = s.user.id === me.user.id ? tr('ti') : s.user.username;
  $('#refund-body').textContent = tr('Confirmas que se lle devolveron {amount} a {user}? O seu saldo a favor neste produto quedará a 0.', { amount: formatCents(s.creditCents), user: who })
    + (s.user.id === me.user.id ? '' : ` ${tr('Avisaráselle.')}`);
  if (!(await confirmDialog($<HTMLDialogElement>('#refund-dialog')))) return;
  try {
    const r = await api<RefundResponse>('POST', `/shares/${s.id}/refund`);
    toast(tr('Devolto: {amount}', { amount: formatCents(r.refundedCents) }));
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
  const scheduled = scheduledPrices(prices, currentPeriod());
  const current = prices.at(-1 - scheduled.length);
  const rows = [...prices].reverse().map((p) => {
    const future = scheduled.includes(p);
    const chip = future
      ? h('span', { class: 'chip chip--plain chip--small chip--success' }, tr('Programado'))
      : p === current
        ? h('span', { class: 'chip chip--plain chip--small' }, tr('Vixente'))
        : null;
    return h(
      'li',
      { class: `list-item price-item${!future && p !== current ? ' list-item--settled' : ''}` },
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__title-row' }, h('span', { class: 'list-item__headline' }, tr('Dende {month}', { month: monthLabel(p.from) })), chip),
      ),
      h('span', { class: 'price-item__amount' }, perMonth(p.monthlyCostCents)),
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
    return h('option', { value: m }, capitalize(name));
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
  setFieldError(addAmount, addAmount.value && (amount === null || amount === 0) ? tr('Importe non válido (p. ex. 4,99).') : null);
  let error: string | null = null;
  const n = comparePeriods(to, from) + 1;
  if (comparePeriods(to, currentPeriod()) > 0) error = tr('Non se poden engadir meses futuros.');
  else if (n < 1) error = tr('«Dende» ten que ser anterior ou igual a «Ata».');
  else if (n > MAX_BACK_MONTHS) error = tr('Como moito {n} meses dunha vez (escolliches {n2}).', { n: MAX_BACK_MONTHS, n2: n });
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
    (created === 1 ? tr('Crearase 1 mes (total {total}).', { total }) : tr('Crearanse {n} meses (total {total}).', { n: created, total }))
    + (existing ? ` ${existing === 1 ? tr('Un xa ten cargo e omitirase.') : tr('{n} xa teñen cargo e omitiranse.', { n: existing })}` : '');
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
    tr('Dá de alta meses sen pagar de {user}: anteriores á alta no produto ou que falten. Nunca meses futuros; os que xa existan omítense.', {
      user: s.user.id === me.user.id ? tr('ti') : s.user.username,
    });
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
      (created === 0 ? tr('Non se creou ningún mes') : created === 1 ? tr('Creado 1 mes') : tr('Creados {n} meses', { n: created })) +
        (skipped ? ` · ${skipped === 1 ? tr('omitido 1 que xa existía') : tr('omitidos {n} que xa existían', { n: skipped })}` : ''),
    );
    await reload();
  } catch (err) {
    addOk.disabled = false;
    if (err instanceof HttpError && err.code === 'archived') {
      addDialog.close();
      toast(tr('O produto está arquivado: non se poden engadir meses'));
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
  setFieldError(editAmount, editAmount.value && v === null ? tr('Importe non válido (p. ex. 4,99 ou 0).') : null);
  editOk.disabled = v === null;
  editOk.textContent = v === 0 ? tr('Condonar') : tr('Gardar');
});
$('#edit-charge-cancel').addEventListener('click', () => editDialog.close());

function openEditCharge(s: ShareDetail, c: Charge): void {
  editTarget = { s, c };
  $('#edit-charge-intro').textContent = [
    `${capitalize(monthLabel(c.period))} · ${s.user.id === me.user.id ? tr('o teu cargo') : tr('cargo de {user}', { user: s.user.username })}.`,
    isWaived(c) ? tr('Está condonado: cun importe maior que 0 volve quedar pendente.') : tr('Só cambia este mes.'),
    s.user.id === me.user.id ? '' : tr('Avisaráselle.'),
  ].filter(Boolean).join(' ');
  editAmount.value = hundredthsToInput(c.amountCents);
  setFieldError(editAmount, null);
  editOk.disabled = false;
  editOk.textContent = c.amountCents === 0 ? tr('Condonar') : tr('Gardar');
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
    toast(v === 0 ? tr('{month} condonado', { month: monthLabel(c.period) }) : tr('{month}: agora {amount}', { month: monthLabel(c.period), amount: formatCents(v) }));
    await reload();
  } catch (err) {
    editOk.disabled = false;
    if (err instanceof HttpError && err.code === 'archived') {
      editDialog.close();
      toast(tr('O produto está arquivado: non se poden cambiar importes'));
      await reload();
    } else if (err instanceof HttpError && err.code === 'already_paid') {
      editDialog.close();
      toast(tr('Ese mes xa está marcado como pagado: desmárcao antes de cambiar o importe'));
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
    setFieldError(advAmount, advAmount.value && (cents === null || cents === 0) ? tr('Importe non válido (p. ex. 25 ou 12,50).') : null);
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
  if (plan.debtIds.length > 0) parts.push(`${tr('débeda de {months}', { months: monthsText(plan.debtIds.length) })} (${formatCents(plan.debtCents)})`);
  if (plan.months.length > 0) parts.push(`${tr('{months} ata {month}', { months: monthsText(plan.months.length), month: until(plan) })} (${formatCents(plan.monthsCents)})`);
  let text = parts.length > 0 ? tr('Cubre: {what}', { what: parts.join(' + ') }) : '';
  if (plan.creditCents > 0) {
    const rest = plan.debtIds.length < debts ? ` (${tr('cobre parte da débeda que queda')})` : '';
    text += `${text ? ' · ' : ''}${tr('A favor')}: ${formatCents(plan.creditCents)}${rest}`;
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
    advPreview.textContent = amountMode ? tr('Escribe o importe que se pagou.') : '';
  } else if (!plan) {
    advPreview.textContent = tr('Xa están pagados todos os meses ata {month}.', { month: monthLabel(addMonths(state.current, MAX_ADVANCE_MONTHS)) });
    advPreview.classList.add('summary--error');
  } else {
    advPreview.textContent = previewText(plan, state.debts.length);
  }
  const total = req && 'amountCents' in req ? req.amountCents : plan?.monthsCents ?? 0;
  advOk.disabled = !plan;
  advOk.textContent = plan ? tr('Rexistrar {amount}', { amount: formatCents(total) }) : tr('Rexistrar');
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
    return h('option', { value: p }, capitalize(label));
  }));
  advTo.selectedIndex = Math.min(free.length - 1, 2);
  advAmount.value = '';
  setFieldError(advAmount, null);
  const n = MAX_ADVANCE_MONTHS;
  $('#advance-intro').textContent = [
    s.user.id === me.user.id
      ? tr('Rexistra un pagamento teu de meses seguintes (como moito {n} despois do mes en curso) ou dun importe.', { n })
      : tr('Rexistra un pagamento de {user} de meses seguintes (como moito {n} despois do mes en curso) ou dun importe.', { user: s.user.username, n }),
    tr('A parte mensual é {amount}.', { amount: formatCents(s.monthlyCents) }),
    s.unpaidCents > 0 && tr('Débense {amount}.', { amount: formatCents(s.unpaidCents) }),
  ].filter(Boolean).join(' ');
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
      r.debtPeriods.length > 0 ? tr('débeda de {months}', { months: monthsText(r.debtPeriods.length) }) : '',
      r.months.length > 0 ? tr('pagado ata {month}', { month: monthLabel(r.months.at(-1)!) }) : '',
      r.creditCents > 0 ? `${tr('a favor')} ${formatCents(r.creditCents)}` : '',
    ].filter(Boolean);
    toast(`${tr('Rexistrado')}: ${parts.join(' · ')}`);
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
