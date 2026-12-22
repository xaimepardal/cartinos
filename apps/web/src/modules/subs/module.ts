import { formatCents } from '@colegas/shared';
import type { NotificationKind, ProductInvitation } from '@colegas/shared/subs';
import type { IconName } from '../../core/lib/icons.ts';
import type { WebModule } from '../../core/lib/module.ts';

export const subs: WebModule = {
  id: 'subs',
  nav: { href: '/', label: 'Subscricións', icon: 'receipt', section: /^\/(product|resumen)?(\/|$)/ },
  notificationIcons: {
    billing_due: 'event',
    payment_marked: 'paid',
    payment_confirmed: 'paid',
    payment_unmarked: 'undo',
    share_added: 'personAdd',
    share_changed: 'euro',
    share_removed: 'personRemove',
    product_archived: 'archive',
    product_unarchived: 'unarchive',
    charges_added: 'history',
    charge_changed: 'edit',
    price_changed: 'trending',
    vpn_updated: 'vpnKey',
    vpn_removed: 'vpnKey',
    credit_refunded: 'savings',
  } satisfies Record<NotificationKind, IconName>,
  invitations: {
    product: {
      to: 'á subscrición',
      details: ({ share }: ProductInvitation, mine) => {
        const monthly = `${formatCents(share.monthlyCents)} ao mes`;
        return mine ? `Pagarías ${monthly}, o día ${share.billingDay}` : monthly;
      },
    },
  },
  reports: { product: 'Produto' },
  profile: [{ href: '/resumen', icon: 'pieChart', label: 'O teu resumo', hint: 'Canto levas pagado en cada servizo e canto pesa no teu gasto' }],
};
