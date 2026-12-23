// Avisos de pagos agrupados (regla 16). Marcar/desmarcar inserta eventos en `payment_events` dentro del mismo batch
// del cambio (uno por destinatario: deudor, propietario y administradores, salvo el actor). El cron agrupa por (destinatario, actor)
// y, cuando el último evento del grupo tiene ≥ 10 min, crea los avisos y borra los eventos en un único batch.
import { type Lang, type Text, capitalize, withYear, listJoin, literal, sentences, monthText, moneyText, monthName, type Period } from '@colegas/shared';
import { type NotificationKind } from '@colegas/shared/subs';
import { digestCutoffs } from '../../core/activity.ts';
import { stmt, type Db, type Stmt } from '../../core/d1.ts';
import type { ModuleEnv } from '../../core/module.ts';
import { compact, notificationsInsert, type NotificationItem } from '../../core/notify.ts';
import { productUrl } from './urls.ts';
import { msg } from './i18n.ts';

/** Productos que se nombran en el cuerpo de un aviso agrupado; el resto, "y N más". */
const MAX_ITEMS = 4;

/** Regla 31: 'advance'/'unadvance' = meses futuros pagados por adelantado o desmarcados; 'credit' = resto a favor (charge_id 0). */
export type PaymentAction = 'pay' | 'unpay' | 'advance' | 'unadvance' | 'credit';

/** `admins`: JSON de adminsSql (regla 36). */
export type Parties = { debtorId: number; ownerId: number; admins: string };
/** Destinatarios de los avisos de un pago: deudor y quienes administran, menos el actor. */
export const paymentRecipients = (actorId: number, p: Parties): number[] =>
  [...new Set([p.debtorId, p.ownerId, ...JSON.parse(p.admins) as number[]])].filter((u) => u !== actorId);

/**
 * INSERT de un evento por cargo y destinatario (paymentRecipients), o null si no hay a quién avisar.
 * Se evalúa dentro del batch, antes del UPDATE, con la misma condición que este: solo cuenta lo que de verdad cambia.
 * Importe: lo que se paga (importe − pagado) o lo que deja de estar pagado a mano (pagado − parte del saldo a favor).
 * `unpay`/`unadvance`: con `anyMarker` false (deudor), solo si la marca es suya.
 */
export function paymentEventsInsert(
  db: Db,
  actorId: number,
  action: 'pay' | 'unpay' | 'unadvance',
  chargeIds: number[],
  parties: Parties,
  now: Date,
  anyMarker = true,
): Stmt | null {
  const recipients = paymentRecipients(actorId, parties);
  if (recipients.length === 0 || chargeIds.length === 0) return null;
  const pay = action === 'pay';
  const cond = pay ? 'c.paid_at IS NULL' : 'c.paid_at IS NOT NULL AND c.held_by IS NULL AND (?6 OR c.paid_marked_by = ?1)';
  return stmt(
    db,
    `INSERT INTO payment_events (recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at, debtor_id)
     SELECT r.value, ?1, s.product_id, c.id, ?2, ${pay ? 'c.amount_cents - c.paid_cents' : 'c.paid_cents - c.from_credit_cents'}, c.period, ?3, s.user_id
     FROM json_each(?4) ids JOIN charges c ON c.id = ids.value JOIN shares s ON s.id = c.share_id JOIN json_each(?5) r
     WHERE ${cond}`,
    actorId, action, now.toISOString(), JSON.stringify(chargeIds), JSON.stringify(recipients), ...(pay ? [] : [anyMarker ? 1 : 0]),
  );
}

// ---- Cron ----

export type EventRow = {
  id: number; recipient_id: number; actor_id: number; actor: string; product_id: number; product: string; owner_id: number;
  charge_id: number; action: PaymentAction; amount_cents: number; period: Period;
  /** null en un evento anterior a la migración 0021 cuyo cargo ya no existe. */
  debtor_id: number | null; debtor: string | null;
};

