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
}
