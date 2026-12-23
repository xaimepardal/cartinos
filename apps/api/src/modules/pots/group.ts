import { MAX_POT_MEMBERS } from '@colegas/shared/pots';
import type { Group } from '../../core/groups.ts';
import { msg } from './i18n.ts';

export const potUrl = (id: number) => `/botes?id=${id}`;

export const POT: Group = {
  kind: 'pot', table: 'pots', members: 'pot_members', key: 'pot_id', max: MAX_POT_MEMBERS, url: potUrl, home: '/botes', changed: 'pot_changed',
  invite: (user, name) => msg('{user} invítate ao bote «{name}»', { user, name }),
};
