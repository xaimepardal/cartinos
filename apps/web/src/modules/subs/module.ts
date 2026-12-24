import type { NotificationKind, ProductInvitation, TOPICS } from '@colegas/shared/subs';
import { formatCents } from '../../core/lib/format.ts';
import type { IconName } from '../../core/lib/icons.ts';
import type { TopicText, WebModule } from '../../core/lib/module.ts';
import { tr } from './i18n.ts';

export const subs: WebModule = {
  id: 'subs',
  nav: { href: '/', label: tr('Subscricións'), icon: 'receipt', section: /^\/(product|resumen)?(\/|$)/ },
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
    product_changed: 'edit',
    product_deleted: 'deleteForever',
    product_admin: 'shield',
  } satisfies Record<NotificationKind, IconName>,
  topics: {
    billing: { label: tr('Día de pagamento'), hint: tr('Cando che toca pagar un mes') },
    payments: { label: tr('Pagos'), hint: tr('Quen marca ou desmarca un pago, e devolucións do saldo a favor') },
    products: { label: tr('Cambios na subscrición'), hint: tr('Prezo, a túa parte, cargos, administradores e arquivado') },
    vpn: { label: tr('VPN'), hint: tr('Cando che poñen, cambian ou quitan a configuración') },
  } satisfies Record<keyof typeof TOPICS, TopicText>,
  invitations: {
    product: {
      to: tr('á subscrición'),
      details: ({ share }: ProductInvitation, mine) => {
        const monthly = tr('{amount} ao mes', { amount: formatCents(share.monthlyCents) });
        return mine ? tr('Pagarías {monthly}, o día {day}', { monthly, day: share.billingDay }) : monthly;
      },
    },
  },
  reports: { product: tr('Produto') },
  profile: [{ href: '/resumen', icon: 'pieChart', label: tr('O teu resumo'), hint: tr('Canto levas pagado en cada servizo e canto pesa no teu gasto') }],
};
