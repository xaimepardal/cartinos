import { TOPICS, type PotsAdminDetail } from '@colegas/shared/pots';
import { cleanGroups, closeGroups, emptyGroups, groupInvitation, leaveGroups, memberSql, sharedGroupSql } from '../../core/groups.ts';
import { invitedSql } from '../../core/invitations.ts';
import type { AppModule } from '../../core/module.ts';
import { potActivity } from './activity.ts';
import { NO_TICKET, ticketKey } from './files.ts';
import { POT, potUrl } from './group.ts';
import { HOLDER, potRoutes, potsOf, releaseCharges, ticketKeys } from './routes.ts';
import { msg } from './i18n.ts';

export const pots: AppModule = {
  id: HOLDER,
  name: msg('Botes'),
  routes: potRoutes,
  // Os tickets están en R2 e non van na copia.
  tables: [
    { name: 'pots', cols: ['id', 'name', 'visibility', 'created_by', 'created_at'], since: '0012' },
    { name: 'pot_members', cols: ['pot_id', 'user_id', 'is_admin', 'added_at'], order: 'pot_id, user_id', since: '0012' },
    {
      name: 'pot_expenses',
      cols: ['id', 'pot_id', 'kind', 'title', 'day', 'amount_cents', 'paid_by', 'created_by', 'created_at', 'charge_id', 'ticket_type', 'ticket_bytes', 'ticket_by'],
      since: '0012',
    },
    { name: 'pot_splits', cols: ['expense_id', 'user_id', 'amount_cents'], order: 'expense_id, user_id', since: '0012' },
  ],
  invitations: { pot: groupInvitation(POT, (accepted) => (accepted ? msg('Xa participa.') : msg('Non se engadiu.'))) },
  topics: TOPICS,
  activity: { [POT.kind]: potActivity },
  related: (a, b) => sharedGroupSql(POT, a, b),
  reports: {
    pot: {
      find: `SELECT t.created_by AS author, t.name AS label FROM pots t WHERE t.id = ?2
             AND (${memberSql(POT, 't.id')} OR ${invitedSql('pot', 't.id')})`,
      remove: 'UPDATE pots SET name = ?1 WHERE id = ?2',
      url: potUrl,
    },
    expense: {
      find: `SELECT t.created_by AS author, t.title AS label FROM pot_expenses t JOIN pots p ON p.id = t.pot_id
             WHERE t.id = ?2 AND t.kind = 'expense' AND ${memberSql(POT, 'p.id')}
               AND (p.visibility = 'public' OR t.paid_by = ?1 OR EXISTS (SELECT 1 FROM pot_splits s WHERE s.expense_id = t.id AND s.user_id = ?1))`,
      remove: `UPDATE pot_expenses SET title = ?1, ${NO_TICKET} WHERE id = ?2`,
      files: (id) => [ticketKey(id)],
      url: potUrl,
      urlId: '(SELECT pot_id FROM pot_expenses WHERE id = r.target_id)',
    },
  },
  account: {
    close: closeGroups(POT),
    erase: (env, ids) => [
      leaveGroups(env.db, POT, ids),
      ...releaseCharges(env, `pot_id IN ${emptyGroups(POT)}`),
      ...cleanGroups(env.db, POT),
    ],
    // Só os dos botes nos que non queda ninguén máis.
    files: (env, userId) => ticketKeys(env,
      'pot_id IN (SELECT pot_id FROM pot_members WHERE user_id = ?1) AND pot_id NOT IN (SELECT pot_id FROM pot_members WHERE user_id != ?1)', userId),
  },
  storage: (user) => `(SELECT coalesce(sum(ticket_bytes), 0) FROM pot_expenses WHERE ticket_by = ${user})`,
  adminUser: async (ctx, userId) => ({ pots: await potsOf(ctx, userId, false) }) satisfies PotsAdminDetail,
};
