// Regla 45: el enlace a una subscripción lleva la parte que pagará quien entre.
import { parseEuros, parsePercent } from '@colegas/shared';
import { isShare, PERCENT_SCALE, type ProductDetail, type ProductInvitation, type ShareKind } from '@colegas/shared/subs';
import { openInviteLink } from '../../core/lib/invite-link.ts';
import { $, formatCents, hundredthsToInput, setFieldError } from '../../core/lib/ui.ts';
import { tr } from './i18n.ts';

const value = $<HTMLInputElement>('#link-value');
const kinds = document.querySelectorAll<HTMLInputElement>('input[name=link-kind]');
let product: ProductDetail;

const kind = (): ShareKind => [...kinds].find((k) => k.checked)!.value as ShareKind;

/** A partes iguales con una persona más, sin pasar de lo que queda libre. */
function suggest(): void {
  const people = [...product.shares.filter((s) => s.active), ...product.invited];
  const cost = product.monthlyCostCents;
  const free = Math.max(0, cost - people.reduce((n, s) => n + s.monthlyCents, 0));
  const cents = Math.min(free, Math.floor(cost / (people.length + 2)));
  const n = kind() === 'fixed' ? cents : Math.floor((cents * PERCENT_SCALE) / cost);
  value.value = n > 0 ? hundredthsToInput(n) : '';
  $('#link-suffix').textContent = kind() === 'fixed' ? '€' : '%';
  setFieldError(value, null);
}
for (const k of kinds) k.addEventListener('change', suggest);
value.addEventListener('input', () => setFieldError(value, null));

export function inviteToProduct(p: ProductDetail): void {
  product = p;
  void openInviteLink({
    type: 'product', id: p.id, name: p.name,
    offer: {
      prepare: suggest,
      read: () => {
        const n = kind() === 'fixed' ? parseEuros(value.value) : parsePercent(value.value);
        if (isShare(kind(), n)) return { share: { kind: kind(), value: n } };
        setFieldError(value, kind() === 'percent' ? tr('Entre 0 e 100.') : tr('Importe non válido.'));
        return null;
      },
      note: ({ share }: Pick<ProductInvitation, 'share'>) => tr('Cada persoa pagará {amount} ao mes.', { amount: formatCents(share.monthlyCents) }),
    },
  });
}
