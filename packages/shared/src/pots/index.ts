// Regla 33: botes (gastos compartidos). Tipos da API e lóxica pura de reparto, saldos e liquidación.
import type { UserPublic } from '../core/api.ts';
import type { Day } from '../core/days.ts';
import type { PendingInvite } from '../core/invitations.ts';

export const MAX_POT_MEMBERS = 50;
export const MAX_EXPENSE_TITLE = 80;
export const MAX_EXPENSE_CENTS = 10_000_000;
export const MAX_ITEMS = 100;
export const MAX_ITEM_NAME = 80;
export const MAX_TICKET_BYTES = 10 * 1024 * 1024;
export const TICKET_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
/** Ata este número de saldos non nulos a liquidación é exacta (DP en 2^n); por riba, voraz. */
export const EXACT_SETTLE_MAX = 14;

export type PotVisibility = 'private' | 'public';
export type ExpenseKind = 'expense' | 'transfer';

export type PotSummary = {
  id: number;
  name: string;
  visibility: PotVisibility;
  isAdmin: boolean;
  members: number;
  /** Os primeiros, para os avatares; quen consulta vai ao final. */
  people: UserPublic[];
  /** false: bote alleo que abre o admin da app. */
  isMember: boolean;
  /** O meu saldo neto: > 0 débenme, < 0 debo. */
  balanceCents: number;
};
/** GET /pots */
export type PotListResponse = { pots: PotSummary[] };
/** POST /pots → 201 PotDetail */
export type CreatePotRequest = { name: string; visibility: PotVisibility };
/** PATCH /pots/:id (admin) → PotDetail */
export type UpdatePotRequest = { name?: string; visibility?: PotVisibility };

export type PotMember = { user: UserPublic; isAdmin: boolean };
export type Split = { userId: number; amountCents: number };

/** Produto dun gasto que se reparte por produtos (regra 43): divídese entre quen o escolle. */
export type ExpenseItem = { id: number; name: string; amountCents: number; claimedBy: number[] };

export type Expense = {
  id: number;
  kind: ExpenseKind;
  title: string;
  day: Day;
  amountCents: number;
  paidBy: number;
  createdBy: number;
  /** Nun bote privado, quen non pagou só ve a súa parte. */
  splits: Split[];
  ticket: TicketType | null;
  /** Cargo de subscrición traído ao bote. */
  chargeId: number | null;
  canEdit: boolean;
  /** null: non se reparte por produtos. O que ninguén escolleu conta na parte de quen pagou. */
  items: ExpenseItem[] | null;
  /** O que cada un xa marcou como pagado da súa parte (nun privado, só o teu e o que che pagaron). */
  payments: Split[];
  /** Pagamento da parte dun ticket: o seu gasto. */
  settlesId: number | null;
};

export type Transfer = { from: number; to: number; amountCents: number };

/**
 * GET /pots/:id. Nun bote privado (e se non es admin da app) só van os gastos nos que pagas ou participas, o teu saldo
 * e as transferencias túas; nun público, todo.
 */
export type PotDetail = {
  id: number;
  name: string;
  visibility: PotVisibility;
  isAdmin: boolean;
  /** Ve todo: bote público ou admin da app. */
  seesAll: boolean;
  members: PotMember[];
  /** Só para admins. */
  invited: PendingInvite[];
  /** Antigos membros que aparecen nos gastos. */
  others: UserPublic[];
  expenses: Expense[];
  /** Pagado e gastado: só gastos. Neto: tamén os pagamentos entre membros. */
  balances: { userId: number; paidCents: number; owedCents: number; netCents: number }[];
  transfers: Transfer[];
};

/**
 * POST /pots/:id/expenses → 201 Expense. Reparto: iguais entre `userIds`, importes por persoa ou produtos que cadaquén escolle
 * (ambos suman o total). Ao editar, os produtos con `id` conservan quen os escolleu.
 */
