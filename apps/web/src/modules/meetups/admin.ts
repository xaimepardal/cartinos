import type { MeetupsAdminDetail } from '@colegas/shared/meetups';
import { chip, fill, line, linkRow, people } from '../../core/lib/admin-user.ts';
import { iconSvg } from '../../core/lib/icons.ts';
import type { ModuleAdmin } from '../../core/lib/module.ts';
import { svg } from '../../core/lib/ui.ts';
import { dayLabel } from './calendar.ts';
import { tr } from './i18n.ts';

export const meetupsAdmin: ModuleAdmin = {
  userPanel: ({ id }) => ({
    render: ({ calendars }: MeetupsAdminDetail) =>
      fill('#calendar-list', calendars.map((c) => linkRow(`/quedadas?id=${c.id}&como=${id}`, svg(iconSvg('event')), c.name, c.isAdmin ? [chip(tr('Admin'), 'chip--success')] : [], [
        line(people(c.members)),
        c.nextMeetup ? line(tr('Próxima: {title}, {day}', { title: c.nextMeetup.title, day: dayLabel(c.nextMeetup.day) })) : null,
      ])), tr('Non está en ningún.')),
  }),
};
