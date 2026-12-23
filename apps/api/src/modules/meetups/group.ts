import { MAX_CALENDAR_MEMBERS } from '@colegas/shared/meetups';
import type { Group } from '../../core/groups.ts';
import { msg } from './i18n.ts';

export const calendarUrl = (id: number) => `/quedada?id=${id}`;

export const CALENDAR: Group = {
  kind: 'calendar', table: 'calendars', members: 'calendar_members', key: 'calendar_id', max: MAX_CALENDAR_MEMBERS, url: calendarUrl, home: '/quedadas', changed: 'calendar_changed',
  invite: (user, name) => msg('{user} invítate ao calendario «{name}»', { user, name }),
};