export type ExpenseRequest = {
  title: string;
  day: Day;
  amountCents: number;
  paidBy: number;
  split: { mode: 'equal'; userIds: number[] } | { mode: 'amounts'; splits: Split[] }
    | { mode: 'items'; items: { id?: number; name: string; amountCents: number }[] };
};
/**
 * PUT /pots/:id/expenses/:expenseId/claims → Expense. Os produtos que son meus (substitúen os de antes). `payCents`: ademais marca
 * como pagado a quen puxo o diñeiro o que me falta da miña parte (409 share_changed se non coincide); sen el, queda no saldo.
 */
export type ClaimsRequest = { itemIds: number[]; payCents?: number };
/** GET /pots/read-ticket → AiQuota. POST /pots/:id/read-ticket {image: data URL JPEG} → TicketReading (non garda nada). */
export type TicketReading = { title: string; day: Day | null; totalCents: number; items: { name: string; quantity: number; amountCents: number }[] };
export const MAX_READ_CHARS = 2_000_000;
/** POST /pots/:id/settle → 201 Expense (kind transfer). Mándao o que paga ou o que cobra; avisa ao outro. */
export type SettleRequest = Transfer;
/** GET /pots/:id/importable → cargos sen pagar de produtos meus cuxo debedor é membro do bote. */
export type ImportableCharge = { chargeId: number; product: string; period: string; debtor: number; amountCents: number };
export type ImportableResponse = { charges: ImportableCharge[] };
/** POST /pots/:id/import {chargeIds} → 201 { imported } */
export type ImportRequest = { chargeIds: number[] };

/** Reparto a partes iguais en céntimos: os que sobran van, un a un, aos primeiros (ids ordenados). */
export function splitEqual(totalCents: number, userIds: number[]): Split[] {
  const ids = [...new Set(userIds)].sort((a, b) => a - b);
  if (ids.length === 0) return [];
  const base = Math.floor(totalCents / ids.length);
  const rest = totalCents - base * ids.length;
  return ids.map((userId, i) => ({ userId, amountCents: base + (i < rest ? 1 : 0) }));
}

/** Parte de cada un nun gasto por produtos. O que ninguén escolleu queda a nome de quen pagou. Como o SQL de `resplit` na API. */
export function splitItems(items: { amountCents: number; claimedBy: number[] }[], paidBy: number): Split[] {
  const out = new Map<number, number>();
  for (const i of items) {
    for (const s of splitEqual(i.amountCents, i.claimedBy.length > 0 ? i.claimedBy : [paidBy])) out.set(s.userId, (out.get(s.userId) ?? 0) + s.amountCents);
  }
  return [...out].filter(([, amountCents]) => amountCents > 0).sort((a, b) => a[0] - b[0]).map(([userId, amountCents]) => ({ userId, amountCents }));
}

/** O que escolleu `userId`: en quen pagou, sen contar o que ninguén escolleu. */
export const claimedShare = (items: { amountCents: number; claimedBy: number[] }[], userId: number): number =>
  splitItems(items.filter((i) => i.claimedBy.includes(userId)), 0).find((s) => s.userId === userId)?.amountCents ?? 0;

/** Reparte a diferenza en proporción para que sumen `total` (≥ 1 céntimo por importe). */
export function scaleItems(amounts: number[], total: number): number[] {
  const sum = amounts.reduce((n, a) => n + a, 0);
  if (sum <= 0 || total < amounts.length) return amounts;
  let before = 0;
  let given = 0;
  return amounts.map((a, i) => {
    before += a;
    // Redondear o acumulado fai que o último cadre; déixase sitio para 1 céntimo en cada un dos seguintes.
    const upTo = Math.min(Math.max(Math.round((before * total) / sum), given + 1), total - (amounts.length - 1 - i));
    const out = upTo - given;
    given = upTo;
    return out;
  });
}

type Entry = { paidBy: number; amountCents: number; splits: Split[] };

