import type { NotificationKind } from '@colegas/shared/meetups';
import type { IconName } from '../../core/lib/icons.ts';
import type { WebModule } from '../../core/lib/module.ts';
import { tr } from './i18n.ts';

export const meetups: WebModule = {
  id: 'meetups',
  nav: { href: '/quedadas', label: tr('Quedadas'), icon: 'groups', section: /^\/quedadas?(\/|$)/ },
  notificationIcons: { meetup_proposed: 'event' } satisfies Record<NotificationKind, IconName>,
  invitations: { calendar: { to: tr('ao calendario') } },
  reports: { calendar: tr('Calendario'), meetup: tr('Quedada') },
};
