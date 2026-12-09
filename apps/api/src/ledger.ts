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
import { all, get, run, tx, type Db } from './db.ts';
import { notFound } from './http.ts';
import { findUser, PRODUCT_COLS, toUserPublic, type ProductRow } from './model.ts';

/**
 * Regla 5: crea (INSERT OR IGNORE) los cargos que falten hasta el mes actual.
 * Solo mira periodos posteriores al último cargo de cada share, así que es barata e idempotente.
 */
export function syncCharges(db: Db, now: Date): void {
  const current = periodOf(now);
  const shares = all<{
    id: number; kind: ShareKind; value: number; start_period: string; end_period: string | null;
    cost: number; archived_at: string | null; last: string | null;
  }>(
    db,
    `SELECT s.id, s.kind, s.value, s.start_period, s.end_period, p.monthly_cost_cents AS cost, p.archived_at,
            (SELECT max(period) FROM charges c WHERE c.share_id = s.id) AS last
     FROM shares s JOIN products p ON p.id = s.product_id`,
  );
  const insert = db.prepare('INSERT OR IGNORE INTO charges (share_id, period, amount_cents) VALUES (?, ?, ?)');
  tx(db, () => {
    for (const s of shares) {
      const archived = s.archived_at === null ? null : periodOf(new Date(s.archived_at));
      const amount = shareAmountCents(s.cost, s.kind, s.value);
      for (const period of billablePeriods(s.start_period, s.end_period, archived, current)) {
        if (s.last === null || period > s.last) insert.run(s.id, period, amount);
      }
    }
  });
}

export function totalsFor(db: Db, userId: number): Totals {
  const owes = get<{ c: number }>(
    db,
    `SELECT coalesce(sum(c.amount_cents), 0) AS c FROM charges c JOIN shares s ON s.id = c.share_id
     WHERE s.user_id = ? AND c.paid_at IS NULL`,
    userId,
  )!.c;
  const owed = get<{ c: number }>(
    db,
    `SELECT coalesce(sum(c.amount_cents), 0) AS c FROM charges c JOIN shares s ON s.id = c.share_id
     JOIN products p ON p.id = s.product_id WHERE p.owner_id = ? AND c.paid_at IS NULL`,
    userId,
  )!.c;
  return { owesCents: owes, owedCents: owed };
}

/** Producto visible para el usuario (propietario o participante, actual o pasado); 404 si no. */
export function loadVisibleProduct(db: Db, productId: number, userId: number): ProductRow {
  const p = get<ProductRow>(db, `SELECT ${PRODUCT_COLS} FROM products WHERE id = ?`, productId);
  if (!p) throw notFound('Producto no encontrado.');
  if (p.owner_id !== userId && !get(db, 'SELECT 1 FROM shares WHERE product_id = ? AND user_id = ?', productId, userId)) {
    throw notFound('Producto no encontrado.');
  }
  return p;
}

type ShareJoinRow = {
  id: number; user_id: number; kind: ShareKind; value: number; end_period: string | null;
  username: string; avatar_updated_at: string | null;
};

export type ProductView = { detail: ProductDetail; summary: ProductSummary; listed: boolean };

/** Vista de un producto para `viewerId` (regla 9). `listed` indica si aparece en GET /products. */
export function productView(db: Db, p: ProductRow, viewerId: number): ProductView {
  const isOwner = p.owner_id === viewerId;
  const shareRows = all<ShareJoinRow>(
    db,
    `SELECT s.id, s.user_id, s.kind, s.value, s.end_period, u.username, u.avatar_updated_at
     FROM shares s JOIN users u ON u.id = s.user_id
     WHERE s.product_id = ? AND (? OR s.user_id = ?) ORDER BY s.id`,
    p.id, isOwner ? 1 : 0, viewerId,
  );
  const unpaidByShare = new Map<number, Charge[]>();
  for (const c of all<{ id: number; share_id: number; period: string; amount_cents: number }>(
    db,
    `SELECT c.id, c.share_id, c.period, c.amount_cents FROM charges c JOIN shares s ON s.id = c.share_id
     WHERE s.product_id = ? AND c.paid_at IS NULL ORDER BY c.period`,
    p.id,
  )) {
    const list = unpaidByShare.get(c.share_id) ?? [];
    list.push({ id: c.id, period: c.period, amountCents: c.amount_cents, paidAt: null });
    unpaidByShare.set(c.share_id, list);
  }

  const shares: ShareDetail[] = [];
  let activeAssigned = 0;
  let myShareActive = false;
  for (const s of shareRows) {
    const unpaid = unpaidByShare.get(s.id) ?? [];
    const unpaidCents = unpaid.reduce((sum, c) => sum + c.amountCents, 0);
    const monthlyCents = shareAmountCents(p.monthly_cost_cents, s.kind, s.value);
    const active = s.end_period === null;
    if (active) activeAssigned += monthlyCents;
    if (s.user_id === viewerId) myShareActive = active;
    // Al propietario se le muestran las shares activas y las ya quitadas que aún deben algo.
    if (isOwner && !active && unpaidCents === 0) continue;
    shares.push({
      id: s.id,
      user: toUserPublic({ id: s.user_id, username: s.username, avatar_updated_at: s.avatar_updated_at }),
      kind: s.kind,
      value: s.value,
      monthlyCents,
      unpaidCents,
      unpaid,
    });
  }

  const owner = findUser(db, p.owner_id)!;
  const myDebtCents = isOwner ? null : (shares[0]?.unpaidCents ?? 0);
  const base = {
    id: p.id,
    name: p.name,
    monthlyCostCents: p.monthly_cost_cents,
    imageVersion: p.image_updated_at,
    owner: toUserPublic(owner),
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
