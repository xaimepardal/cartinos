import { addMonths, comparePeriods, periodOf, periodRange, type Period } from '@colegas/shared';
import { lastDuePeriod, PERCENT_SCALE, priceAt, shareAmountCents, type ShareKind, type SummaryItem, type SummaryResponse } from '@colegas/shared/subs';
import { requireUser, type Ctx } from '../../core/context.ts';
import { after, stmt } from '../../core/d1.ts';
import type { Router } from '../../core/http.ts';
import type { ModuleEnv } from '../../core/module.ts';
import { creditSql, currentPrice, parsePrices, pricesSql, readSync, syncWrites } from './ledger.ts';

type ProductCols = { id: number; name: string; image_updated_at: string | null; archived_at: string | null; billing_day: number; prices: string };
type ParticipantRow = ProductCols & {
  kind: ShareKind; value: number; end_period: string | null; paid: number; owed: number; months: number; since: string | null; credit: number;
};
type OwnerRow = ProductCols & {
  start_period: string; pauses: string; active: string; receivable: number; charged: string; credit: number;
};

/** Parte en puntos básicos de `cents` sobre `total` (0 si total ≤ 0). */
const bp = (cents: number, total: number) => (total > 0 ? Math.round((cents * PERCENT_SCALE) / total) : 0);

/**
 * Regla 26. Propietario: meses facturados = de start_period al último día de pago llegado (o al mes anterior al
 * archivado), sin las pausas de un desarchivado (regla 24), más los meses con cargos (p. ej. atrasados, regla 23).
 * Lo que le ha costado = Σ precio de cada mes (historial, regla 25) − Σ cargos de los demás en esos meses
 * (pagados o no: lo no pagado es lo que le deben). Un condonado (0) lo paga él.
 */
function ownerItem(r: OwnerRow, now: Date): SummaryItem {
  const prices = parsePrices(r.prices);
  let last = lastDuePeriod(now, r.billing_day);
  if (r.archived_at !== null) {
    const before = addMonths(periodOf(new Date(r.archived_at)), -1);
    if (comparePeriods(before, last) < 0) last = before;
  }
  const pauses = JSON.parse(r.pauses) as [string, string][];
  const charged = new Map(JSON.parse(r.charged) as [string, number][]);
  const months = new Set<Period>(periodRange(r.start_period, last).filter((m) => !pauses.some(([a, b]) => m >= a && m <= b)));
  // Los meses futuros pagados por adelantado (regla 31) aún no son coste.
  for (const m of charged.keys()) if (comparePeriods(m, last) <= 0) months.add(m);
  let paid = 0;
  for (const m of months) paid += priceAt(prices, m) - (charged.get(m) ?? 0);
  const active = r.archived_at === null ? (JSON.parse(r.active) as [ShareKind, number][]) : [];
  const cost = currentPrice(prices, now, r.billing_day);
  const others = active.reduce((n, [kind, value]) => n + shareAmountCents(cost, kind, value), 0);
  const sorted = [...months].sort();
  return {
    product: { id: r.id, name: r.name, imageVersion: r.image_updated_at, archived: r.archived_at !== null },
    role: 'owner',
    paidCents: paid,
    owedCents: 0,
    receivableCents: r.receivable,
    shareBasisPoints: r.archived_at === null ? bp(cost - others, cost) : 0,
    spendBasisPoints: 0,
    months: sorted.length,
    since: sorted[0] ?? null,
    creditCents: r.credit,
  };
}

function participantItem(r: ParticipantRow, now: Date): SummaryItem {
  const cost = currentPrice(parsePrices(r.prices), now, r.billing_day);
  const active = r.end_period === null && r.archived_at === null;
  return {
    product: { id: r.id, name: r.name, imageVersion: r.image_updated_at, archived: r.archived_at !== null },
    role: 'participant',
    paidCents: r.paid,
    owedCents: r.owed,
    receivableCents: 0,
    shareBasisPoints: !active ? 0 : r.kind === 'percent' ? r.value : bp(shareAmountCents(cost, r.kind, r.value), cost),
    spendBasisPoints: 0,
    months: r.months,
    since: r.since,
    creditCents: r.credit,
  };
}

