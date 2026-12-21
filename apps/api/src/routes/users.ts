import {
  addMonths,
  comparePeriods,
  lastDuePeriod,
  PERCENT_SCALE,
  periodOf,
  periodRange,
  priceAt,
  shareAmountCents,
  type Period,
  type ShareKind,
  type SummaryItem,
  type SummaryResponse,
  normalizeUsername,
  validateUsername,
  type AccessLinkResponse,
  type MeResponse,
  type UpdateMeResponse,
  type UserSearchResponse,
} from '@colegas/shared';
import { requireUser, type Ctx } from '../context.ts';
import { first, stmt, toBytes } from '../d1.ts';
import { accessLink, decryptKey } from '../crypto.ts';
import { badRequest, HttpError, isUniqueViolation, readJson, type Reply, type Router } from '../http.ts';
import { usernameTaken } from '../auth.ts';
import { imageReply, readWebp, type ImageRow } from '../images.ts';
import { avatarKey, readFile, removeFiles, requireFiles, versionedReply } from '../files.ts';
import { after, creditSql, currentPrice, parsePrices, pricesSql, readSync, syncWrites, totalsFor } from '../ledger.ts';
import { nextVersion, toUserPublic, USER_COLS, type UserRow } from '../model.ts';
import { findInvitable } from './invitations.ts';

/** UPDATE … RETURNING del usuario actual. */
async function updateMe(ctx: Ctx, set: string, ...params: unknown[]): Promise<Reply> {
  const user = await first<UserRow>(ctx.db, `UPDATE users SET ${set} WHERE id = ? RETURNING ${USER_COLS}`, ...params, ctx.user!.id);
  return { json: { user: toUserPublic(user!) } satisfies UpdateMeResponse };
}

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

export function userRoutes(router: Router<Ctx>): void {
  /**
   * Regla 26: resumen personal. Sincroniza y lee en un único batch con dos consultas agregadas (sin N+1): una fila por
   * participación (regla 9: solo las propias) y una por producto propio con sus tramos, pausas, partes activas y
   * Σ de cargos por mes. Los meses facturados del participante son sus cargos con importe > 0 (no los condonados).
   */
  router.add('GET', '/api/me/summary', async (ctx) => {
    const user = requireUser(ctx);
    const { db } = ctx;
    const now = ctx.now();
    const pre = syncWrites(db, await readSync(db, user.id, now), now);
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
                WHERE s.user_id = ?1 GROUP BY s.id`, user.id),
      stmt(db, `SELECT ${PRODUCT_COLS}, p.start_period,
                       (SELECT json_group_array(json_array(from_period, to_period)) FROM product_pauses pz WHERE pz.product_id = p.id) AS pauses,
                       (SELECT json_group_array(json_array(kind, value)) FROM shares sa WHERE sa.product_id = p.id AND sa.end_period IS NULL) AS active,
                       (SELECT coalesce(sum(c.amount_cents - c.paid_cents), 0) FROM charges c JOIN shares s ON s.id = c.share_id
                        WHERE s.product_id = p.id AND c.paid_at IS NULL) AS receivable,
                       (SELECT coalesce(sum(${creditSql('s')}), 0) FROM shares s WHERE s.product_id = p.id) AS credit,
                       (SELECT json_group_array(json_array(period, total)) FROM (
                          SELECT c.period, sum(c.amount_cents) AS total FROM charges c JOIN shares s ON s.id = c.share_id
                          WHERE s.product_id = p.id GROUP BY c.period)) AS charged
                FROM products p WHERE p.owner_id = ?1`, user.id),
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
    return { json: { items, totals } satisfies SummaryResponse };
  });

  router.add('GET', '/api/me', async (ctx) => {
    const user = requireUser(ctx);
    const pending = syncWrites(ctx.db, await readSync(ctx.db, user.id, ctx.now()), ctx.now());
    const { totals, unread } = await totalsFor(ctx.db, user.id, pending);
    const me = await first<{ hidden: number }>(ctx.db, 'SELECT hidden FROM users WHERE id = ?', user.id);
    return { json: { user: toUserPublic(user), totals, unreadNotifications: unread, isAdmin: ctx.isAdmin, hidden: me!.hidden === 1 } satisfies MeResponse };
  });

  router.add('PATCH', '/api/me', async (ctx) => {
    requireUser(ctx);
    const { username, hidden } = await readJson(ctx.req);
    if (hidden !== undefined && typeof hidden !== 'boolean') throw new HttpError(400, 'invalid_hidden', 'hidden debe ser true ou false.', 'hidden');
    const invalid = username === undefined && hidden !== undefined ? null : validateUsername(username);
    if (invalid) throw badRequest(invalid);
    try {
      return await updateMe(ctx, 'username = coalesce(?, username), hidden = coalesce(?, hidden)',
        username === undefined ? null : normalizeUsername(username as string), hidden === undefined ? null : Number(hidden));
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
  });

  router.add('GET', '/api/me/access-link', async (ctx) => {
    const user = requireUser(ctx);
    const row = await first<{ access_key_enc: unknown }>(ctx.db, 'SELECT access_key_enc FROM users WHERE id = ?', user.id);
    const json: AccessLinkResponse = { accessLink: accessLink(ctx.url.origin, await decryptKey(ctx.keys, toBytes(row!.access_key_enc))) };
    return { json, headers: { 'cache-control': 'no-store' } };
  });

  router.add('PUT', '/api/me/avatar', async (ctx) => {
    const user = requireUser(ctx);
    const data = await readWebp(ctx.req);
    await requireFiles(ctx).put(avatarKey(user.id), data, { httpMetadata: { contentType: 'image/webp' } });
    return updateMe(ctx, 'avatar = NULL, avatar_mime = NULL, avatar_updated_at = ?', nextVersion(ctx.now(), user.avatar_updated_at));
  });

  router.add('DELETE', '/api/me/avatar', async (ctx) => {
    const user = requireUser(ctx);
    const reply = await updateMe(ctx, 'avatar = NULL, avatar_mime = NULL, avatar_updated_at = NULL');
    await removeFiles(ctx, [avatarKey(user.id)]);
    return reply;
  });

  router.add('GET', '/api/users', async (ctx) => {
    const user = requireUser(ctx);
    // Regla 35: só o nome exacto, para que ninguén poida percorrer a lista de usuarios.
    const found = await findInvitable(ctx, ctx.url.searchParams.get('q'));
    const users = found && found.id !== user.id ? [found] : [];
    return { json: { users: users.map(toUserPublic) } satisfies UserSearchResponse };
  });

  router.add('GET', '/api/users/:id/avatar', async (ctx, { id }) => {
    requireUser(ctx);
    const row = await first<ImageRow>(
      // I7: los avatares de usuarios desactivados no se sirven (404 como si no hubiera).
      ctx.db, 'SELECT avatar AS data, avatar_mime AS mime, avatar_updated_at AS version FROM users WHERE id = ? AND disabled_at IS NULL', id!,
    );
    // Os que aínda non moveu o cron seguen en D1.
    if (row?.data != null || !row?.version) return imageReply(ctx.req, row);
    const files = requireFiles(ctx);
    return versionedReply(ctx.req, row.version, () => readFile(files, avatarKey(id!), 'image/webp'));
  });
}
