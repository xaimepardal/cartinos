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
      cols: ['id', 'pot_id', 'kind', 'title', 'day', 'amount_cents', 'paid_by', 'created_by', 'created_at', 'charge_id', 'ticket_type', 'ticket_bytes', 'ticket_by', 'settles_id'],
      since: '0012',
    },
    { name: 'pot_splits', cols: ['expense_id', 'user_id', 'amount_cents'], order: 'expense_id, user_id', since: '0012' },
    { name: 'pot_items', cols: ['id', 'expense_id', 'position', 'name', 'amount_cents'], since: '0022' },
    { name: 'pot_item_claims', cols: ['item_id', 'user_id'], order: 'item_id, user_id', since: '0022' },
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
               AND (p.visibility = 'public' OR t.paid_by = ?1 OR EXISTS (SELECT 1 FROM pot_items i WHERE i.expense_id = t.id)
                 OR EXISTS (SELECT 1 FROM pot_splits s WHERE s.expense_id = t.id AND s.user_id = ?1))`,
      remove: [`UPDATE pot_expenses SET title = ?1, ${NO_TICKET} WHERE id = ?2`, 'UPDATE pot_items SET name = ?1 WHERE expense_id = ?2'],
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
  usage: {
    screens: { '/botes': msg('Botes') },
    actions: {
      pot: { label: msg('Crear un bote'), open: '/botes#create-dialog', done: ['POST /api/pots'], undo: ['DELETE /api/pots/:id'] },
      pot_invite: { label: msg('Invitar a un bote'), done: ['POST /api/pots/:id/members'] },
      expense: {
        label: msg('Engadir ou editar un gasto'), open: '/botes#expense-dialog',
        done: ['POST /api/pots/:id/expenses', 'PATCH /api/pots/:id/expenses/:expenseId'], undo: ['DELETE /api/pots/:id/expenses/:expenseId'],
      },
      ticket: { label: msg('Subir un ticket'), done: ['PUT /api/pots/:id/expenses/:expenseId/ticket'], undo: ['DELETE /api/pots/:id/expenses/:expenseId/ticket'] },
      ticket_read: { label: msg('Ler un ticket con IA'), done: ['POST /api/pots/:id/read-ticket'] },
      claims: { label: msg('Escoller o seu nun ticket'), open: '/botes#claims-dialog', done: ['PUT /api/pots/:id/expenses/:expenseId/claims'] },
      ticket_view: { label: msg('Ver un ticket'), done: ['GET /api/pots/:id/expenses/:expenseId/ticket'] },
      settle: { label: msg('Marcar pagada unha débeda do bote'), done: ['POST /api/pots/:id/settle'] },
      import: { label: msg('Traer cargos de subscricións'), open: '/botes#import-dialog', done: ['POST /api/pots/:id/import'] },
    },
    idle: [{
      label: msg('Botes sen gastos nos últimos 30 días'),
      sql: `SELECT count(*) AS total, count(*) FILTER (WHERE created_at < ?1 AND NOT EXISTS (SELECT 1 FROM pot_expenses e WHERE e.pot_id = p.id AND e.created_at >= ?1)) AS n
            FROM pots p WHERE ?2 = ?2`,
    }],
  },
  adminUser: async (ctx, userId) => ({ pots: await potsOf(ctx, userId, false) }) satisfies PotsAdminDetail,
};
