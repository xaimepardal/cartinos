import { type SummaryItem, type SummaryResponse } from '@colegas/shared/subs';
import { $, api, formatCents, formatPercent, h, handleError, loadMe, monthLabel, monthsText } from '../../core/lib/ui.ts';
import { productThumb } from './products.ts';
import { tr } from './i18n.ts';

async function init(): Promise<void> {
  let data: SummaryResponse;
  try {
    [, data] = await Promise.all([loadMe(), api<SummaryResponse>('GET', '/me/summary')]);
  } catch (err) {
    return handleError(err);
  } finally {
    $('#loading').hidden = true;
  }
  if (data.items.length === 0) {
    $('#empty').hidden = false;
    return;
  }
  $('#summary-list').replaceChildren(...data.items.map(item));
  setAmount($('#t-paid'), data.totals.paidCents, '');
  setAmount($('#t-owed'), data.totals.owedCents, 'amount-owe');
  setAmount($('#t-receivable'), data.totals.receivableCents, 'amount-owed');
  setAmount($('#t-credit'), data.totals.creditCents, 'amount-owed');
  $('#t-credit-row').hidden = data.totals.creditCents <= 0;
  $('#summary').hidden = false;
}

function setAmount(el: HTMLElement, cents: number, cls: string): void {
  el.textContent = formatCents(cents);
  if (cls) el.classList.toggle(cls, cents > 0);
}

function item(it: SummaryItem): HTMLLIElement {
  const p = it.product;
  const owner = it.role === 'owner';
  const chips = [
    owner ? h('span', { class: 'chip chip--plain chip--small chip--success' }, tr('Propietario')) : null,
    p.archived ? h('span', { class: 'chip chip--plain chip--small' }, tr('Arquivado')) : null,
  ];

  // Participante: lo que debe. Propietario: lo que le deben. Solo lo propio (regla 9).
  const pending = owner
    ? it.receivableCents > 0
      ? h('span', null, tr('Débenche '), h('span', { class: 'amount-owed' }, formatCents(it.receivableCents)))
      : null
    : it.owedCents > 0
      ? h('span', null, tr('Debes '), h('span', { class: 'amount-owe' }, formatCents(it.owedCents)))
      : null;
  // Regla 31: saldo a favor propio o, como propietario, el de mis participantes (lo que les debo).
  const credit = it.creditCents > 0
    ? h('span', { class: 'list-item__supporting' }, owner ? tr('Saldo a favor dos participantes: ') : tr('A favor: '), h('strong', null, formatCents(it.creditCents)))
    : null;

  const spend = Math.max(0, Math.min(10_000, it.spendBasisPoints));
  const bar = h('span', { class: 'spend-bar', 'aria-hidden': 'true' }, h('span', { class: 'spend-bar__fill' }));
  (bar.firstElementChild as HTMLElement).style.setProperty('--spend', String(spend / 10_000));

  const since = it.since ? `${tr('Dende {month}', { month: monthLabel(it.since) })} · ${monthsText(it.months)}` : monthsText(it.months);

  return h(
    'li',
    null,
    h(
      'a',
      { class: `list-item summary-item${p.archived ? ' summary-item--archived' : ''}`, href: `/product?id=${p.id}` },
      productThumb(p),
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__title-row' }, h('span', { class: 'list-item__headline' }, p.name), ...chips),
        h(
          'span',
          { class: 'list-item__supporting' },
          owner ? tr('Custouche ') : tr('Pagado '),
          h('strong', { class: 'summary-item__paid' }, formatCents(it.paidCents)),
          pending ? ' · ' : null,
          pending,
        ),
        h(
          'span',
          { class: 'list-item__supporting' },
          `${owner ? tr('A túa parte') : tr('A túa parte do prezo')}: ${formatPercent(it.shareBasisPoints)}`,
        ),
        h(
          'span',
          { class: 'spend-row' },
          bar,
          h('span', { class: 'spend-row__label' }, tr('{spend} do teu gasto', { spend: formatPercent(spend) })),
        ),
        credit,
        h('span', { class: 'list-item__supporting' }, since),
      ),
    ),
  );
}

void init();
