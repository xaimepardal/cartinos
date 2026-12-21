import {
  addMonths,
  billablePeriods,
  daysInMonth,
  lastDuePeriod,
  localDate,
  periodOf,
  priceAt,
  shareAmountCents,
  type Charge,
  type Period,
  type PricePoint,
  type ProductDetail,
  type ProductSummary,
  type ShareDetail,
  type ShareKind,
  type Totals,
} from '@colegas/shared';
import { first, stmt, type Db, type Stmt, type StmtResult } from './d1.ts';
import { toUserPublic, type ProductRow, type UserRow } from './model.ts';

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

/** Parámetros de dueSql para `now`: día de hoy (Madrid), días de este mes, este mes y el anterior. */
export function dueParams(now: Date): [number, number, Period, Period] {
  const { period, day } = localDate(now);
  return [day, daysInMonth(period), period, addMonths(period, -1)];
}

/** lastDuePeriod(now, alias.billing_day) en SQL, con los parámetros ?i … ?i+3 = dueParams(now). */
export const dueSql = (alias: string, i: number) =>
  `(CASE WHEN ?${i} >= min(${alias}.billing_day, ?${i + 1}) THEN ?${i + 2} ELSE ?${i + 3} END)`;

/** Saldo a favor de la share `alias` (regla 31): abonos − lo ya usado en cargos. */
export const creditSql = (alias: string) =>
  `(${alias}.credit_cents - (SELECT coalesce(sum(cc.from_credit_cents), 0) FROM charges cc WHERE cc.share_id = ${alias}.id))`;

/** Precio vigente hoy: el del mes del último día de pago ya llegado (antes del primer tramo, el primero). */
export const currentPrice = (prices: PricePoint[], now: Date, billingDay: number): number => priceAt(prices, lastDuePeriod(now, billingDay));

/** Huella de lo que determina los cargos de una share; si cambia entre lectura y escritura, no se inserta. */
const FINGERPRINT = `s.kind || ':' || s.value || ':' || s.start_period || ':' || coalesce(s.end_period, '') || ':' ||
  ${pricesSql('p')} || ':' || coalesce(p.archived_at, '')`;

export type SyncRow = {
  id: number; product_id: number; user_id: number; kind: ShareKind; value: number;
  start_period: string; end_period: string | null; prices: string; archived_at: string | null; billing_day: number;
  last: string | null; fp: string;
  /** Regla 31: saldo a favor y si hay diferencias por subida de precio de meses adelantados que ya vencieron. */
  credit: number; due_diff: number;
};

/**
 * Shares de todos los productos que ve el usuario (propios o en los que participa), con su último cargo hasta el mes en
 * curso (los meses futuros pagados por adelantado no cuentan: si se desmarca uno, el hueco se rellena al vencer).
 * Con `userId` null, las de todos los productos (cron). `also` añade un producto (admin, regla 19).
 */
export function readSync(db: Db, userId: number | null, now: Date, also: { productId?: number } = {}): Promise<SyncRow[]> {
  return db.prepare(
    `SELECT s.id, s.product_id, s.user_id, s.kind, s.value, s.start_period, s.end_period,
            ${pricesSql('p')} AS prices, p.archived_at, p.billing_day,
            (SELECT max(period) FROM charges c WHERE c.share_id = s.id AND c.period <= ${dueSql('p', 3)}) AS last, ${FINGERPRINT} AS fp,
            ${creditSql('s')} AS credit,
            EXISTS (SELECT 1 FROM charges c WHERE c.share_id = s.id AND c.paid_at IS NOT NULL AND c.paid_cents < c.amount_cents
                    AND c.period <= ${dueSql('p', 3)}) AS due_diff
     FROM shares s JOIN products p ON p.id = s.product_id
     WHERE ?1 IS NULL OR p.owner_id = ?1 OR p.id IN (SELECT product_id FROM shares WHERE user_id = ?1) OR p.id = ?2`,
  ).bind(userId, also.productId ?? null, ...dueParams(now)).all<SyncRow>().then((r) => r.results);
}

