import {
  billablePeriods,
  lastDuePeriod,
  periodOf,
  priceAt,
  shareAmountCents,
  type Charge,
  type PricePoint,
  type ProductDetail,
  type ProductSummary,
  type ShareDetail,
  type ShareKind,
  type Totals,
} from '@cartinos/shared';
import { first, stmt, type Db, type Stmt, type StmtResult } from './d1.ts';
import { toUserPublic, type ProductRow } from './model.ts';

/** Resultados de un batch sin los de las sentencias previas `pre`. */
export const after = (results: StmtResult[], pre: Stmt[]) => results.slice(pre.length).map((r) => r.results);

/** Regla 25: tramos de precio del producto `alias` como JSON [[from, cents], …] ordenado por mes. */
export const pricesSql = (alias: string) =>
  `(SELECT json_group_array(json_array(from_period, monthly_cost_cents)) FROM
     (SELECT from_period, monthly_cost_cents FROM product_prices pp WHERE pp.product_id = ${alias}.id ORDER BY from_period))`;

/** JSON de pricesSql → PricePoint[] (ordenado). */
export function parsePrices(json: string | null): PricePoint[] {
  const rows = JSON.parse(json ?? '[]') as [string, number][];
  return rows.map(([from, monthlyCostCents]) => ({ from, monthlyCostCents })).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/** Precio vigente hoy: el del mes del último día de pago ya llegado (antes del primer tramo, el primero). */
export const currentPrice = (prices: PricePoint[], now: Date, billingDay: number): number => priceAt(prices, lastDuePeriod(now, billingDay));

/** Huella de lo que determina los cargos de una share; si cambia entre lectura y escritura, no se inserta. */
const FINGERPRINT = `s.kind || ':' || s.value || ':' || s.start_period || ':' || coalesce(s.end_period, '') || ':' ||
  ${pricesSql('p')} || ':' || coalesce(p.archived_at, '')`;

export type SyncRow = {
  id: number; product_id: number; user_id: number; kind: ShareKind; value: number;
  start_period: string; end_period: string | null; prices: string; archived_at: string | null; billing_day: number;
  last: string | null; fp: string;
};

/**
 * Shares de todos los productos que ve el usuario (propios o en los que participa), con su último cargo.
 * Con `userId` null, las de todos los productos (cron). `also` añade un producto o los de un grupo (admin, regla 19).
 */
export function readSync(db: Db, userId: number | null, also: { productId?: number; groupId?: number } = {}): Promise<SyncRow[]> {
  return db.prepare(
    `SELECT s.id, s.product_id, s.user_id, s.kind, s.value, s.start_period, s.end_period,
            ${pricesSql('p')} AS prices, p.archived_at, p.billing_day,
            (SELECT max(period) FROM charges c WHERE c.share_id = s.id) AS last, ${FINGERPRINT} AS fp
     FROM shares s JOIN products p ON p.id = s.product_id
     WHERE ?1 IS NULL OR p.owner_id = ?1 OR p.id IN (SELECT product_id FROM shares WHERE user_id = ?1) OR p.id = ?2 OR p.group_id = ?3`,
  ).bind(userId, also.productId ?? null, also.groupId ?? null).all<SyncRow>().then((r) => r.results);
}

/**
 * Regla 5: todos los INSERT OR IGNORE de cargos que faltan hasta el último mes cuyo día de pago ya llegó,
 * en una sola sentencia (json_each), o null si no falta ninguno. Idempotente; para ejecutarla sola o al principio de un batch.
 * Solo rellena hacia delante (meses posteriores al último cargo de la share): los cargos atrasados dados de alta a mano
 * (regla 23) no se tocan. Cada mes usa el precio de su tramo (regla 25).
 */
export function chargesInsert(db: Db, rows: SyncRow[], now: Date): Stmt | null {
  const pending = rows.flatMap((s) => {
    const archived = s.archived_at === null ? null : periodOf(new Date(s.archived_at));
    const periods = billablePeriods(s.start_period, s.end_period, archived, lastDuePeriod(now, s.billing_day)).filter((p) => s.last === null || p > s.last);
    if (periods.length === 0) return [];
    const prices = parsePrices(s.prices);
    return [{ id: s.id, fp: s.fp, items: periods.map((p) => ({ p, a: shareAmountCents(priceAt(prices, p), s.kind, s.value) })) }];
  });
  if (pending.length === 0) return null;
  return stmt(
    db,
    `INSERT OR IGNORE INTO charges (share_id, period, amount_cents)
     SELECT s.id, it.value ->> '$.p', it.value ->> '$.a'
     FROM json_each(?) j JOIN json_each(j.value, '$.items') it
     JOIN shares s ON s.id = j.value ->> '$.id' JOIN products p ON p.id = s.product_id
     WHERE ${FINGERPRINT} = j.value ->> '$.fp'`,
    JSON.stringify(pending),
  );
}

/** Totales del usuario y avisos sin leer; `pre` se ejecuta antes en el mismo batch (p. ej. el INSERT de cargos pendientes). */
export async function totalsFor(db: Db, userId: number, pre: Stmt[] = []): Promise<{ totals: Totals; unread: number }> {
  const [r] = after(await db.batch([...pre, stmt(
    db,
    `SELECT
       (SELECT coalesce(sum(c.amount_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
        WHERE s.user_id = ?1 AND c.paid_at IS NULL) AS owes,
       (SELECT coalesce(sum(c.amount_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
        JOIN products p ON p.id = s.product_id WHERE p.owner_id = ?1 AND c.paid_at IS NULL) AS owed,
       (SELECT count(*) FROM notifications WHERE user_id = ?1 AND read_at IS NULL) AS unread`,
    userId,
  )]), pre) as [{ owes: number; owed: number; unread: number }[]];
  const row = r![0]!;
  return { totals: { owesCents: row.owes, owedCents: row.owed }, unread: row.unread };
}

/** Regla 14: saldos por grupo (de los grupos del usuario) en los productos del grupo que ve. */
export const groupTotalsSql = (where: string) =>
  `SELECT p.group_id,
          coalesce(sum(CASE WHEN s.user_id = ?1 THEN c.amount_cents END), 0) AS owes,
          coalesce(sum(CASE WHEN p.owner_id = ?1 THEN c.amount_cents END), 0) AS owed
   FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
   WHERE c.paid_at IS NULL AND (s.user_id = ?1 OR p.owner_id = ?1)
     AND p.group_id IN (SELECT group_id FROM group_members WHERE user_id = ?1) ${where}
   GROUP BY p.group_id`;

// ---- Vistas (regla 9) ----

type ProductJoinRow = ProductRow & { owner_username: string; owner_avatar: string | null; group_name: string | null; prices: string };
/** unpaid_*: cargos no pagados; since/months excluyen los condonados (importe 0, regla 23). */
type ShareJoinRow = {
  id: number; product_id: number; owner_id: number; user_id: number; kind: ShareKind; value: number;
  end_period: string | null; username: string; avatar_updated_at: string | null; unpaid_cents: number;
  unpaid_since: string | null; unpaid_months: number;
};
/** Cargo con quién lo marcó (LEFT JOIN users m ON m.id = c.paid_marked_by). */
export type ChargeViewRow = {
  id: number; period: string; amount_cents: number; paid_at: string | null;
  paid_marked_by: number | null; marker: string | null; marker_avatar: string | null;
};
type ChargeJoinRow = ChargeViewRow & { share_id: number };

/** Regla 8: `any` = el que mira es propietario o admin (desmarca cualquiera); si no, solo lo que marcó él. */
export function toCharge(c: ChargeViewRow, any: boolean, viewerId: number): Charge {
  const paid = c.paid_at !== null;
  return {
    id: c.id,
    period: c.period,
    amountCents: c.amount_cents,
    paidAt: c.paid_at,
    paidBy: paid && c.paid_marked_by !== null && c.marker !== null
      ? toUserPublic({ id: c.paid_marked_by, username: c.marker, avatar_updated_at: c.marker_avatar })
      : null,
    canUnpay: paid && (any || c.paid_marked_by === viewerId),
  };
}

/** Pagados que se muestran por share en el detalle (regla 8). */
export const PAID_SHOWN = 12;

const VISIBLE = '(p.owner_id = ?1 OR EXISTS (SELECT 1 FROM shares v WHERE v.product_id = p.id AND v.user_id = ?1))';
/**
 * Regla 19. `Bypass`: true → sin filtro de visibilidad (`?1 = ?1` mantiene el parámetro en uso); o una condición SQL
 * que lo quita solo cuando se cumple (p. ej. que el admin no sea miembro del grupo ?2).
 */
type Bypass = boolean | string;
const bypassSql = (admin: Bypass) => (admin === true ? '?1 = ?1' : admin);
const visible = (admin: Bypass) => (admin ? `(${bypassSql(admin)} OR ${VISIBLE})` : VISIBLE);
/** Admin que no es miembro del grupo ?2: ve todos sus productos. Si es miembro, el grupo se ve como siempre (regla 13). */
const NOT_MEMBER = 'NOT EXISTS (SELECT 1 FROM group_members gm2 WHERE gm2.group_id = ?2 AND gm2.user_id = ?1)';

/** El grupo solo se muestra a sus miembros (regla 13), salvo al admin. */
const productsSql = (where: string, admin: Bypass = false) =>
  `SELECT p.id, p.owner_id, p.name, p.monthly_cost_cents, p.billing_day, p.group_id, p.image_updated_at, p.start_period, p.archived_at,
          o.username AS owner_username, o.avatar_updated_at AS owner_avatar, ${pricesSql('p')} AS prices,
          ${admin ? 'g.name' : 'CASE WHEN EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = p.group_id AND gm.user_id = ?1) THEN g.name END'} AS group_name
   FROM products p JOIN users o ON o.id = p.owner_id LEFT JOIN groups g ON g.id = p.group_id WHERE ${visible(admin)} ${where}
   ORDER BY p.name COLLATE NOCASE, p.id`;

/** El propietario (y el admin) ve todas las shares; el participante, solo la suya. Saldo agregado con GROUP BY. */
const sharesSql = (where: string, admin: Bypass = false) =>
  `SELECT s.id, s.product_id, p.owner_id, s.user_id, s.kind, s.value, s.end_period, u.username, u.avatar_updated_at,
          coalesce(sum(c.amount_cents), 0) AS unpaid_cents,
          min(CASE WHEN c.amount_cents > 0 THEN c.period END) AS unpaid_since,
          count(CASE WHEN c.amount_cents > 0 THEN 1 END) AS unpaid_months
   FROM shares s JOIN products p ON p.id = s.product_id JOIN users u ON u.id = s.user_id
   LEFT JOIN charges c ON c.share_id = s.id AND c.paid_at IS NULL
   WHERE (${admin ? `${bypassSql(admin)} OR ` : ''}p.owner_id = ?1 OR s.user_id = ?1) ${where} GROUP BY s.id ORDER BY s.id`;

export type ProductView = { detail: ProductDetail; summary: ProductSummary; listed: boolean };

/**
 * `asOwner` (admin, regla 19): vista de propietario con todas las shares e isOwner true aunque no lo sea;
 * myDebtCents sigue siendo la deuda propia si además participa. Sin `asOwner`, `shareRows` ya viene filtrado (sharesSql).
 */
type ChargesByShare = { unpaid: Map<number, Charge[]>; paid: Map<number, Charge[]> };
const NO_CHARGES: ChargesByShare = { unpaid: new Map(), paid: new Map() };

function buildView(p: ProductJoinRow, shareRows: ShareJoinRow[], charges: ChargesByShare, viewerId: number, now: Date, asOwner = false): ProductView {
  const owns = p.owner_id === viewerId;
  const isOwner = owns || asOwner;
  const prices = parsePrices(p.prices);
  const cost = currentPrice(prices, now, p.billing_day);
  const shares: ShareDetail[] = [];
  let activeAssigned = 0;
  let myShareActive = false;
  for (const s of shareRows) {
    const monthlyCents = shareAmountCents(cost, s.kind, s.value);
    const active = s.end_period === null;
    if (active) activeAssigned += monthlyCents;
    if (s.user_id === viewerId) myShareActive = active;
    // Al propietario se le muestran las shares activas y las ya quitadas que aún deben algo.
    if (isOwner && !active && s.unpaid_cents === 0) continue;
    shares.push({
      id: s.id,
      user: toUserPublic({ id: s.user_id, username: s.username, avatar_updated_at: s.avatar_updated_at }),
      kind: s.kind,
      value: s.value,
      monthlyCents,
      unpaidCents: s.unpaid_cents,
      unpaid: charges.unpaid.get(s.id) ?? [],
      unpaidSince: s.unpaid_since,
      paid: charges.paid.get(s.id) ?? [],
    });
  }

  // Regla 9: el participante solo ve su share (sharesSql ya filtra); `mine` es la suya.
  const mine = owns ? undefined : shareRows.find((s) => s.user_id === viewerId);
  const myDebtCents = owns ? null : asOwner ? (mine ? mine.unpaid_cents : null) : (mine?.unpaid_cents ?? 0);
  const base = {
    id: p.id,
    name: p.name,
    monthlyCostCents: cost,
    billingDay: p.billing_day,
    group: p.group_name !== null && p.group_id !== null ? { id: p.group_id, name: p.group_name } : null,
    imageVersion: p.image_updated_at,
    owner: toUserPublic({ id: p.owner_id, username: p.owner_username, avatar_updated_at: p.owner_avatar }),
    isOwner,
    archived: p.archived_at !== null,
    ownerPartCents: isOwner ? cost - activeAssigned : null,
    myDebtCents,
    myDebtSince: mine ? mine.unpaid_since : null,
    myDebtMonths: mine ? mine.unpaid_months : 0,
  };
  const owedBy = isOwner ? shares.map((s) => {
    const row = shareRows.find((r) => r.id === s.id)!;
    return { user: s.user, cents: s.unpaidCents, since: row.unpaid_since, months: row.unpaid_months };
  }) : [];
  const hasDebt = isOwner ? owedBy.some((o) => o.cents > 0) : (myDebtCents ?? 0) > 0;
  const listed = hasDebt || (!base.archived && (isOwner || myShareActive));
  return { detail: { ...base, shares, prices }, summary: { ...base, owedBy }, listed };
}

/**
 * Lecturas de listViews, para añadirlas a un batch (`groupId`: solo los productos de ese grupo).
 * `admin`: todos los productos; con `groupId`, solo si el admin no es miembro del grupo.
 */
export function listStatements(db: Db, viewerId: number, groupId: number | null = null, admin = false): Stmt[] {
  const where = groupId === null ? '' : 'AND p.group_id = ?2';
  const params = groupId === null ? [viewerId] : [viewerId, groupId];
  const bypass: Bypass = admin && (groupId === null ? true : NOT_MEMBER);
  return [stmt(db, productsSql(where, bypass), ...params), stmt(db, sharesSql(where, bypass), ...params)];
}

/**
 * Vistas a partir de los resultados de listStatements. Con `admin` (lecturas sin filtrar): los productos en los que el
 * usuario es propietario o participante se ven como siempre y el resto en vista de propietario (asOwner).
 */
export function buildList(results: unknown[][], viewerId: number, now: Date, admin = false): { views: ProductView[]; totals: Totals } {
  const [products, shares] = results as [ProductJoinRow[], ShareJoinRow[]];
  const byProduct = Map.groupBy(shares, (s) => s.product_id);
  const totals: Totals = { owesCents: 0, owedCents: 0 };
  for (const s of shares) {
    if (s.user_id === viewerId) totals.owesCents += s.unpaid_cents;
    if (s.owner_id === viewerId) totals.owedCents += s.unpaid_cents;
  }
  const views = products.map((p) => {
    const rows = byProduct.get(p.id) ?? [];
    if (!admin || p.owner_id === viewerId) return buildView(p, rows, NO_CHARGES, viewerId, now);
    const mine = rows.filter((s) => s.user_id === viewerId);
    return mine.length > 0 ? buildView(p, mine, NO_CHARGES, viewerId, now) : buildView(p, rows, NO_CHARGES, viewerId, now, true);
  });
  return { views, totals };
}

/**
 * GET /products: productos visibles con saldos y totales, en un único batch de lectura.
 * `pre` son escrituras que deben aplicarse en la misma transacción, justo antes de leer.
 */
export async function listViews(db: Db, viewerId: number, now: Date, pre: Stmt[] = []): Promise<{ views: ProductView[]; totals: Totals }> {
  return buildList(after(await db.batch([...pre, ...listStatements(db, viewerId)]), pre), viewerId, now);
}

/**
 * Detalle de un producto visible para el usuario, o null (→ 404). Un único batch (más `pre`).
 * `admin`: cualquier producto, en vista de propietario (asOwner).
 */
export async function detailView(db: Db, viewerId: number, productId: number, now: Date, pre: Stmt[] = [], admin = false): Promise<ProductView | null> {
  const chargeCols = `c.id, c.share_id, c.period, c.amount_cents, c.paid_at, c.paid_marked_by, m.username AS marker, m.avatar_updated_at AS marker_avatar`;
  const chargeFrom = `FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id LEFT JOIN users m ON m.id = c.paid_marked_by
         WHERE s.product_id = ?2 AND ${admin ? '(?1 = ?1)' : '(p.owner_id = ?1 OR s.user_id = ?1)'}`;
  const [products, shares, unpaidRows, paidRows] = after(
    await db.batch([
      ...pre,
      stmt(db, productsSql('AND p.id = ?2', admin), viewerId, productId),
      stmt(db, sharesSql('AND s.product_id = ?2', admin), viewerId, productId),
      // Los condonados (importe 0, regla 23) no son pendientes: no salen en `unpaid` (sí en `paid`, como liquidados).
      stmt(db, `SELECT ${chargeCols} ${chargeFrom} AND c.paid_at IS NULL AND c.amount_cents > 0 ORDER BY c.period`, viewerId, productId),
      // Últimos liquidados de cada share (del más reciente al más antiguo), en la misma consulta para todas: los pagados
      // y los condonados (importe 0, sin pagar: paidAt null, canUnpay false).
      stmt(
        db,
        `SELECT * FROM (
           SELECT ${chargeCols}, row_number() OVER (PARTITION BY c.share_id ORDER BY c.period DESC, c.id DESC) AS rn
           ${chargeFrom} AND (c.paid_at IS NOT NULL OR c.amount_cents = 0)
         ) WHERE rn <= ?3 ORDER BY share_id, rn`,
        viewerId, productId, PAID_SHOWN,
      ),
    ]),
    pre,
  ) as [ProductJoinRow[], ShareJoinRow[], ChargeJoinRow[], ChargeJoinRow[]];
  const p = products[0];
  if (!p) return null;
  const any = admin || p.owner_id === viewerId;
  const byShare = (rows: ChargeJoinRow[]) =>
    new Map([...Map.groupBy(rows, (c) => c.share_id)].map(([k, list]) => [k, list.map((c) => toCharge(c, any, viewerId))]));
  return buildView(p, shares, { unpaid: byShare(unpaidRows), paid: byShare(paidRows) }, viewerId, now, admin);
}

/** Producto visible (propietario o participante, actual o pasado; cualquiera para el admin), sin vistas; null si no. */
export function findVisibleProduct(db: Db, productId: number, userId: number, admin = false): Promise<(ProductRow & { prices: string }) | null> {
  return first<ProductRow & { prices: string }>(
    db,
    `SELECT p.id, p.owner_id, p.name, p.monthly_cost_cents, p.billing_day, p.group_id, p.image_updated_at, p.start_period, p.archived_at,
            ${pricesSql('p')} AS prices
     FROM products p WHERE p.id = ?2 AND ${visible(admin)}`,
    userId, productId,
  );
}

/** GET /admin/products: todos los productos (listStatements con admin) en vista de propietario, con nº de participantes y deuda. */
export function buildAdminList(results: unknown[][], viewerId: number, now: Date): (ProductSummary & { participants: number; debtCents: number })[] {
  const [products, shares] = results as [ProductJoinRow[], ShareJoinRow[]];
  const byProduct = Map.groupBy(shares, (s) => s.product_id);
  return products.map((p) => {
    const rows = byProduct.get(p.id) ?? [];
    return {
      ...buildView(p, rows, NO_CHARGES, viewerId, now, true).summary,
      participants: rows.filter((s) => s.end_period === null).length,
      debtCents: rows.reduce((n, s) => n + s.unpaid_cents, 0),
    };
  });
}
