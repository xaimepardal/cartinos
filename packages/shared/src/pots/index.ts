// Regla 33: botes (gastos compartidos). Tipos da API e lóxica pura de reparto, saldos e liquidación.
import type { UserPublic } from '../core/api.ts';
import type { Day } from '../core/days.ts';
import type { PendingInvite } from '../core/invitations.ts';

export const MAX_POT_MEMBERS = 50;
export const MAX_EXPENSE_TITLE = 80;
export const MAX_EXPENSE_CENTS = 10_000_000;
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

/** POST /pots/:id/expenses → 201 Expense. Reparto: iguais entre `userIds` ou importes por persoa (suman o total). */
export type ExpenseRequest = {
  title: string;
  day: Day;
  amountCents: number;
  paidBy: number;
  split: { mode: 'equal'; userIds: number[] } | { mode: 'amounts'; splits: Split[] };
};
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
