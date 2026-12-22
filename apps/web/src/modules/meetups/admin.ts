import type { MeetupsAdminDetail } from '@colegas/shared/meetups';
import { chip, fill, line, linkRow, people } from '../../core/lib/admin-user.ts';
import { iconSvg } from '../../core/lib/icons.ts';
import type { ModuleAdmin } from '../../core/lib/module.ts';
import { svg } from '../../core/lib/ui.ts';
import { dayLabel } from './calendar.ts';

export const meetupsAdmin: ModuleAdmin = {
  userPanel: ({ id }) => ({
    render: ({ calendars }: MeetupsAdminDetail) =>
      fill('#calendar-list', calendars.map((c) => linkRow(`/quedadas?id=${c.id}&como=${id}`, svg(iconSvg('event')), c.name, c.isAdmin ? [chip('Admin', 'chip--success')] : [], [
        line(people(c.members)),
        c.nextMeetup ? line(`Próxima: ${c.nextMeetup.title}, ${dayLabel(c.nextMeetup.day)}`) : null,
      ])), 'Non está en ningún.'),
  }),
};
