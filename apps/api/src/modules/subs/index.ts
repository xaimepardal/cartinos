import { comparePeriods, type Period } from '@colegas/shared';
import { firstPeriod, priceAt, shareAmountCents, TOPICS, type PricePoint, type ProductInvitation, type ShareKind, type SubsAdminDetail, type SubsAdminUser, type SubsMe } from '@colegas/shared/subs';
import type { Ctx } from '../../core/context.ts';
import { stmt } from '../../core/d1.ts';
import type { Router } from '../../core/http.ts';
import { invitedSql } from '../../core/invitations.ts';
import type { AppModule, InvitationTarget } from '../../core/module.ts';
import { subsAccount } from './account.ts';
import { adminChargeRoutes } from './admin.ts';
import { chargesPort } from './charges-port.ts';
import { chargeRoutes } from './charges.ts';
import { subsCron } from './cron.ts';
import { adminsSql, isProductAdmin, pricesSql, readSync, syncWrites, toPrices } from './ledger.ts';
import { productRoutes } from './products.ts';
import { summaryOf, summaryRoutes } from './summary.ts';
import { productUrl } from './urls.ts';
import { vpnRoutes } from './vpn.ts';
import { msg } from './i18n.ts';

type InvitationInfo = { name: string; owner: number; day: number; start: Period; prices: [string, number][]; admins: string };

/** Primer mes que pagaría si acepta ahora. */
function startOf(p: InvitationInfo, now: Date): Period {
  const next = firstPeriod(now, p.day);
  return comparePeriods(next, p.start) > 0 ? next : p.start;
}

const productInvitation: InvitationTarget<InvitationInfo, { kind: ShareKind; value: number }> = {
  info: `SELECT json_object('name', p.name, 'owner', p.owner_id, 'day', p.billing_day, 'start', p.start_period,
           'prices', json(${pricesSql('p')}), 'admins', ${adminsSql('p')} || '') FROM products p WHERE p.id = i.target_id`,
  url: productUrl,
  details: ({ data }, p, now): Pick<ProductInvitation, 'share'> => {
    const prices: PricePoint[] = toPrices(p.prices);
    return { share: { monthlyCents: shareAmountCents(priceAt(prices, startOf(p, now)), data.kind, data.value), billingDay: p.day } };
  },
  // Quien ya participó vuelve a entrar sin que se le cobren los meses de fuera. Los cargos los crea la sincronización (regla 5).
  join: (env, inv, p) => stmt(env.db,
    `INSERT INTO shares (product_id, user_id, kind, value, start_period)
     SELECT target_id, user_id, data ->> '$.kind', data ->> '$.value', ?2 FROM invitations WHERE id = ?1
     ON CONFLICT (product_id, user_id) DO UPDATE SET kind = excluded.kind, value = excluded.value, start_period = excluded.start_period, end_period = NULL`,
    inv.id, startOf(p, env.now())),
  watchers: (p) => [p.owner, ...JSON.parse(p.admins) as number[]],
  manages: (_env, _inv, p, userId) => isProductAdmin({ owner_id: p.owner, admins: p.admins }, userId),
  answer: (accepted) => (accepted ? msg('Xa participa.') : msg('A súa parte segue sendo túa.')),
};

type Stats = { owned_products: number; participations: number; owes: number; owed: number };
const totals = (r: Stats) => ({ owesCents: r.owes, owedCents: r.owed });

export const subs: AppModule = {
  id: 'subs',
  name: msg('Subscricións'),
  routes(router: Router<Ctx>) {
    for (const add of [productRoutes, chargeRoutes, vpnRoutes, summaryRoutes, adminChargeRoutes]) add(router);
  },
  tables: [
    { name: 'products', cols: ['id', 'owner_id', 'name', 'monthly_cost_cents', 'start_period', 'archived_at', 'created_at', 'billing_day'] },
    { name: 'product_prices', cols: ['product_id', 'from_period', 'monthly_cost_cents'], order: 'product_id, from_period', since: '0006' },
    { name: 'product_pauses', cols: ['product_id', 'from_period', 'to_period'], order: 'product_id, from_period', since: '0006' },
    { name: 'shares', cols: ['id', 'product_id', 'user_id', 'kind', 'value', 'start_period', 'end_period', 'credit_cents'] },
    {
      name: 'charges',
      cols: ['id', 'share_id', 'period', 'amount_cents', 'paid_at', 'paid_marked_by', 'notified_at', 'adjusted_at', 'paid_cents', 'from_credit_cents', 'held_by'],
    },
    // Regla 36.
    { name: 'product_admins', cols: ['product_id', 'user_id', 'added_at'], order: 'product_id, user_id', since: '0015' },
    {
      name: 'product_vpns',
      cols: ['product_id', 'user_id', 'file_name', 'config_enc', 'size_bytes', 'config_updated_at', 'extras_enc', 'updated_at', 'updated_by'],
      blobs: ['config_enc', 'extras_enc'],
      order: 'product_id, user_id',
      since: '0015',
    },
  ],
  ephemeral: ['payment_events'],
  images: [{ table: 'products', data: 'image', mime: 'image_mime', at: 'image_updated_at' }],
  provides: { charges: chargesPort },
  invitations: { product: productInvitation },
  topics: TOPICS,
  // En un producto solo se ven con el propietario (regla 9), salvo que `a` lo administre (regla 36).
  related: (a, b) => `EXISTS (SELECT 1 FROM products p JOIN shares s ON s.product_id = p.id WHERE (p.owner_id, s.user_id) IN (VALUES (${a}, ${b}), (${b}, ${a})))
    OR EXISTS (SELECT 1 FROM product_admins pa JOIN shares s USING (product_id) WHERE pa.user_id = ${a} AND s.user_id = ${b})`,
  reports: {
    product: {
      find: `SELECT t.owner_id AS author, t.name AS label FROM products t WHERE t.id = ?2
             AND (t.owner_id = ?1 OR EXISTS (SELECT 1 FROM shares m WHERE m.product_id = t.id AND m.user_id = ?1) OR ${invitedSql('product', 't.id')})`,
      remove: 'UPDATE products SET name = ?1, image = NULL, image_mime = NULL, image_updated_at = NULL WHERE id = ?2',
      url: productUrl,
    },
  },
  account: subsAccount,
  storage: (user) => `(SELECT coalesce(sum(length(image)), 0) FROM products WHERE owner_id = ${user})`,
  userStats: {
    // Cargos pendientes al día.
    sync: async ({ db, now }, userId) => syncWrites(db, await readSync(db, userId, now()), now()),
    columns: `(SELECT count(*) FROM products WHERE owner_id = u.id AND archived_at IS NULL) AS owned_products,
      (SELECT count(*) FROM shares s JOIN products p ON p.id = s.product_id
       WHERE s.user_id = u.id AND s.end_period IS NULL AND p.archived_at IS NULL) AS participations,
      (SELECT coalesce(sum(c.amount_cents - c.paid_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
       WHERE s.user_id = u.id AND c.paid_at IS NULL) AS owes,
      (SELECT coalesce(sum(c.amount_cents - c.paid_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
       WHERE p.owner_id = u.id AND c.paid_at IS NULL) AS owed`,
    me: (r: Stats) => ({ totals: totals(r) }) satisfies SubsMe,
    admin: (r: Stats) => ({ ownedProducts: r.owned_products, participations: r.participations, totals: totals(r) }) satisfies SubsAdminUser,
  },
  adminUser: async (ctx, userId) => ({ summary: await summaryOf(ctx, userId) }) satisfies SubsAdminDetail,
  cron: subsCron,
};
