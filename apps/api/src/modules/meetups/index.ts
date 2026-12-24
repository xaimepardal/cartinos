import { TOPICS, type MeetupsAdminDetail } from '@colegas/shared/meetups';
import { stmt } from '../../core/d1.ts';
import { cleanGroups, closeGroups, groupInvitation, leaveGroups, memberSql, sharedGroupSql } from '../../core/groups.ts';
import { invitedSql } from '../../core/invitations.ts';
import type { AppModule } from '../../core/module.ts';
import { calendarActivity } from './activity.ts';
import { CALENDAR, calendarUrl } from './group.ts';
import { calendarRoutes, calendarsOf } from './routes.ts';
import { msg } from './i18n.ts';

export const meetups: AppModule = {
  id: 'meetups',
  name: msg('Quedadas'),
  routes: calendarRoutes,
  tables: [
    { name: 'calendars', cols: ['id', 'name', 'created_by', 'created_at'], since: '0011' },
    { name: 'calendar_members', cols: ['calendar_id', 'user_id', 'is_admin', 'added_at'], order: 'calendar_id, user_id', since: '0011' },
    { name: 'calendar_marks', cols: ['calendar_id', 'user_id', 'day', 'status'], order: 'calendar_id, user_id, day', since: '0011' },
    { name: 'meetups', cols: ['id', 'calendar_id', 'day', 'title', 'proposed_by', 'created_at'], since: '0011' },
    { name: 'meetup_votes', cols: ['meetup_id', 'user_id', 'answer'], order: 'meetup_id, user_id', since: '0011' },
  ],
  invitations: { calendar: groupInvitation(CALENDAR, (accepted) => (accepted ? msg('Xa participa.') : msg('Non se engadiu.'))) },
  topics: TOPICS,
  activity: { [CALENDAR.kind]: calendarActivity },
  related: (a, b) => sharedGroupSql(CALENDAR, a, b),
  reports: {
    calendar: {
      find: `SELECT t.created_by AS author, t.name AS label FROM calendars t WHERE t.id = ?2
             AND (${memberSql(CALENDAR, 't.id')} OR ${invitedSql('calendar', 't.id')})`,
      remove: 'UPDATE calendars SET name = ?1 WHERE id = ?2',
      url: calendarUrl,
    },
    meetup: {
      find: `SELECT t.proposed_by AS author, t.title AS label FROM meetups t WHERE t.id = ?2 AND ${memberSql(CALENDAR, 't.calendar_id')}`,
      remove: 'UPDATE meetups SET title = ?1 WHERE id = ?2',
      url: calendarUrl,
      urlId: '(SELECT calendar_id FROM meetups WHERE id = r.target_id)',
    },
  },
  account: {
    close: closeGroups(CALENDAR),
    erase: ({ db }, ids) => [
      stmt(db, 'DELETE FROM meetup_votes WHERE user_id IN (SELECT value FROM json_each(?))', ids),
      leaveGroups(db, CALENDAR, ids),
      ...cleanGroups(db, CALENDAR),
    ],
  },
  usage: {
    screens: { '/quedadas': msg('Quedadas'), '/quedada': msg('Detalle dunha quedada') },
    actions: {
      calendar: { label: msg('Crear un calendario'), open: '/quedadas#create-dialog', done: ['POST /api/calendars'], undo: ['DELETE /api/calendars/:id'] },
      calendar_invite: { label: msg('Invitar a un calendario'), done: ['POST /api/calendars/:id/members'] },
      marks: { label: msg('Marcar días libres ou ocupados'), done: ['PUT /api/calendars/:id/marks'] },
      meetup: { label: msg('Propoñer unha quedada'), done: ['POST /api/calendars/:id/meetups'], undo: ['DELETE /api/calendars/:id/meetups/:meetupId'] },
      vote: { label: msg('Votar unha quedada'), done: ['PUT /api/calendars/:id/meetups/:meetupId/vote'] },
    },
    idle: [{
      label: msg('Calendarios sen quedadas propostas nos últimos 30 días'),
      sql: `SELECT count(*) AS total, count(*) FILTER (WHERE created_at < ?1 AND NOT EXISTS (SELECT 1 FROM meetups m WHERE m.calendar_id = c.id AND m.created_at >= ?1)) AS n
            FROM calendars c WHERE ?2 = ?2`,
    }],
  },
  adminUser: async (ctx, userId) => ({ calendars: await calendarsOf(ctx, userId) }) satisfies MeetupsAdminDetail,
};
