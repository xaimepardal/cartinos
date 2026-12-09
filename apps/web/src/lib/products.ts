import { formatCents, type AdminProductListResponse, type ProductSummary, type Totals } from '@cartinos/shared';
import { h, productThumb, userAvatar } from './ui.ts';

/** Fila de producto de la home (también en el detalle de grupo). */
export function productItem(p: ProductSummary): HTMLLIElement {
  const content = h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, p.name));
  const debtors = p.owedBy.filter((o) => o.cents > 0);
  const owedTotal = debtors.reduce((s, o) => s + o.cents, 0);
  let settled = true;

  if (p.myDebtCents !== null && p.myDebtCents > 0) {
    settled = false;
    content.append(
      h('span', { class: 'list-item__supporting' }, 'Debes ', h('span', { class: 'amount-owe' }, formatCents(p.myDebtCents))),
    );
  }
  if (p.isOwner && owedTotal > 0) {
    settled = false;
    content.append(
      h('span', { class: 'list-item__supporting' }, 'Te deben ', h('span', { class: 'amount-owed' }, formatCents(owedTotal))),
      h(
        'span',
        { class: 'chips' },
        ...debtors.map((o) =>
          h('span', { class: 'chip', title: o.user.username }, userAvatar(o.user, 'avatar--xs'), h('span', { class: 'visually-hidden' }, `${o.user.username}: `), formatCents(o.cents)),
        ),
      ),
    );
  }
  if (settled) content.append(h('span', { class: 'list-item__supporting' }, p.archived ? 'Archivado · Al día' : 'Al día'));

  return productRow(p, content, settled);
}

function productRow(p: ProductSummary, content: HTMLElement, dimmed: boolean): HTMLLIElement {
  return h(
    'li',
    null,
    h(
      'a',
      { class: `list-item${dimmed ? ' list-item--settled' : ''}`, href: `/product?id=${p.id}` },
      productThumb(p),
      content,
      h('span', { class: 'list-item__trailing' }, `${formatCents(p.monthlyCostCents)}/mes`),
    ),
  );
}

type AdminProduct = AdminProductListResponse['products'][number];

/** Fila del panel de administración: propietario, participantes y deuda total (no la mía). Archivados atenuados. */
export function adminProductItem(p: AdminProduct): HTMLLIElement {
  const n = p.participants;
  const headline = h('span', { class: 'list-item__headline' }, p.name);
  const content = h(
    'span',
    { class: 'list-item__content' },
    p.archived ? h('span', { class: 'list-item__title-row' }, headline, h('span', { class: 'chip chip--plain chip--small' }, 'Archivado')) : headline,
    h('span', { class: 'list-item__supporting' }, `De ${p.owner.username} · ${n} ${n === 1 ? 'participante' : 'participantes'}`),
    p.debtCents > 0
      ? h('span', { class: 'list-item__supporting' }, 'Deuda total ', h('span', { class: 'amount-owe' }, formatCents(p.debtCents)))
      : h('span', { class: 'list-item__supporting' }, 'Al día'),
  );
  return productRow(p, content, p.archived);
}

/** Saldos sumados desde las filas (lo que debo y lo que me deben). */
export function productTotals(products: ProductSummary[]): Totals {
  let owesCents = 0;
  let owedCents = 0;
  for (const p of products) {
    owesCents += p.myDebtCents ?? 0;
    for (const o of p.owedBy) owedCents += o.cents;
  }
  return { owesCents, owedCents };
}

/** "Debes X · Te deben Y" con los importes coloreados si no son cero. */
export function totalsLine(t: Totals, cls = 'list-item__supporting'): HTMLSpanElement {
  return h(
    'span',
    { class: cls },
    'Debes ',
    h('span', { class: t.owesCents > 0 ? 'amount-owe' : '' }, formatCents(t.owesCents)),
    ' · Te deben ',
    h('span', { class: t.owedCents > 0 ? 'amount-owed' : '' }, formatCents(t.owedCents)),
  );
}
