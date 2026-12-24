import { addMonths, periodOf } from '@colegas/shared';
import { lastDuePeriod } from '@colegas/shared/subs';
import { all, stmt } from '../../core/d1.ts';
import { invitationsDelete } from '../../core/invitations.ts';
import type { AccountHooks } from '../../core/module.ts';
import { creditApply, readSync, refundAheadStatements, syncWrites } from './ledger.ts';
import { productUrl } from './urls.ts';
import { msg } from './i18n.ts';

type ActiveShare = { id: number; user_id: number; product_id: number; owner_id: number; name: string; billing_day: number };

export const subsAccount: AccountHooks = {
  /** Archiva sus productos y termina sus partes en los de otros, con las mismas reglas que archivar y quitar (6 y 31). */
  async close(env, userIds, actor) {
    const { db } = env;
    const now = env.now();
    const ids = JSON.stringify(userIds);
    const shares = await all<ActiveShare>(db,
      `SELECT s.id, s.user_id, s.product_id, p.owner_id, p.name, p.billing_day FROM shares s JOIN products p ON p.id = s.product_id
       WHERE p.archived_at IS NULL AND s.end_period IS NULL
         AND (p.owner_id IN (SELECT value FROM json_each(?1)) OR s.user_id IN (SELECT value FROM json_each(?1)))`, ids);
    const affected = shares.map((s) => s.id);
    const ended = shares.filter((s) => !userIds.includes(s.owner_id)).map((s) => {
      const current = lastDuePeriod(now, s.billing_day);
      return { id: s.id, current, end: addMonths(current, -1) };
    });
    const unpaid = 'DELETE FROM charges WHERE paid_at IS NULL AND ';
    return {
      writes: [
        ...(actor ? syncWrites(db, await readSync(db, actor.id, now), now) : []),
        ...refundAheadStatements(db, affected, now),
        stmt(db, `${unpaid} period >= ?1 AND share_id IN (SELECT s.id FROM shares s JOIN products p ON p.id = s.product_id
                  WHERE p.archived_at IS NULL AND p.owner_id IN (SELECT value FROM json_each(?2)))`, periodOf(now), ids),
        stmt(db, 'UPDATE products SET archived_at = ?1 WHERE archived_at IS NULL AND owner_id IN (SELECT value FROM json_each(?2))', now.toISOString(), ids),
        stmt(db, `UPDATE shares SET end_period = j.value ->> '$.end' FROM json_each(?) j WHERE shares.id = j.value ->> '$.id'`, JSON.stringify(ended)),
        stmt(db, `${unpaid} EXISTS (SELECT 1 FROM json_each(?) j WHERE charges.share_id = j.value ->> '$.id' AND charges.period >= j.value ->> '$.current')`,
          JSON.stringify(ended)),
        creditApply(db, affected, now),
        ...invitationsDelete(db, 'product', '(SELECT id FROM products WHERE owner_id IN (SELECT value FROM json_each(?)))', ids),
      ],
      notices: !actor ? [] : shares.map((s) => (s.owner_id === actor.id
        ? { userId: s.user_id, kind: 'product_archived', url: productUrl(s.product_id), title: msg('{name} queda arquivado', { name: s.name }),
            body: msg('{user} eliminou a súa conta. Non se xerarán máis cargos.', { user: actor.username }) }
        : { userId: s.owner_id, kind: 'share_removed', url: productUrl(s.product_id), title: msg('{user} xa non está en {name}', { user: actor.username, name: s.name }),
            body: msg('Eliminou a súa conta: non se lle cobrará máis. Revisa as partes.') })),
    };
  },
  erase: ({ db }, ids) => [
    ...['product_vpns', 'product_admins'].map((t) => stmt(db, `DELETE FROM ${t} WHERE user_id IN (SELECT value FROM json_each(?))`, ids)),
    stmt(db, 'DELETE FROM payment_events WHERE recipient_id IN (SELECT value FROM json_each(?))', ids),
  ],
};