const PRODUCT_COLS = `p.id, p.name, p.image_updated_at, p.archived_at, p.billing_day, ${pricesSql('p')} AS prices`;

/**
 * Regla 26: resumen personal. Sincroniza y lee en un único batch con dos consultas agregadas (sin N+1): una fila por
 * participación (regla 9: solo las propias) y una por producto propio con sus tramos, pausas, partes activas y
 * Σ de cargos por mes. Los meses facturados del participante son sus cargos con importe > 0 (no los condonados).
 */
export async function summaryOf(env: ModuleEnv, userId: number): Promise<SummaryResponse> {
  const { db } = env;
  const now = env.now();
  const pre = syncWrites(db, await readSync(db, userId, now), now);
  const [parts, owned] = after(await db.batch([
    ...pre,
    // Pagado (regla 31): lo pagado a mano en cada cargo + lo abonado a favor (resto de adelantos, bajadas de precio,
    // adelantos anulados) menos lo devuelto. Lo cubierto con saldo ya está en el abono: no se cuenta dos veces.
    stmt(db, `SELECT ${PRODUCT_COLS}, s.kind, s.value, s.end_period,
                     coalesce(sum(c.paid_cents - c.from_credit_cents), 0) + s.credit_cents AS paid,
                     coalesce(sum(CASE WHEN c.paid_at IS NULL THEN c.amount_cents - c.paid_cents END), 0) AS owed,
                     ${creditSql('s')} AS credit,
                     count(CASE WHEN c.amount_cents > 0 THEN 1 END) AS months,
                     min(CASE WHEN c.amount_cents > 0 THEN c.period END) AS since
              FROM shares s JOIN products p ON p.id = s.product_id LEFT JOIN charges c ON c.share_id = s.id
              WHERE s.user_id = ?1 GROUP BY s.id`, userId),
    stmt(db, `SELECT ${PRODUCT_COLS}, p.start_period,
                     (SELECT json_group_array(json_array(from_period, to_period)) FROM product_pauses pz WHERE pz.product_id = p.id) AS pauses,
                     (SELECT json_group_array(json_array(kind, value)) FROM shares sa WHERE sa.product_id = p.id AND sa.end_period IS NULL) AS active,
                     (SELECT coalesce(sum(c.amount_cents - c.paid_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
                      WHERE s.product_id = p.id AND c.paid_at IS NULL) AS receivable,
                     (SELECT coalesce(sum(${creditSql('s')}), 0) FROM shares s WHERE s.product_id = p.id) AS credit,
                     (SELECT json_group_array(json_array(period, total)) FROM (
                        SELECT c.period, sum(c.amount_cents) AS total FROM charges c JOIN shares s ON s.id = c.share_id
                        WHERE s.product_id = p.id GROUP BY c.period)) AS charged
              FROM products p WHERE p.owner_id = ?1`, userId),
  ]), pre) as [ParticipantRow[], OwnerRow[]];
  const items = [...parts.map((r) => participantItem(r, now)), ...owned.map((r) => ownerItem(r, now))];
  const totalPaid = items.reduce((n, i) => n + Math.max(0, i.paidCents), 0);
  for (const i of items) i.spendBasisPoints = bp(Math.max(0, i.paidCents), totalPaid);
  items.sort((a, b) => b.paidCents - a.paidCents || a.product.name.localeCompare(b.product.name, 'gl'));
  const totals = items.reduce((t, i) => ({
    paidCents: t.paidCents + i.paidCents, owedCents: t.owedCents + i.owedCents, receivableCents: t.receivableCents + i.receivableCents,
    // Solo el saldo a favor propio (el de los participantes de mis productos es lo que debo yo).
    creditCents: t.creditCents + (i.role === 'participant' ? i.creditCents : 0),
  }), { paidCents: 0, owedCents: 0, receivableCents: 0, creditCents: 0 });
  return { items, totals };
}

export function summaryRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/me/summary', async (ctx) => ({ json: await summaryOf(ctx, requireUser(ctx).id) }));
}
