import type { NotificationKind } from '@colegas/shared/pots';
import type { IconName } from '../../core/lib/icons.ts';
import type { WebModule } from '../../core/lib/module.ts';
import { tr } from './i18n.ts';

export const pots: WebModule = {
  id: 'pots',
  nav: { href: '/botes', label: tr('Botes'), icon: 'savings', section: /^\/botes(\/|$)/ },
  notificationIcons: {
    pot_expense: 'savings',
    pot_settled: 'paid',
    pot_unsettled: 'undo',
    pot_visibility: 'visibilityOff',
  } satisfies Record<NotificationKind, IconName>,
  invitations: { pot: { to: tr('ao bote') } },
  reports: { pot: tr('Bote'), expense: tr('Gasto') },
};
