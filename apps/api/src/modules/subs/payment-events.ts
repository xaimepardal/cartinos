// Avisos de pagos agrupados (regla 16). Marcar/desmarcar inserta eventos en `payment_events` dentro del mismo batch
// del cambio (uno por destinatario: deudor y propietario, salvo el actor). El cron agrupa por (destinatario, actor)
// y, cuando el último evento del grupo tiene ≥ 5 min, crea los avisos y borra los eventos en un único batch.
import { formatCents, monthLabel, monthName, type Period } from '@colegas/shared';
import { type NotificationKind } from '@colegas/shared/subs';
import { stmt, type Db, type Stmt } from '../../core/d1.ts';
import type { ModuleEnv } from '../../core/module.ts';
import { compact, notificationsInsert, type NotificationItem } from '../../core/notify.ts';
import { productUrl } from './urls.ts';

/** Ventana de agrupación: sin cambios del mismo actor hacia el mismo destinatario durante este tiempo, se avisa. */
export const DIGEST_DELAY_MS = 5 * 60 * 1000;
/** H10: un grupo se avisa igualmente si su primer evento tiene más de esto, aunque siga habiendo actividad. */
export const DIGEST_MAX_WAIT_MS = 30 * 60 * 1000;
/** Productos que se nombran en el cuerpo de un aviso agrupado; el resto, "y N más". */
const MAX_ITEMS = 4;

/** Regla 31: 'advance'/'unadvance' = meses futuros pagados por adelantado o desmarcados; 'credit' = resto a favor (charge_id 0). */
export type PaymentAction = 'pay' | 'unpay' | 'advance' | 'unadvance' | 'credit';

/** Destinatarios de los avisos de un pago: deudor y propietario, menos el actor. */
export const paymentRecipients = (actorId: number, parties: { debtorId: number; ownerId: number }): number[] =>
  [...new Set([parties.debtorId, parties.ownerId])].filter((u) => u !== actorId);

/**
 * INSERT de un evento por cargo y destinatario (deudor y propietario menos el actor), o null si no hay a quién avisar.
 * Se evalúa dentro del batch, antes del UPDATE, con la misma condición que este: solo cuenta lo que de verdad cambia.
 * Importe: lo que se paga (importe − pagado) o lo que deja de estar pagado a mano (pagado − parte del saldo a favor).
 * `unpay`/`unadvance`: con `anyMarker` false (deudor), solo si la marca es suya.
 */
export function paymentEventsInsert(
  db: Db,
  actorId: number,
  action: 'pay' | 'unpay' | 'unadvance',
  chargeIds: number[],
  parties: { debtorId: number; ownerId: number },
  now: Date,
  anyMarker = true,
): Stmt | null {
  const recipients = paymentRecipients(actorId, parties);
  if (recipients.length === 0 || chargeIds.length === 0) return null;
  const pay = action === 'pay';
  const cond = pay ? 'c.paid_at IS NULL' : 'c.paid_at IS NOT NULL AND c.held_by IS NULL AND (?6 OR c.paid_marked_by = ?1)';
  return stmt(
    db,
    `INSERT INTO payment_events (recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at)
     SELECT r.value, ?1, s.product_id, c.id, ?2, ${pay ? 'c.amount_cents - c.paid_cents' : 'c.paid_cents - c.from_credit_cents'}, c.period, ?3
     FROM json_each(?4) ids JOIN charges c ON c.id = ids.value JOIN shares s ON s.id = c.share_id JOIN json_each(?5) r
     WHERE ${cond}`,
    actorId, action, now.toISOString(), JSON.stringify(chargeIds), JSON.stringify(recipients), ...(pay ? [] : [anyMarker ? 1 : 0]),
  );
}

// ---- Cron ----

export type EventRow = {
  id: number; recipient_id: number; actor_id: number; actor: string; product_id: number; product: string; owner_id: number;
  charge_id: number; action: PaymentAction; amount_cents: number; period: Period;
  /** null si el cargo ya no existe (un pendiente borrado al editar el producto). */
  debtor_id: number | null; debtor: string | null;
};

/** Eventos de los grupos (destinatario, actor) cuyo último evento tiene ≥ 5 min o el primero > 30 min. Para el batch de lecturas del cron. */
export function digestRead(db: Db, now: Date): Stmt {
  return stmt(
    db,
    `SELECT e.id, e.recipient_id, e.actor_id, a.username AS actor, e.product_id, p.name AS product, p.owner_id,
            e.charge_id, e.action, e.amount_cents, e.period, s.user_id AS debtor_id, d.username AS debtor
     FROM payment_events e
     JOIN (SELECT recipient_id, actor_id FROM payment_events GROUP BY recipient_id, actor_id HAVING max(created_at) <= ?1 OR min(created_at) < ?2) g
       ON g.recipient_id = e.recipient_id AND g.actor_id = e.actor_id
     JOIN users a ON a.id = e.actor_id JOIN products p ON p.id = e.product_id
     LEFT JOIN charges c ON c.id = e.charge_id LEFT JOIN shares s ON s.id = c.share_id LEFT JOIN users d ON d.id = s.user_id
     ORDER BY e.id`,
    new Date(now.getTime() - DIGEST_DELAY_MS).toISOString(), new Date(now.getTime() - DIGEST_MAX_WAIT_MS).toISOString(),
  );
}

