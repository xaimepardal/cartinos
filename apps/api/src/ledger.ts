import {
  billablePeriods,
  periodOf,
  shareAmountCents,
  type Charge,
  type ProductDetail,
  type ProductSummary,
  type ShareDetail,
  type ShareKind,
  type Totals,
} from '@cartinos/shared';
import { first, stmt, type Db, type Stmt, type StmtResult } from './d1.ts';
import { toUserPublic, type ProductRow } from './model.ts';

/** Resultados de un batch sin los de las sentencias previas `pre`. */
const after = (results: StmtResult[], pre: Stmt[]) => results.slice(pre.length).map((r) => r.results);

/** Huella de lo que determina los cargos de una share; si cambia entre lectura y escritura, no se inserta. */
const FINGERPRINT = `s.kind || ':' || s.value || ':' || s.start_period || ':' || coalesce(s.end_period, '') || ':' ||
  p.monthly_cost_cents || ':' || coalesce(p.archived_at, '')`;

export type SyncRow = {
  id: number; product_id: number; user_id: number; kind: ShareKind; value: number;
  start_period: string; end_period: string | null; cost: number; archived_at: string | null;
  last: string | null; fp: string;
};

/** Shares de todos los productos que ve el usuario (propios o en los que participa), con su último cargo. */
export function readSync(db: Db, userId: number): Promise<SyncRow[]> {
  return db.prepare(
    `SELECT s.id, s.product_id, s.user_id, s.kind, s.value, s.start_period, s.end_period,
            p.monthly_cost_cents AS cost, p.archived_at,
            (SELECT max(period) FROM charges c WHERE c.share_id = s.id) AS last, ${FINGERPRINT} AS fp
     FROM shares s JOIN products p ON p.id = s.product_id
     WHERE p.owner_id = ?1 OR p.id IN (SELECT product_id FROM shares WHERE user_id = ?1)`,
  ).bind(userId).all<SyncRow>().then((r) => r.results);
}

/**
 * Regla 5: todos los INSERT OR IGNORE de cargos que faltan hasta el mes actual, en una sola sentencia
 * (json_each), o null si no falta ninguno. Idempotente; para ejecutarla sola o al principio de un batch.
 */
export function chargesInsert(db: Db, rows: SyncRow[], now: Date): Stmt | null {
  const current = periodOf(now);
  const pending = rows.flatMap((s) => {
    const archived = s.archived_at === null ? null : periodOf(new Date(s.archived_at));
    const periods = billablePeriods(s.start_period, s.end_period, archived, current).filter((p) => s.last === null || p > s.last);
    return periods.length ? [{ id: s.id, fp: s.fp, amount: shareAmountCents(s.cost, s.kind, s.value), periods }] : [];
  });
  if (pending.length === 0) return null;
  return stmt(
    db,
    `INSERT OR IGNORE INTO charges (share_id, period, amount_cents)
     SELECT s.id, per.value, j.value ->> '$.amount'
     FROM json_each(?) j JOIN json_each(j.value, '$.periods') per
     JOIN shares s ON s.id = j.value ->> '$.id' JOIN products p ON p.id = s.product_id
     WHERE ${FINGERPRINT} = j.value ->> '$.fp'`,
    JSON.stringify(pending),
  );
}

/** Totales del usuario; `pre` se ejecuta antes en el mismo batch (p. ej. el INSERT de cargos pendientes). */
export async function totalsFor(db: Db, userId: number, pre: Stmt[] = []): Promise<Totals> {
  const [r] = after(await db.batch([...pre, stmt(
    db,
    `SELECT
       (SELECT coalesce(sum(c.amount_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
        WHERE s.user_id = ?1 AND c.paid_at IS NULL) AS owes,
       (SELECT coalesce(sum(c.amount_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
        JOIN products p ON p.id = s.product_id WHERE p.owner_id = ?1 AND c.paid_at IS NULL) AS owed`,
    userId,
  )]), pre) as [{ owes: number; owed: number }[]];
  return { owesCents: r![0]!.owes, owedCents: r![0]!.owed };
}

// ---- Vistas (regla 9) ----

type ProductJoinRow = ProductRow & { owner_username: string; owner_avatar: string | null };
type ShareJoinRow = {
  id: number; product_id: number; owner_id: number; user_id: number; kind: ShareKind; value: number;
  end_period: string | null; username: string; avatar_updated_at: string | null; unpaid_cents: number;
};
type ChargeJoinRow = { id: number; share_id: number; period: string; amount_cents: number };

const VISIBLE = '(p.owner_id = ?1 OR EXISTS (SELECT 1 FROM shares v WHERE v.product_id = p.id AND v.user_id = ?1))';

const productsSql = (where: string) =>
  `SELECT p.id, p.owner_id, p.name, p.monthly_cost_cents, p.image_updated_at, p.start_period, p.archived_at,
          o.username AS owner_username, o.avatar_updated_at AS owner_avatar
   FROM products p JOIN users o ON o.id = p.owner_id WHERE ${VISIBLE} ${where}
   ORDER BY p.name COLLATE NOCASE, p.id`;

