import { MAX_POT_MEMBERS } from '@colegas/shared/pots';
import type { Group } from '../../core/groups.ts';

export const potUrl = (id: number) => `/botes?id=${id}`;

export const POT: Group = { kind: 'pot', table: 'pots', members: 'pot_members', key: 'pot_id', max: MAX_POT_MEMBERS, url: potUrl, what: 'ao bote' };
