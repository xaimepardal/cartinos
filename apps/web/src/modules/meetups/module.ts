import type { NotificationKind } from '@colegas/shared/meetups';
import type { IconName } from '../../core/lib/icons.ts';
import type { WebModule } from '../../core/lib/module.ts';

export const meetups: WebModule = {
  id: 'meetups',
  nav: { href: '/quedadas', label: 'Quedadas', icon: 'groups', section: /^\/quedadas?(\/|$)/ },
  notificationIcons: { meetup_proposed: 'event' } satisfies Record<NotificationKind, IconName>,
  invitations: { calendar: { to: 'ao calendario' } },
  reports: { calendar: 'Calendario', meetup: 'Quedada' },
};