/**
 * Regla 31: el saldo a favor de las shares `shareIds` cubre lo pendiente más antiguo (cargos con importe > pagado, también
 * las diferencias de meses futuros), aunque sea en parte. Un cargo que queda cubierto pasa a pagado (sin quién lo marcó).
 * Calculado con el estado de la transacción: idempotente y sin carreras.
 */
export function creditApply(db: Db, shareIds: number[], now: Date): Stmt {
  return stmt(
    db,
    `WITH a AS (SELECT s.id AS sid, ${creditSql('s')} AS avail FROM shares s WHERE s.id IN (SELECT value FROM json_each(?1))),
     t AS (SELECT c.id, min(c.amount_cents - c.paid_cents, a.avail - coalesce(sum(c.amount_cents - c.paid_cents)
             OVER (PARTITION BY c.share_id ORDER BY c.period, c.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)) AS take
           FROM charges c JOIN a ON a.sid = c.share_id WHERE a.avail > 0 AND c.amount_cents > c.paid_cents)
     UPDATE charges SET paid_cents = charges.paid_cents + t.take, from_credit_cents = charges.from_credit_cents + t.take,
       paid_at = coalesce(charges.paid_at, CASE WHEN charges.paid_cents + t.take >= charges.amount_cents THEN ?2 END)
     FROM t WHERE charges.id = t.id AND t.take > 0`,
    JSON.stringify(shareIds), now.toISOString(),
  );
}

/**
 * Regla 31: nuevo importe de cargos (`s` share, `p` mes, `a` importe) conservando lo pagado. Solo los no ajustados a mano
 * (regla 23) y, hasta el mes en curso `current`, solo los no pagados (regla 6). Si lo pagado supera el importe nuevo, el
 * exceso pagado a mano pasa al saldo a favor (lo que venía del saldo vuelve a él solo). Dos sentencias, en este orden,
 * para el mismo batch; después conviene un creditApply.
 */
export function repriceStatements(db: Db, items: { s: number; p: Period; a: number }[], current: Period, now: Date): Stmt[] {
  if (items.length === 0) return [];
  const t = `WITH t AS (
    SELECT c.id, c.share_id, c.paid_cents AS paid, c.from_credit_cents AS fc, j.value ->> '$.a' AS a
    FROM json_each(?1) j JOIN charges c ON c.share_id = j.value ->> '$.s' AND c.period = j.value ->> '$.p'
    WHERE c.adjusted_at IS NULL AND (c.period > ?2 OR c.paid_at IS NULL) AND c.amount_cents != j.value ->> '$.a')`;
  const json = JSON.stringify(items);
  return [
    stmt(db, `${t} UPDATE shares SET credit_cents = shares.credit_cents + x.extra
              FROM (SELECT share_id, sum((paid - fc) - (min(paid, a) - min(fc, paid, a))) AS extra FROM t GROUP BY share_id) x
              WHERE shares.id = x.share_id AND x.extra > 0`, json, current),
    stmt(db, `${t} UPDATE charges SET amount_cents = t.a, paid_cents = min(t.paid, t.a), from_credit_cents = min(t.fc, t.paid, t.a),
                paid_at = CASE WHEN charges.paid_at IS NULL AND t.a > 0 AND t.paid >= t.a THEN ?3 ELSE charges.paid_at END
              FROM t WHERE charges.id = t.id`, json, current, now.toISOString()),
  ];
}

/**
 * Regla 31: meses pagados por adelantado (posteriores al mes en curso) de las shares `shareIds` que ya no se van a cobrar
 * (archivar, quitar al participante): lo pagado a mano pasa al saldo a favor ("a devolver") y los cargos se borran.
 * Dos sentencias, en este orden.
 */
