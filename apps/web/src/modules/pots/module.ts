import type { NotificationKind, TOPICS } from '@colegas/shared/pots';
import type { IconName } from '../../core/lib/icons.ts';
import type { TopicText, WebModule } from '../../core/lib/module.ts';
import { tr } from './i18n.ts';

export const pots: WebModule = {
  id: 'pots',
  nav: { href: '/botes', label: tr('Botes'), icon: 'savings', section: /^\/botes(\/|$)/ },
  notificationIcons: {
    pot_expense: 'savings',
    pot_settled: 'paid',
    pot_unsettled: 'undo',
    pot_visibility: 'visibilityOff',
    pot_changed: 'edit',
  } satisfies Record<NotificationKind, IconName>,
  topics: {
    pot_expenses: { label: tr('Gastos do bote'), hint: tr('Gastos novos, cambiados ou borrados') },
    pot_payments: { label: tr('Pagos do bote'), hint: tr('Quen marca ou desmarca unha débeda como pagada') },
    pot_changes: { label: tr('Cambios no bote'), hint: tr('Nome, visibilidade, administradores e persoas que entran ou saen') },
  } satisfies Record<keyof typeof TOPICS, TopicText>,
  invitations: { pot: { to: tr('ao bote') } },
  reports: { pot: tr('Bote'), expense: tr('Gasto') },
};
