import { type ProductSummary } from '@colegas/shared/subs';
import { iconSvg } from '../../core/lib/icons.ts';
import { formatCents, h, monthLabel, monthName, monthsText, squareThumb, svg, userAvatar } from '../../core/lib/ui.ts';
import { tr } from './i18n.ts';

export const productThumb = (p: { id: number; name: string; imageVersion: string | null }, cls = '') =>
  squareThumb(p.id, p.name, p.imageVersion === null ? null : `/api/products/${p.id}/image?v=${encodeURIComponent(p.imageVersion)}`, cls);

/** Tarjeta de producto de la home: miniatura grande, nombre, importe destacado y quién debe. */
export function productCard(p: ProductSummary): HTMLLIElement {
  const debtors = p.owedBy.filter((o) => o.cents > 0);
  const owedTotal = debtors.reduce((s, o) => s + o.cents, 0);
  const owes = p.myDebtCents !== null && p.myDebtCents > 0;
  const owed = p.isOwner && owedTotal > 0;
  const settled = !owes && !owed;

  const meta = tr('{amount}/mes · día {day}', { amount: formatCents(p.monthlyCostCents), day: p.billingDay });
  const header = h(
    'span',
    { class: 'product-card__header' },
    productThumb(p, 'avatar--xl'),
    h(
      'span',
      { class: 'product-card__title' },
      h('span', { class: 'product-card__name' }, p.name),
      h('span', { class: 'product-card__meta' }, p.archived ? `${tr('Arquivado')} · ${meta}` : meta),
    ),
  );
  const body: (HTMLElement | null)[] = [];
  if (owes) {
    body.push(amountBlock(tr('Debes'), p.myDebtCents!, 'amount-owe', p.myDebtSince ? `${tr('Dende {month}', { month: monthLabel(p.myDebtSince) })} · ${monthsText(p.myDebtMonths)}` : null));
  }
  if (owed) {
    body.push(
      amountBlock(tr('Débenche'), owedTotal, 'amount-owed', null),
      h(
        'span',
        { class: 'product-card__chips' },
        ...debtors.map((o) => {
          const since = o.since ? `${tr('dende {month}', { month: monthLabel(o.since) })} (${monthsText(o.months)})` : '';
          return h(
            'span',
            { class: 'chip product-card__chip', title: since ? `${o.user.username}: ${formatCents(o.cents)} ${since}` : o.user.username },
            userAvatar(o.user, 'avatar--sm'),
            h('span', { class: 'product-card__chip-name' }, o.user.username),
            h('span', { class: 'product-card__chip-amount' }, formatCents(o.cents)),
            o.since ? h('span', { class: 'chip__meta' }, h('span', { 'aria-hidden': 'true' }, monthsText(o.months)), h('span', { class: 'visually-hidden' }, ` ${since}`)) : null,
          );
        }),
      ),
    );
  }
  if (settled) body.push(h('span', { class: 'product-card__settled' }, svg(iconSvg('check')), tr('Ao día')));
  body.push(advanceChips(p));

  return h(
    'li',
    null,
    h('a', { class: `product-card${settled ? ' product-card--settled' : ''}`, href: `/product?id=${p.id}` }, header, ...body),
  );
}

/** Regla 31: "Pagado ata marzo 2027" y "A favor: 1,00 €" (o "A devolver"); el propietario, de cada participante. */
function advanceChips(p: ProductSummary): HTMLElement | null {
  const chip = (text: string) => h('span', { class: 'chip chip--plain chip--small chip--info' }, text);
  const until = (period: string) => `${monthName(period)} ${period.slice(0, 4)}`;
  const chips: HTMLElement[] = [];
  if (p.myAheadUntil) chips.push(chip(tr('Pagado ata {month}', { month: until(p.myAheadUntil) })));
  if (p.myCreditCents > 0) chips.push(chip(`${p.myCreditToRefund ? tr('A devolver') : tr('A favor')}: ${formatCents(p.myCreditCents)}`));
  for (const o of p.isOwner ? p.owedBy : []) {
    if (o.aheadUntil) chips.push(chip(`${o.user.username}: ${tr('pagado ata {month}', { month: until(o.aheadUntil) })}`));
    if (o.creditCents > 0) chips.push(chip(`${o.user.username}: ${o.creditToRefund ? tr('a devolver') : tr('a favor')} ${formatCents(o.creditCents)}`));
  }
  return chips.length > 0 ? h('span', { class: 'product-card__chips product-card__advance' }, ...chips) : null;
}

function amountBlock(label: string, cents: number, cls: string, since: string | null): HTMLElement {
  return h(
    'span',
    { class: 'product-card__amount' },
    h('span', { class: 'product-card__amount-label' }, label),
    h('span', { class: `product-card__amount-value ${cls}` }, formatCents(cents)),
    since ? h('span', { class: 'product-card__since' }, since) : null,
  );
}