/** El propietario ve todas las shares; el participante, solo la suya. Saldo agregado con GROUP BY. */
const sharesSql = (where: string) =>
  `SELECT s.id, s.product_id, p.owner_id, s.user_id, s.kind, s.value, s.end_period, u.username, u.avatar_updated_at,
          coalesce(sum(c.amount_cents), 0) AS unpaid_cents
   FROM shares s JOIN products p ON p.id = s.product_id JOIN users u ON u.id = s.user_id
   LEFT JOIN charges c ON c.share_id = s.id AND c.paid_at IS NULL
   WHERE (p.owner_id = ?1 OR s.user_id = ?1) ${where} GROUP BY s.id ORDER BY s.id`;

export type ProductView = { detail: ProductDetail; summary: ProductSummary; listed: boolean };

function buildView(p: ProductJoinRow, shareRows: ShareJoinRow[], unpaidByShare: Map<number, Charge[]>, viewerId: number): ProductView {
  const isOwner = p.owner_id === viewerId;
  const shares: ShareDetail[] = [];
  let activeAssigned = 0;
  let myShareActive = false;
  for (const s of shareRows) {
    const monthlyCents = shareAmountCents(p.monthly_cost_cents, s.kind, s.value);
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
      unpaid: unpaidByShare.get(s.id) ?? [],
    });
  }

  const myDebtCents = isOwner ? null : (shares[0]?.unpaidCents ?? 0);
  const base = {
    id: p.id,
    name: p.name,
    monthlyCostCents: p.monthly_cost_cents,
    imageVersion: p.image_updated_at,
    owner: toUserPublic({ id: p.owner_id, username: p.owner_username, avatar_updated_at: p.owner_avatar }),
    isOwner,
    archived: p.archived_at !== null,
    ownerPartCents: isOwner ? p.monthly_cost_cents - activeAssigned : null,
    myDebtCents,
  };
  const owedBy = isOwner ? shares.map((s) => ({ user: s.user, cents: s.unpaidCents })) : [];
  const hasDebt = isOwner ? owedBy.some((o) => o.cents > 0) : (myDebtCents ?? 0) > 0;
  const listed = hasDebt || (!base.archived && (isOwner || myShareActive));
  return { detail: { ...base, shares }, summary: { ...base, owedBy }, listed };
}

/**
 * GET /products: productos visibles con saldos y totales, en un único batch de lectura.
 * `pre` son escrituras que deben aplicarse en la misma transacción, justo antes de leer.
 */
export async function listViews(db: Db, viewerId: number, pre: Stmt[] = []): Promise<{ views: ProductView[]; totals: Totals }> {
  const [products, shares] = after(
    await db.batch([...pre, stmt(db, productsSql(''), viewerId), stmt(db, sharesSql(''), viewerId)]),
    pre,
  ) as [ProductJoinRow[], ShareJoinRow[]];
  const byProduct = Map.groupBy(shares, (s) => s.product_id);
  const totals: Totals = { owesCents: 0, owedCents: 0 };
  for (const s of shares) {
    if (s.user_id === viewerId) totals.owesCents += s.unpaid_cents;
    if (s.owner_id === viewerId) totals.owedCents += s.unpaid_cents;
  }
  return { views: products.map((p) => buildView(p, byProduct.get(p.id) ?? [], new Map(), viewerId)), totals };
}

/** Detalle de un producto visible para el usuario, o null (→ 404). Un único batch (más `pre`). */
export async function detailView(db: Db, viewerId: number, productId: number, pre: Stmt[] = []): Promise<ProductView | null> {
  const [products, shares, charges] = after(
    await db.batch([
      ...pre,
      stmt(db, productsSql('AND p.id = ?2'), viewerId, productId),
      stmt(db, sharesSql('AND s.product_id = ?2'), viewerId, productId),
      stmt(
        db,
        `SELECT c.id, c.share_id, c.period, c.amount_cents FROM charges c
         JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
         WHERE s.product_id = ?2 AND (p.owner_id = ?1 OR s.user_id = ?1) AND c.paid_at IS NULL ORDER BY c.period`,
        viewerId, productId,
      ),
    ]),
    pre,
  ) as [ProductJoinRow[], ShareJoinRow[], ChargeJoinRow[]];
  const p = products[0];
  if (!p) return null;
  const unpaid = new Map<number, Charge[]>();
  for (const c of charges) {
    const list = unpaid.get(c.share_id) ?? [];
    list.push({ id: c.id, period: c.period, amountCents: c.amount_cents, paidAt: null });
    unpaid.set(c.share_id, list);
  }
  return buildView(p, shares, unpaid, viewerId);
}

/** Producto visible (propietario o participante, actual o pasado), sin vistas; null si no. */
export function findVisibleProduct(db: Db, productId: number, userId: number): Promise<ProductRow | null> {
  return first<ProductRow>(
    db,
    `SELECT p.id, p.owner_id, p.name, p.monthly_cost_cents, p.image_updated_at, p.start_period, p.archived_at
     FROM products p WHERE p.id = ?2 AND ${VISIBLE}`,
    userId, productId,
  );
}
