import { comparePeriods, type Period } from '@colegas/shared';
import { firstPeriod, isShare, lastDuePeriod, MAX_SHARES, priceAt, pricesFrom, validateSharesWithinPrices, shareAmountCents, TOPICS, type PricePoint, type ProductInvitation, type ShareKind, type SubsAdminDetail, type SubsAdminUser, type SubsMe } from '@colegas/shared/subs';
import type { Ctx } from '../../core/context.ts';
import { all, first, stmt } from '../../core/d1.ts';
import { HttpError, type Router } from '../../core/http.ts';
import { invitedSql } from '../../core/invitations.ts';
import type { AppModule, InvitationTarget } from '../../core/module.ts';
import { subsAccount } from './account.ts';
import { adminChargeRoutes } from './admin.ts';
import { chargesPort } from './charges-port.ts';
import { chargeRoutes } from './charges.ts';
import { subsCron } from './cron.ts';
import { adminsSql, isProductAdmin, parsePrices, pricesSql, readSync, syncWrites, toPrices } from './ledger.ts';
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
           'prices', json(${pricesSql('p')}), 'admins', ${adminsSql('p')} || '') FROM products p WHERE p.id = i.target_id AND p.archived_at IS NULL`,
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
  linkData: ({ share }) => {
    const { kind, value } = (typeof share === 'object' && share !== null ? share : {}) as { kind?: unknown; value?: unknown };
    if (!isShare(kind, value)) throw new HttpError(400, 'invalid_share', msg('Parte non válida.'), 'share');
    return { kind: kind as ShareKind, value: value as number };
  },
  async admits(env, id, data, userId) {
    const rows = await all<{ kind: ShareKind; value: number; user_id: number }>(env.db,
      `SELECT owner_id AS user_id, 'fixed' AS kind, 0 AS value FROM products WHERE id = ?1
       UNION ALL SELECT user_id, kind, value FROM shares WHERE product_id = ?1 AND end_period IS NULL
       UNION ALL SELECT 0, data ->> '$.kind', data ->> '$.value' FROM invitations WHERE kind = 'product' AND target_id = ?1`, id);
    if (rows.some((r) => r.user_id === userId)) return 'member';
    const p = (await first<{ day: number; prices: string }>(env.db, `SELECT p.billing_day AS day, ${pricesSql('p')} AS prices FROM products p WHERE p.id = ?`, id))!;
    const costs = pricesFrom(parsePrices(p.prices), lastDuePeriod(env.now(), p.day));
    // La primera fila es el propietario.
    return rows.length > MAX_SHARES || validateSharesWithinPrices([...rows.slice(1), data], costs) ? 'full' : 'ok';
  },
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
  usage: {
    screens: { '/product': msg('Detalle dunha subscrición'), '/product/new': msg('Nova subscrición'), '/product/edit': msg('Editar subscrición'), '/resumen': msg('Resumo persoal') },
    actions: {
      product: { label: msg('Crear unha subscrición'), open: '/product/new', done: ['POST /api/products'] },
      product_edit: { label: msg('Editar unha subscrición'), open: '/product/edit', done: ['PATCH /api/products/:id'] },
      product_archive: { label: msg('Arquivar unha subscrición'), open: '/product#archive-dialog', done: ['DELETE /api/products/:id'], undo: ['POST /api/products/:id/unarchive'] },
      product_admin: { label: msg('Cambiar administradores'), done: ['PATCH /api/products/:id/members/:userId'] },
      pay: { label: msg('Marcar un pago'), done: ['POST /api/charges/:id/pay', 'POST /api/shares/:id/pay-all'], undo: ['POST /api/charges/:id/unpay'] },
      advance: { label: msg('Pagar por adiantado'), open: '/product#advance-dialog', done: ['POST /api/shares/:id/advance'] },
      charges_add: { label: msg('Engadir meses anteriores'), open: '/product#add-charges-dialog', done: ['POST /api/shares/:id/charges'] },
      charge_edit: { label: msg('Corrixir un cargo'), open: '/product#edit-charge-dialog', done: ['PATCH /api/charges/:id'] },
      refund: { label: msg('Marcar unha devolución'), open: '/product#refund-dialog', done: ['POST /api/shares/:id/refund'] },
      vpn_set: {
        label: msg('Configurar unha VPN'), open: '/product#mv-dialog',
        done: ['PUT /api/products/:id/members/:userId/vpn', 'PATCH /api/products/:id/members/:userId/vpn'], undo: ['DELETE /api/products/:id/members/:userId/vpn'],
      },
      vpn_get: { label: msg('Descargar ou ver a VPN'), done: ['GET /api/products/:id/vpn/config'] },
    },
    idle: [{
      label: msg('Subscricións sen participantes'),
      sql: `SELECT count(*) AS total, count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM shares s WHERE s.product_id = p.id AND s.end_period IS NULL)) AS n
            FROM products p WHERE archived_at IS NULL AND (?1, ?2) = (?1, ?2)`,
    }],
  },
  cron: subsCron,
};
