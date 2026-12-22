import type { NotificationKind } from '@colegas/shared/pots';
import type { IconName } from '../../core/lib/icons.ts';
import type { WebModule } from '../../core/lib/module.ts';

export const pots: WebModule = {
  id: 'pots',
  nav: { href: '/botes', label: 'Botes', icon: 'savings', section: /^\/botes(\/|$)/ },
  notificationIcons: {
    pot_expense: 'savings',
    pot_settled: 'paid',
    pot_unsettled: 'undo',
    pot_visibility: 'visibilityOff',
  } satisfies Record<NotificationKind, IconName>,
  invitations: { pot: { to: 'ao bote' } },
  reports: { pot: 'Bote', expense: 'Gasto' },
};