type Note = { k: NotificationKind; t: string; b: string; l: string };
export type Digest = { u: number; a: number; ids: number[]; n: Note[] };

/** Lista "a, b e c". */
const listJoin = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs.at(-1)}`);

/** ['2026-11', '2026-12', '2027-01'] → "novembro e decembro de 2026, xaneiro de 2027" */
export function monthsLabel(periods: Period[]): string {
  const byYear = Map.groupBy([...new Set(periods)].sort(), (p) => p.slice(0, 4));
  return [...byYear].map(([year, ps]) => `${listJoin(ps.map(monthName))} de ${year}`).join(', ');
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type Net = EventRow & { sign: 1 | -1 };
type Credit = Pick<EventRow, 'product_id' | 'product' | 'amount_cents'>;

/** Regla 31: pagos por adelantado (y resto a favor) o adelantos desmarcados, en un aviso propio. */
function advanceNote(list: Net[], credits: Credit[], recipientIsOwner: boolean, actor: string): Note {
  const pay = credits.length > 0 || list[0]!.sign === 1;
  const credit = credits.reduce((n, e) => n + e.amount_cents, 0);
  const total = list.reduce((n, e) => n + e.amount_cents, 0) + credit;
  const products = new Map([...list, ...credits].map((e) => [e.product_id, e.product]));
  const url = products.size === 1 ? productUrl([...products.keys()][0]!) : '/';
  const where = products.size === 1 ? ` de ${[...products.values()][0]}` : '';
  const groups = Map.groupBy(list, (e) => e.product);
  const detail = listJoin([...groups].sort(([a], [b]) => a.localeCompare(b, 'gl'))
    .map(([product, g]) => `${product} (${monthsLabel(g.map((e) => e.period))})`));
  const favor = credit > 0 ? ` A favor: ${formatCents(credit)}.` : '';
  const n = list.length;
  const months = n === 1 ? 'un mes' : `${n} meses`;
  if (!pay) {
    return {
      k: 'payment_unmarked', l: url, t: `${actor} desmarcou ${n === 1 ? 'un mes pagado' : `${n} meses pagados`} por adiantado${where}`,
      b: `Xa non contan como pagados ${formatCents(total)}: ${detail}.`,
    };
  }
  const t = recipientIsOwner ? `${actor} pagou por adiantado${where}` : `${actor} rexistrou o teu pagamento por adiantado${where}`;
  const b = n > 0 ? `Total ${formatCents(total)} (${months}): ${detail}.${favor}` : `Total ${formatCents(total)}, que queda a favor.`;
  return { k: 'payment_marked', l: url, t, b };
}

/** Un aviso para un destinatario con un único papel (propietario o deudor) y un único sentido (marcas o desmarcas). */
function note(list: Net[], recipientIsOwner: boolean): Note {
  const pay = list[0]!.sign === 1;
  const actor = list[0]!.actor;
  // Al propietario se le dice de quién es el pago si el actor no es el deudor (admin, regla 19).
  const third = (e: Net) => recipientIsOwner && e.debtor !== null && e.debtor_id !== e.actor_id;
  const total = list.reduce((n, e) => n + e.amount_cents, 0);
  const products = new Set(list.map((e) => e.product_id));
  const url = products.size === 1 ? productUrl(list[0]!.product_id) : '/';
  const kind: NotificationKind = pay ? 'payment_marked' : 'payment_unmarked';

  if (list.length === 1) {
    const e = list[0]!;
    const what = `${formatCents(e.amount_cents)} de ${monthLabel(e.period)}`;
    if (pay) {
      if (third(e)) return { k: kind, l: url, t: `${actor} marcou o pagamento de ${e.debtor} en ${e.product}`, b: `Marcado como pagado: ${what}.` };
      if (recipientIsOwner) return { k: kind, l: url, t: `${actor} pagou ${e.product}`, b: `Marcou como pagado ${what}.` };
      return { k: kind, l: url, t: `${actor} confirmou o teu pagamento de ${e.product}`, b: `Marcado como pagado: ${what}.` };
    }
    const title = third(e) ? `${actor} desmarcou o pagamento de ${e.debtor} en ${e.product}` : `${actor} desmarcou un pagamento de ${e.product}`;
    return { k: kind, l: url, t: title, b: `${capitalize(monthLabel(e.period))} (${formatCents(e.amount_cents)}) volve estar pendente.` };
  }

  // Varios: "Netflix (novembro e decembro de 2026), Spotify de bob (decembro de 2026)".
  const groups = Map.groupBy(list, (e) => `${e.product_id}:${third(e) ? e.debtor_id : ''}`);
  const items = [...groups.values()]
    .map((g) => ({ label: third(g[0]!) ? `${g[0]!.product} de ${g[0]!.debtor}` : g[0]!.product, periods: g.map((e) => e.period) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'gl'))
    .map((i) => `${i.label} (${monthsLabel(i.periods)})`);
  const shown = items.length > MAX_ITEMS ? [...items.slice(0, MAX_ITEMS - 1), `${items.length - MAX_ITEMS + 1} máis`] : items;
  const detail = listJoin(shown);
  const n = list.length;
  if (pay) {
    return { k: kind, l: url, t: `${actor} ${recipientIsOwner ? 'marcou' : 'confirmou'} ${n} pagamentos`, b: `Total ${formatCents(total)}: ${detail}.` };
  }
  return { k: kind, l: url, t: `${actor} desmarcou ${n} pagamentos`, b: `Volven estar pendentes ${formatCents(total)}: ${detail}.` };
}

/**
 * Agrupa los eventos leídos por (destinatario, actor). Dentro del grupo, las marcas y desmarcas del mismo cargo se
 * compensan (si todo se anula, el grupo no avisa pero sus eventos se borran igual). Un grupo da como mucho un aviso
 * por papel del destinatario (propietario/deudor) y sentido (marcas/desmarcas); normalmente, uno.
 */
export function buildDigests(rows: EventRow[]): Digest[] {
  const out: Digest[] = [];
  for (const group of Map.groupBy(rows, (r) => `${r.recipient_id}:${r.actor_id}`).values()) {
    const net: Net[] = [];
    const credits = group.filter((r) => r.action === 'credit');
    for (const byCharge of Map.groupBy(group.filter((r) => r.action !== 'credit'), (r) => r.charge_id).values()) {
      const sum = byCharge.reduce((n, r) => n + (r.action === 'pay' || r.action === 'advance' ? 1 : -1), 0);
      // Importe y periodo del último evento (un pendiente puede recalcularse entre medias).
      if (sum !== 0) net.push({ ...byCharge.at(-1)!, sign: sum > 0 ? 1 : -1 });
    }
    const isAdvance = (e: EventRow) => e.action === 'advance' || e.action === 'unadvance';
    const byPeriod = (a: Net, b: Net) => a.period.localeCompare(b.period) || a.id - b.id;
    const notes: Note[] = [];
    for (const recipientIsOwner of [true, false]) {
      const mine = (e: { owner_id: number; recipient_id: number }) => (e.owner_id === e.recipient_id) === recipientIsOwner;
      for (const sign of [1, -1]) {
        const list = net.filter((e) => mine(e) && e.sign === sign && !isAdvance(e));
        if (list.length > 0) notes.push(note(list.sort(byPeriod), recipientIsOwner));
        const ahead = net.filter((e) => mine(e) && e.sign === sign && isAdvance(e)).sort(byPeriod);
        const credit = sign === 1 ? credits.filter(mine) : [];
        if (ahead.length > 0 || credit.length > 0) notes.push(advanceNote(ahead, credit, recipientIsOwner, group[0]!.actor));
      }
    }
    const first = group[0]!;
    out.push({ u: first.recipient_id, a: first.actor_id, ids: group.map((r) => r.id), n: notes });
  }
  return out;
}

/**
 * Avisos y borrado en un único batch. Cada grupo solo se aplica si sigue intacto (mismos eventos, ni más ni menos):
 * si otra ejecución del cron ya lo consumió, o llegó un evento nuevo entre la lectura y la escritura, no se toca.
 */
export function digestWrite(env: ModuleEnv, digests: Digest[]): Stmt[] {
  const intact = `(SELECT count(*) FROM payment_events e WHERE e.recipient_id = g.value ->> '$.u' AND e.actor_id = g.value ->> '$.a'
      AND e.id IN (SELECT value FROM json_each(g.value, '$.ids'))) = json_array_length(g.value, '$.ids')
    AND (SELECT count(*) FROM payment_events e WHERE e.recipient_id = g.value ->> '$.u' AND e.actor_id = g.value ->> '$.a')
      = json_array_length(g.value, '$.ids')`;
  const json = JSON.stringify(digests.map(({ u, a, ids }) => ({ u, a, ids })));
  const items = digests.flatMap((d, ref) => d.n.map((n): NotificationItem => ({ userId: d.u, kind: n.k, title: n.t, body: n.b, url: n.l, ref })));
  return compact([
    notificationsInsert(env, null, items, { where: `EXISTS (SELECT 1 FROM json_each(?3) g WHERE g.key = j.value ->> '$.r' AND ${intact})`, params: [json] }),
    stmt(env.db, `DELETE FROM payment_events WHERE id IN (SELECT i.value FROM json_each(?1) g JOIN json_each(g.value, '$.ids') i WHERE ${intact})`, json),
  ]);
}

/** Lectura ya hecha (digestRead) → avisos creados. Una consulta si hay grupos listos; ninguna si no. */
export async function sendDigests(env: ModuleEnv, rows: EventRow[]): Promise<number> {
  if (rows.length === 0) return 0;
  const digests = buildDigests(rows);
  const results = await env.db.batch(digestWrite(env, digests));
  return results.length > 1 ? results[0]!.meta.changes : 0;
}
