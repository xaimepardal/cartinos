import type { NotificationKind, TOPICS } from '@colegas/shared/meetups';
import type { IconName } from '../../core/lib/icons.ts';
import type { TopicText, WebModule } from '../../core/lib/module.ts';
import { tr } from './i18n.ts';

export const meetups: WebModule = {
  id: 'meetups',
  nav: { href: '/quedadas', label: tr('Quedadas'), icon: 'groups', section: /^\/quedadas?(\/|$)/ },
  notificationIcons: {
    meetup_proposed: 'event',
    meetup_vote: 'check',
    calendar_marks: 'event',
    calendar_changed: 'edit',
  } satisfies Record<NotificationKind, IconName>,
  topics: {
    meetups: { label: tr('Quedadas propostas'), hint: tr('Cando alguén propón unha quedada') },
    meetup_votes: { label: tr('Votos nas quedadas'), hint: tr('Quen di que si ou que non') },
    calendar_days: { label: tr('Días do calendario'), hint: tr('Quen marca días libres ou ocupados') },
    calendar_changes: { label: tr('Cambios no calendario'), hint: tr('Nome, administradores, quedadas borradas e persoas que entran ou saen') },
  } satisfies Record<keyof typeof TOPICS, TopicText>,
  invitations: { calendar: { to: tr('ao calendario') } },
  reports: { calendar: tr('Calendario'), meetup: tr('Quedada') },
};