/** Neto por usuario (pagado − consumido). Unha transferencia é un gasto pagado polo debedor co acredor como único beneficiario. */
export function netBalances(entries: Entry[]): Map<number, { paid: number; owed: number }> {
  const out = new Map<number, { paid: number; owed: number }>();
  const at = (id: number) => out.get(id) ?? (out.set(id, { paid: 0, owed: 0 }), out.get(id)!);
  for (const e of entries) {
    at(e.paidBy).paid += e.amountCents;
    for (const s of e.splits) at(s.userId).owed += s.amountCents;
  }
  return out;
}

/** O que máis debe paga ao que máis lle deben, ata cuadrar. Como moito n − 1 transferencias. */
function greedy(people: [number, number][]): Transfer[] {
  const debt = people.filter(([, v]) => v < 0).map(([id, v]) => ({ id, v: -v }));
  const cred = people.filter(([, v]) => v > 0).map(([id, v]) => ({ id, v }));
  const out: Transfer[] = [];
  const byAmount = (a: { id: number; v: number }, b: { id: number; v: number }) => b.v - a.v || a.id - b.id;
  for (;;) {
    debt.sort(byAmount);
    cred.sort(byAmount);
    const d = debt[0];
    const c = cred[0];
    if (!d || !c || d.v === 0 || c.v === 0) return out;
    const x = Math.min(d.v, c.v);
    out.push({ from: d.id, to: c.id, amountCents: x });
    d.v -= x;
    c.v -= x;
  }
}

/**
 * Liquidación co mínimo de transferencias. O mínimo é n − k, con k o máximo de subgrupos disxuntos que suman cero:
 * DP sobre subconxuntos (dp[m] = max dp[m sen i] + [suma(m) = 0]); cada subgrupo liquídase con voraz (tamaño − 1).
 * Os netos deben sumar 0.
 */
export function settle(nets: Map<number, number>): Transfer[] {
  const people = [...nets].filter(([, v]) => v !== 0).sort((a, b) => a[0] - b[0]);
  const n = people.length;
  if (n > EXACT_SETTLE_MAX) return greedy(people);
  const full = (1 << n) - 1;
  const sum = new Int32Array(full + 1);
  const dp = new Int8Array(full + 1);
  for (let m = 1; m <= full; m++) {
    const low = 31 - Math.clz32(m & -m);
    sum[m] = sum[m & (m - 1)]! + people[low]![1];
    let best = 0;
    for (let r = m; r; r &= r - 1) {
      const v = dp[m & ~(r & -r)]!;
      if (v > best) best = v;
    }
    dp[m] = best + (sum[m] === 0 ? 1 : 0);
  }
  // Orde de engadido: os prefixos que suman 0 son os subgrupos.
  const order: number[] = [];
  for (let m = full; m; ) {
    const bonus = sum[m] === 0 ? 1 : 0;
    let pick = -1;
    for (let r = m; r; r &= r - 1) {
      const i = 31 - Math.clz32(r & -r);
      if (dp[m & ~(1 << i)]! + bonus === dp[m]) {
        pick = i;
        break;
      }
    }
    order.unshift(pick);
    m &= ~(1 << pick);
  }
  const out: Transfer[] = [];
  let group: [number, number][] = [];
  let acc = 0;
  for (const i of order) {
    group.push(people[i]!);
    acc += people[i]![1];
    if (acc === 0) {
      out.push(...greedy(group));
      group = [];
    }
  }
  return out;
}

export type NotificationKind = 'pot_expense' | 'pot_settled' | 'pot_unsettled' | 'pot_visibility' | 'pot_changed';
export const TOPICS = {
  pot_expenses: ['pot_expense'],
  pot_payments: ['pot_settled', 'pot_unsettled'],
  pot_changes: ['pot_visibility', 'pot_changed'],
} as const satisfies Record<string, readonly NotificationKind[]>;
/** GET /admin/users/:id: `isAdmin` y saldo son los de ese usuario. */
export type PotsAdminDetail = { pots: PotSummary[] };