/** Eventos de los grupos (destinatario, actor) cuyo último evento tiene ≥ 10 min o el primero > 30 min. Para el batch de lecturas del cron. */
export function digestRead(db: Db, now: Date): Stmt {
  return stmt(
    db,
    `SELECT e.id, e.recipient_id, e.actor_id, a.username AS actor, e.product_id, p.name AS product, p.owner_id,
            e.charge_id, e.action, e.amount_cents, e.period, d.id AS debtor_id, d.username AS debtor
     FROM payment_events e
     JOIN (SELECT recipient_id, actor_id FROM payment_events GROUP BY recipient_id, actor_id HAVING max(created_at) <= ?1 OR min(created_at) < ?2) g
       ON g.recipient_id = e.recipient_id AND g.actor_id = e.actor_id
     JOIN users a ON a.id = e.actor_id JOIN products p ON p.id = e.product_id
     LEFT JOIN charges c ON c.id = e.charge_id LEFT JOIN shares s ON s.id = c.share_id LEFT JOIN users d ON d.id = coalesce(e.debtor_id, s.user_id)
     ORDER BY e.id`,
    ...digestCutoffs(now),
  );
}

type Note = { k: NotificationKind; t: Text; b: Text; l: string };
export type Digest = { u: number; a: number; ids: number[]; n: Note[] };

/** ['2026-11', '2026-12', '2027-01'] → "novembro e decembro de 2026, xaneiro de 2027" */
export function monthsLabel(periods: Period[], lang: Lang): string {
  const byYear = Map.groupBy([...new Set(periods)].sort(), (p) => p.slice(0, 4));
  return [...byYear].map(([year, ps]) => withYear(listJoin(ps.map((p) => monthName(p, lang)), lang), year, lang)).join(', ');
}

type Net = EventRow & { sign: 1 | -1 };
type Credit = Pick<EventRow, 'product_id' | 'product' | 'amount_cents' | 'debtor' | 'debtor_id' | 'actor_id'>;
/** A quien administra se le dice de quién es el pago si no lo hizo el deudor. */
const isThird = (e: Credit) => e.debtor !== null && e.debtor_id !== e.actor_id;

/** "Netflix (novembro e decembro de 2026), Disney+ de bob (decembro de 2026) e 2 máis". */
const detailText = (groups: { label: Text; periods: Period[] }[], max = Infinity): Text => (lang) => {
  const items = groups.map((g) => ({ label: g.label(lang), months: monthsLabel(g.periods, lang) }))
    .sort((a, b) => a.label.localeCompare(b.label, lang))
    .map((i) => `${i.label} (${i.months})`);
  return listJoin(items.length > max ? [...items.slice(0, max - 1), msg('{n} máis', { n: items.length - max + 1 })(lang)] : items, lang);
};

/** Regla 31: pagos por adelantado (y resto a favor) o adelantos desmarcados, en un aviso propio. */
function advanceNote(list: Net[], credits: Credit[], recipientIsOwner: boolean, actor: string): Note {
  const pay = credits.length > 0 || list[0]!.sign === 1;
  const credit = credits.reduce((n, e) => n + e.amount_cents, 0);
  const total = moneyText(list.reduce((n, e) => n + e.amount_cents, 0) + credit);
  const products = new Map([...list, ...credits].map((e) => [e.product_id, e.product]));
  const url = products.size === 1 ? productUrl([...products.keys()][0]!) : '/';
  const only = products.size === 1 ? [...products.values()][0]! : null;
  const detail = detailText([...Map.groupBy(list, (e) => e.product)].map(([product, g]) => ({ label: literal(product), periods: g.map((e) => e.period) })));
  const n = list.length;
  const debtors = recipientIsOwner ? [...new Set([...list, ...credits].filter(isThird).map((e) => e.debtor!))] : [];
  if (!pay) {
    return {
      k: 'payment_unmarked', l: url,
      t: only === null ? msg('{actor} desmarcou {n} meses pagados por adiantado', { actor, n })
        : n === 1 ? msg('{actor} desmarcou un mes pagado por adiantado de {product}', { actor, product: only })
          : msg('{actor} desmarcou {n} meses pagados por adiantado de {product}', { actor, n, product: only }),
      b: msg('Xa non contan como pagados {total}: {detail}.', { total, detail }),
    };
  }
  const t = debtors.length > 0 ? msg('{actor} rexistrou un pagamento por adiantado de {debtor}', { actor, debtor: (lang) => listJoin(debtors, lang) }) : recipientIsOwner
    ? only === null ? msg('{actor} pagou por adiantado', { actor }) : msg('{actor} pagou por adiantado de {product}', { actor, product: only })
    : only === null ? msg('{actor} rexistrou o teu pagamento por adiantado', { actor })
      : msg('{actor} rexistrou o teu pagamento por adiantado de {product}', { actor, product: only });
  const b = n === 0 ? msg('Total {total}, que queda a favor.', { total }) : sentences(
    n === 1 ? msg('Total {total} (un mes): {detail}.', { total, detail }) : msg('Total {total} ({n} meses): {detail}.', { total, n, detail }),
    credit > 0 && msg('A favor: {amount}.', { amount: moneyText(credit) }),
  );
  return { k: 'payment_marked', l: url, t, b };
}

