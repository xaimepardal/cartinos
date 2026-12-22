import { formatCents } from '@colegas/shared';
import type { ProductListResponse } from '@colegas/shared/subs';
import { $, api } from '../../core/lib/ui.ts';
import { productCard } from './products.ts';

/** Rellena <ProductList>. */
export async function showProducts(): Promise<void> {
  const data = await api<ProductListResponse>('GET', '/products');
  const list = $('#product-list');
  list.replaceChildren(...data.products.map(productCard));
  list.hidden = data.products.length === 0;
  $('#empty').hidden = data.products.length > 0;

  const owes = $('#total-owes');
  const owed = $('#total-owed');
  owes.textContent = formatCents(data.totals.owesCents);
  owed.textContent = formatCents(data.totals.owedCents);
  owes.classList.toggle('amount-owe', data.totals.owesCents > 0);
  owed.classList.toggle('amount-owed', data.totals.owedCents > 0);
}