export function refundAheadStatements(db: Db, shareIds: number[], now: Date): Stmt[] {
  const ahead = `c.share_id IN (SELECT value FROM json_each(?1)) AND c.period > (SELECT ${dueSql('p', 2)} FROM shares s JOIN products p ON p.id = s.product_id WHERE s.id = c.share_id)`;
  const json = JSON.stringify(shareIds);
  return [
    stmt(db, `UPDATE shares SET credit_cents = shares.credit_cents + x.extra
              FROM (SELECT c.share_id, sum(c.paid_cents - c.from_credit_cents) AS extra FROM charges c WHERE ${ahead} GROUP BY c.share_id) x
              WHERE shares.id = x.share_id`, json, ...dueParams(now)),
    stmt(db, `DELETE FROM charges AS c WHERE ${ahead}`, json, ...dueParams(now)),
  ];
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

/**
 * Escrituras de la sincronización perezosa, para el principio de un batch (vacío si no hay nada que hacer):
 * cargos que faltan (regla 5), saldo a favor sobre lo pendiente y diferencias de meses adelantados que vencen, que pasan
 * a deuda (paid_at null, regla 31). Idempotentes.
 */
export function syncWrites(db: Db, rows: SyncRow[], now: Date): Stmt[] {
  const credit = [...new Set(rows.filter((r) => r.credit > 0).map((r) => r.id))];
  const due = [...new Set(rows.filter((r) => r.due_diff).map((r) => r.id))];
  const out: Stmt[] = [];
  const insert = chargesInsert(db, rows, now);
  if (insert) out.push(insert);
  if (credit.length > 0) out.push(creditApply(db, credit, now));
  if (due.length > 0) {
    out.push(stmt(
      db,
      `UPDATE charges AS c SET paid_at = NULL, paid_marked_by = NULL
       WHERE c.share_id IN (SELECT value FROM json_each(?1)) AND c.paid_at IS NOT NULL AND c.paid_cents < c.amount_cents
         AND c.period <= (SELECT ${dueSql('p', 2)} FROM shares s JOIN products p ON p.id = s.product_id WHERE s.id = c.share_id)`,
      JSON.stringify(due), ...dueParams(now),
    ));
  }
  return out;
}

/** Totales del usuario y avisos sin leer; `pre` se ejecuta antes en el mismo batch (p. ej. el INSERT de cargos pendientes). */
export async function totalsFor(db: Db, userId: number, pre: Stmt[] = []): Promise<{ totals: Totals; unread: number }> {
  const [r] = after(await db.batch([...pre, stmt(
    db,
    `SELECT
       (SELECT coalesce(sum(c.amount_cents - c.paid_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
        WHERE s.user_id = ?1 AND c.paid_at IS NULL) AS owes,
       (SELECT coalesce(sum(c.amount_cents - c.paid_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
        JOIN products p ON p.id = s.product_id WHERE p.owner_id = ?1 AND c.paid_at IS NULL) AS owed,
       (SELECT count(*) FROM notifications WHERE user_id = ?1 AND read_at IS NULL) AS unread`,
    userId,
  )]), pre) as [{ owes: number; owed: number; unread: number }[]];
  const row = r![0]!;
  return { totals: { owesCents: row.owes, owedCents: row.owed }, unread: row.unread };
}

// ---- Vistas (regla 9) ----

type ProductJoinRow = ProductRow & { owner_username: string; owner_avatar: string | null; prices: string };
/**
 * unpaid_*: cargos pendientes (importe > pagado; los condonados, importe 0, no, regla 23). credit_cents: saldo a favor.
 * ahead: JSON {until, n, paid, adjust} de los meses futuros pagados por adelantado (regla 31).
 */
type ShareJoinRow = {
  id: number; product_id: number; owner_id: number; user_id: number; kind: ShareKind; value: number;
  end_period: string | null; username: string; avatar_updated_at: string | null; unpaid_cents: number;
  unpaid_since: string | null; unpaid_months: number; credit_cents: number; ahead: string;
};
type Ahead = { until: Period | null; n: number; paid: number; adjust: number };
/** Cargo con quién lo marcó (LEFT JOIN users m ON m.id = c.paid_marked_by). */
export type ChargeViewRow = {
  id: number; period: string; amount_cents: number; paid_cents: number; from_credit_cents: number; paid_at: string | null;
  paid_marked_by: number | null; marker: string | null; marker_avatar: string | null;
};
type InvitedRow = UserRow & { invitation_id: number; kind: ShareKind; value: number };
type ChargeJoinRow = ChargeViewRow & { share_id: number };

/** Pagado solo con saldo a favor (regla 31): no lo marcó nadie y no se desmarca (el saldo lo volvería a cubrir). */
const byCredit = (c: ChargeViewRow) => c.paid_marked_by === null && c.from_credit_cents > 0;

/**
 * Regla 8: `any` = el que mira es propietario o admin (desmarca cualquiera); si no, solo lo que marcó él.
 */
export function toCharge(c: ChargeViewRow, any: boolean, viewerId: number): Charge {
  const paid = c.paid_at !== null;
  return {
    id: c.id,
    period: c.period,
    amountCents: c.amount_cents,
    paidCents: c.paid_cents,
    fromCreditCents: c.from_credit_cents,
    paidAt: c.paid_at,
    paidBy: paid && c.paid_marked_by !== null && c.marker !== null
      ? toUserPublic({ id: c.paid_marked_by, username: c.marker, avatar_updated_at: c.marker_avatar })
      : null,
    canUnpay: paid && !byCredit(c) && (any || c.paid_marked_by === viewerId),
  };
}

/** Pagados que se muestran por share en el detalle (regla 8). */
export const PAID_SHOWN = 12;

const VISIBLE = '(p.owner_id = ?1 OR EXISTS (SELECT 1 FROM shares v WHERE v.product_id = p.id AND v.user_id = ?1))';
/** Regla 19: el admin no tiene filtro de visibilidad (`?1 = ?1` mantiene el parámetro en uso). */
const visible = (admin: boolean) => (admin ? `(?1 = ?1 OR ${VISIBLE})` : VISIBLE);

const productsSql = (where: string, admin = false) =>
  `SELECT p.id, p.owner_id, p.name, p.monthly_cost_cents, p.billing_day, p.image_updated_at, p.start_period, p.archived_at,
          o.username AS owner_username, o.avatar_updated_at AS owner_avatar, ${pricesSql('p')} AS prices
   FROM products p JOIN users o ON o.id = p.owner_id WHERE ${visible(admin)} ${where}
   ORDER BY p.name COLLATE NOCASE, p.id`;

/**
 * El propietario (y el admin) ve todas las shares; el participante, solo la suya. Saldo agregado con GROUP BY.
 * Parámetros: ?1 quien mira, ?2 producto (o 0), ?3–?6 dueParams.
 */
const sharesSql = (where: string, admin = false) =>
  `SELECT s.id, s.product_id, p.owner_id, s.user_id, s.kind, s.value, s.end_period, u.username, u.avatar_updated_at,
          coalesce(sum(c.amount_cents - c.paid_cents), 0) AS unpaid_cents,
          min(c.period) AS unpaid_since,
          count(c.id) AS unpaid_months,
          ${creditSql('s')} AS credit_cents,
          (SELECT json_object('until', max(x.period), 'n', count(*), 'paid', coalesce(sum(x.paid_cents), 0),
                              'adjust', coalesce(sum(x.amount_cents - x.paid_cents), 0))
           FROM charges x WHERE x.share_id = s.id AND x.period > ${dueSql('p', 3)}) AS ahead
   FROM shares s JOIN products p ON p.id = s.product_id JOIN users u ON u.id = s.user_id
   LEFT JOIN charges c ON c.share_id = s.id AND c.paid_at IS NULL AND c.amount_cents > c.paid_cents
   WHERE (${admin ? '?1 = ?1 OR ' : ''}p.owner_id = ?1 OR s.user_id = ?1) ${where} GROUP BY s.id ORDER BY s.id`;

export type ProductView = { detail: ProductDetail; summary: ProductSummary; listed: boolean };

/**
 * `asOwner` (admin, regla 19): vista de propietario con todas las shares e isOwner true aunque no lo sea;
 * myDebtCents sigue siendo la deuda propia si además participa. Sin `asOwner`, `shareRows` ya viene filtrado (sharesSql).
 */
type ChargesByShare = { unpaid: Map<number, Charge[]>; paid: Map<number, Charge[]>; ahead: Map<number, Charge[]> };
const NO_CHARGES: ChargesByShare = { unpaid: new Map(), paid: new Map(), ahead: new Map() };

function buildView(p: ProductJoinRow, shareRows: ShareJoinRow[], charges: ChargesByShare, viewerId: number, now: Date, asOwner = false): ProductView {
  const owns = p.owner_id === viewerId;
  const isOwner = owns || asOwner;
  const prices = parsePrices(p.prices);
  const cost = currentPrice(prices, now, p.billing_day);
  const shares: ShareDetail[] = [];
  let activeAssigned = 0;
  let myShareActive = false;
  const archived = p.archived_at !== null;
  const aheadOf = new Map(shareRows.map((s) => [s.id, JSON.parse(s.ahead) as Ahead]));
  for (const s of shareRows) {
    const monthlyCents = shareAmountCents(cost, s.kind, s.value);
    const active = s.end_period === null;
    if (active) activeAssigned += monthlyCents;
    if (s.user_id === viewerId) myShareActive = active;
    // Al propietario se le muestran las shares activas y las ya quitadas que aún deben algo o tienen saldo a devolver.
    if (isOwner && !active && s.unpaid_cents === 0 && s.credit_cents === 0) continue;
    const ahead = aheadOf.get(s.id)!;
    shares.push({
      id: s.id,
      user: toUserPublic({ id: s.user_id, username: s.username, avatar_updated_at: s.avatar_updated_at }),
      kind: s.kind,
      value: s.value,
      active,
      monthlyCents,
      unpaidCents: s.unpaid_cents,
      unpaid: charges.unpaid.get(s.id) ?? [],
      creditCents: s.credit_cents,
      creditToRefund: s.credit_cents > 0 && (!active || archived),
      ahead: charges.ahead.get(s.id) ?? [],
      aheadCents: ahead.paid,
      adjustCents: ahead.adjust,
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
    imageVersion: p.image_updated_at,
    owner: toUserPublic({ id: p.owner_id, username: p.owner_username, avatar_updated_at: p.owner_avatar }),
    isOwner,
    archived: p.archived_at !== null,
    ownerPartCents: isOwner ? cost - activeAssigned : null,
    myDebtCents,
    myDebtSince: mine ? mine.unpaid_since : null,
    myDebtMonths: mine ? mine.unpaid_months : 0,
    myCreditCents: mine ? mine.credit_cents : 0,
    myCreditToRefund: mine ? mine.credit_cents > 0 && (mine.end_period !== null || archived) : false,
    myAheadUntil: mine ? aheadOf.get(mine.id)!.until : null,
    myAheadMonths: mine ? aheadOf.get(mine.id)!.n : 0,
  };
  const owedBy = isOwner ? shares.map((s) => {
    const row = shareRows.find((r) => r.id === s.id)!;
    const ahead = aheadOf.get(s.id)!;
    return {
      user: s.user, cents: s.unpaidCents, since: row.unpaid_since, months: row.unpaid_months,
      creditCents: s.creditCents, creditToRefund: s.creditToRefund, aheadUntil: ahead.until, aheadMonths: ahead.n,
    };
  }) : [];
  const hasDebt = isOwner ? owedBy.some((o) => o.cents > 0 || o.creditCents > 0) : (myDebtCents ?? 0) > 0 || base.myCreditCents > 0;
  const listed = hasDebt || (!base.archived && (isOwner || myShareActive));
  return { detail: { ...base, shares, invited: [], prices }, summary: { ...base, owedBy }, listed };
}

/** Lecturas de listViews, para añadirlas a un batch. `admin`: todos los productos. */
export function listStatements(db: Db, viewerId: number, now: Date, admin = false): Stmt[] {
  return [stmt(db, productsSql('', admin), viewerId), stmt(db, sharesSql('', admin), viewerId, 0, ...dueParams(now))];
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
  return buildList(after(await db.batch([...pre, ...listStatements(db, viewerId, now)]), pre), viewerId, now);
}

/**
 * Detalle de un producto visible para el usuario, o null (→ 404). Un único batch (más `pre`).
 * `admin`: cualquier producto, en vista de propietario (asOwner).
 */
export async function detailView(db: Db, viewerId: number, productId: number, now: Date, pre: Stmt[] = [], admin = false): Promise<ProductView | null> {
  const chargeCols = `c.id, c.share_id, c.period, c.amount_cents, c.paid_cents, c.from_credit_cents, c.paid_at, c.paid_marked_by,
    m.username AS marker, m.avatar_updated_at AS marker_avatar`;
  const due = dueParams(now);
  const chargeFrom = `FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id LEFT JOIN users m ON m.id = c.paid_marked_by
         WHERE s.product_id = ?2 AND ${admin ? '(?1 = ?1)' : '(p.owner_id = ?1 OR s.user_id = ?1)'}`;
  const [products, shares, unpaidRows, paidRows, aheadRows, invitedRows] = after(
    await db.batch([
      ...pre,
      stmt(db, productsSql('AND p.id = ?2', admin), viewerId, productId),
      stmt(db, sharesSql('AND s.product_id = ?2', admin), viewerId, productId, ...due),
      // Los condonados (importe 0, regla 23) no son pendientes: no salen en `unpaid` (sí en `paid`, como liquidados).
      stmt(db, `SELECT ${chargeCols} ${chargeFrom} AND c.paid_at IS NULL AND c.amount_cents > c.paid_cents ORDER BY c.period`, viewerId, productId),
      // Últimos liquidados de cada share hasta el mes en curso (del más reciente al más antiguo), en la misma consulta para
      // todas: los pagados y los condonados (importe 0, sin pagar: paidAt null, canUnpay false).
      stmt(
        db,
        `SELECT * FROM (
           SELECT ${chargeCols}, row_number() OVER (PARTITION BY c.share_id ORDER BY c.period DESC, c.id DESC) AS rn
           ${chargeFrom} AND (c.paid_at IS NOT NULL OR c.amount_cents = 0) AND c.period <= ${dueSql('p', 4)}
         ) WHERE rn <= ?3 ORDER BY share_id, rn`,
        viewerId, productId, PAID_SHOWN, ...due,
      ),
      // Regla 31: meses futuros pagados por adelantado (todos: como mucho 24 por share).
      stmt(db, `SELECT ${chargeCols} ${chargeFrom} AND c.period > ${dueSql('p', 3)} ORDER BY c.period`, viewerId, productId, ...due),
      // Regla 35: invitaciones sin responder, solo para el propietario (y el admin).
      stmt(db, `SELECT i.id AS invitation_id, i.share_kind AS kind, i.share_value AS value, u.id, u.username, u.avatar_updated_at
                FROM invitations i JOIN products p ON p.id = i.product_id JOIN users u ON u.id = i.user_id
                WHERE i.product_id = ?2 AND ${admin ? '?1 = ?1' : 'p.owner_id = ?1'} ORDER BY i.id`, viewerId, productId),
    ]),
    pre,
  ) as [ProductJoinRow[], ShareJoinRow[], ChargeJoinRow[], ChargeJoinRow[], ChargeJoinRow[], InvitedRow[]];
  const p = products[0];
  if (!p) return null;
  const any = admin || p.owner_id === viewerId;
  const byShare = (rows: ChargeJoinRow[]) =>
    new Map([...Map.groupBy(rows, (c) => c.share_id)].map(([k, list]) => [k, list.map((c) => toCharge(c, any, viewerId))]));
  const view = buildView(p, shares, { unpaid: byShare(unpaidRows), paid: byShare(paidRows), ahead: byShare(aheadRows) }, viewerId, now, admin);
  view.detail.invited = invitedRows.map((i) => ({
    id: i.invitation_id, user: toUserPublic(i), kind: i.kind, value: i.value, monthlyCents: shareAmountCents(view.detail.monthlyCostCents, i.kind, i.value),
  }));
  return view;
}

/** Producto visible (propietario o participante, actual o pasado; cualquiera para el admin), sin vistas; null si no. */
export function findVisibleProduct(db: Db, productId: number, userId: number, admin = false): Promise<(ProductRow & { prices: string }) | null> {
  return first<ProductRow & { prices: string }>(
    db,
    `SELECT p.id, p.owner_id, p.name, p.monthly_cost_cents, p.billing_day, p.image_updated_at, p.start_period, p.archived_at,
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