/** Un aviso para un destinatario con un único papel (administra, `recipientIsOwner`, o deudor) y un único sentido (marcas o desmarcas). */
function note(list: Net[], recipientIsOwner: boolean): Note {
  const pay = list[0]!.sign === 1;
  const actor = list[0]!.actor;
  const third = (e: Net) => recipientIsOwner && isThird(e);
  const total = moneyText(list.reduce((n, e) => n + e.amount_cents, 0));
  const products = new Set(list.map((e) => e.product_id));
  const l = products.size === 1 ? productUrl(list[0]!.product_id) : '/';
  const k: NotificationKind = pay ? 'payment_marked' : 'payment_unmarked';

  if (list.length === 1) {
    const e = list[0]!;
    const { product } = e;
    const debtor = third(e) ? e.debtor! : null;
    const what = { amount: total, month: monthText(e.period) };
    if (pay) {
      if (debtor !== null) return { k, l, t: msg('{actor} marcou o pagamento de {debtor} en {product}', { actor, debtor, product }), b: msg('Marcado como pagado: {amount} de {month}.', what) };
      if (recipientIsOwner) return { k, l, t: msg('{actor} pagou {product}', { actor, product }), b: msg('Marcou como pagado {amount} de {month}.', what) };
      return { k, l, t: msg('{actor} confirmou o teu pagamento de {product}', { actor, product }), b: msg('Marcado como pagado: {amount} de {month}.', what) };
    }
    return {
      k, l,
      t: debtor !== null ? msg('{actor} desmarcou o pagamento de {debtor} en {product}', { actor, debtor, product })
        : msg('{actor} desmarcou un pagamento de {product}', { actor, product }),
      b: (lang) => capitalize(msg('{month} ({amount}) volve estar pendente.', what)(lang)),
    };
  }

  const detail = detailText([...Map.groupBy(list, (e) => `${e.product_id}:${third(e) ? e.debtor_id : ''}`).values()].map((g) => ({
    label: third(g[0]!) ? msg('{product} de {debtor}', { product: g[0]!.product, debtor: g[0]!.debtor! }) : literal(g[0]!.product),
    periods: g.map((e) => e.period),
  })), MAX_ITEMS);
  const n = list.length;
  if (pay) {
    return {
      k, l, t: recipientIsOwner ? msg('{actor} marcou {n} pagamentos', { actor, n }) : msg('{actor} confirmou {n} pagamentos', { actor, n }),
      b: msg('Total {total}: {detail}.', { total, detail }),
    };
  }
  return { k, l, t: msg('{actor} desmarcou {n} pagamentos', { actor, n }), b: msg('Volven estar pendentes {total}: {detail}.', { total, detail }) };
}

/**
 * Agrupa los eventos leídos por (destinatario, actor). Dentro del grupo, las marcas y desmarcas del mismo cargo se
 * compensan (si todo se anula, el grupo no avisa pero sus eventos se borran igual). Un grupo da como mucho un aviso
 * por papel del destinatario (administra/deudor) y sentido (marcas/desmarcas); normalmente, uno.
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
      const mine = (e: EventRow) => (e.owner_id === e.recipient_id || (e.debtor_id !== null && e.debtor_id !== e.recipient_id)) === recipientIsOwner;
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
