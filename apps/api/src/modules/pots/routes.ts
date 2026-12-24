// Regla 33: botes. Só os membros (e o admin da app, que pode todo) ven un bote; 404 para o resto. Nun bote privado cada
// un só ve os gastos nos que paga ou participa, o seu saldo e as súas transferencias. Os saldos calcúlanse ao ler.
import { type Text, moneyText, addDays, isDay, monthLabel, todayOf } from '@colegas/shared';
import {
  claimedShare,
  MAX_EXPENSE_CENTS,
  MAX_EXPENSE_TITLE,
  MAX_ITEM_NAME,
  MAX_ITEMS,
  MAX_READ_CHARS,
  netBalances,
  settle,
  splitEqual,
  splitItems,
  TICKET_TYPES,
  type Expense,
  type ExpenseItem,
  type ExpenseKind,
  type ImportableCharge,
  type PotDetail,
  type PotListResponse,
  type PotSummary,
  type PotVisibility,
  type Split,
  type TicketType,
} from '@colegas/shared/pots';
import { aiQuota } from '../../core/ai.ts';
import { requireUser, type Ctx } from '../../core/context.ts';
import { all, first, run, stmt, type Stmt } from '../../core/d1.ts';
import { readFile, removeFiles, requireFiles, versionedReply } from '../../core/files.ts';
import { activityInsert } from '../../core/activity.ts';
import { deletedText, deleteGroup, goneNotice, groupMembers, inviteToGroup, parseName, peopleSql, pendingStatement, removedText, toPending, toPeople } from '../../core/groups.ts';
import { forbidden, HttpError, isConstraintViolation, notFound, readJson, type Router } from '../../core/http.ts';
import type { ModuleEnv } from '../../core/module.ts';
import { toUserPublic, type UserRow } from '../../core/model.ts';
import { storageFits, storageFull } from '../../core/storage.ts';
import { compact, notificationsInsert } from '../../core/notify.ts';
import { expenseData, type ClaimData, type ExpenseData, type PaymentData } from './activity.ts';
import { NO_TICKET, readTicket, ticketKey } from './files.ts';
import { POT, potUrl } from './group.ts';
import { msg } from './i18n.ts';
import { readTicketPhoto } from './ticket-reader.ts';

/** Quen ten os cargos traídos (ChargesPort). */
export const HOLDER = 'pots';

const potNotFound = () => notFound(msg('Bote non atopado.'));
const bad = (code: string, message: Text, field: string) => new HttpError(400, code, message, field);

type Access = { id: number; name: string; visibility: PotVisibility; member: boolean; isAdmin: boolean; seesAll: boolean };

/** Membro ou admin da app; o admin da app é admin de calquera bote e ve todo. */
async function access(ctx: Ctx, potId: number, userId: number): Promise<Access> {
  const r = await first<{ name: string; visibility: PotVisibility; is_admin: number | null }>(ctx.db,
    'SELECT p.name, p.visibility, m.is_admin FROM pots p LEFT JOIN pot_members m ON m.pot_id = p.id AND m.user_id = ?2 WHERE p.id = ?1',
    potId, userId);
  if (!r || (r.is_admin === null && !ctx.isAdmin)) throw potNotFound();
  return {
    id: potId, name: r.name, visibility: r.visibility, member: r.is_admin !== null,
    isAdmin: r.is_admin === 1 || ctx.isAdmin, seesAll: r.visibility === 'public' || ctx.isAdmin,
  };
}

async function requirePotAdmin(ctx: Ctx, potId: number, userId: number): Promise<Access> {
  const a = await access(ctx, potId, userId);
  if (!a.isAdmin) throw forbidden(msg('Só os administradores do bote poden facelo.'));
  return a;
}

type ExpenseRow = {
  id: number; kind: ExpenseKind; title: string; day: string; amount_cents: number; paid_by: number; created_by: number;
  charge_id: number | null; ticket_type: TicketType | null; ticket_bytes: number; ticket_by: number | null; splits: string;
  settles_id: number | null; items: string; payments: string;
};
const EXPENSE_SQL = `SELECT e.id, e.kind, e.title, e.day, e.amount_cents, e.paid_by, e.created_by, e.charge_id, e.ticket_type, e.ticket_bytes, e.ticket_by,
  (SELECT json_group_array(json_object('userId', user_id, 'amountCents', amount_cents)) FROM pot_splits s WHERE s.expense_id = e.id) AS splits, e.settles_id,
  (SELECT json_group_array(json_object('id', i.id, 'name', i.name, 'amountCents', i.amount_cents,
     'claimedBy', json((SELECT json_group_array(user_id) FROM pot_item_claims c WHERE c.item_id = i.id))))
   FROM (SELECT * FROM pot_items WHERE expense_id = e.id ORDER BY position, id) i) AS items,
  (SELECT json_group_array(json_object('userId', t.paid_by, 'amountCents', t.amount_cents)) FROM pot_expenses t
   JOIN pot_splits s ON s.expense_id = t.id AND s.user_id = e.paid_by WHERE t.settles_id = e.id) AS payments
  FROM pot_expenses e`;

const activity = (ctx: Ctx, targetId: number, verb: string, data: object, ref?: number | string) =>
  activityInsert(ctx, ctx.user!.id, { scope: POT.kind, targetId, verb, data, ...(ref === undefined ? {} : { ref }) });
/** O recén inserido no batch. */
const LAST_EXPENSE = '(SELECT max(id) FROM pot_expenses)';
const rowData = (a: Access, r: ExpenseRow, splits: Split[]): ExpenseData =>
  expenseData(a.visibility === 'public', { title: r.title, amountCents: r.amount_cents, paidBy: r.paid_by, createdBy: r.created_by, splits, byItems: parseItems(r) !== null });
const namesOf = async (ctx: Ctx, ...ids: number[]): Promise<string[]> => {
  const names = new Map((await all<{ id: number; username: string }>(ctx.db, 'SELECT id, username FROM users WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(ids)))
    .map((u) => [u.id, u.username]));
  return ids.map((id) => names.get(id) ?? '?');
};

const paymentData = async (ctx: Ctx, a: Access, from: number, to: number, cents: number): Promise<PaymentData> => {
  const [fromName, toName] = await namesOf(ctx, from, to) as [string, string];
  return { from, to, fromName, toName, cents, open: a.visibility === 'public' };
};

const parseSplits = (r: ExpenseRow): Split[] => JSON.parse(r.splits);
const parseItems = (r: ExpenseRow): ExpenseItem[] | null => {
  const items = JSON.parse(r.items) as ExpenseItem[];
  return items.length > 0 ? items : null;
};
const paidBefore = (payments: Split[], userId: number) => payments.reduce((n, p) => n + (p.userId === userId ? p.amountCents : 0), 0);
/** Un gasto por produtos veno todos, tamén nun privado: se non, ninguén podería escoller o seu. */
const involves = (r: ExpenseRow, splits: Split[], userId: number) =>
  r.items !== '[]' ||
  r.paid_by === userId || r.created_by === userId || splits.some((s) => s.userId === userId);
/** Gasto: quen o creou, quen pagou ou un admin. Transferencia: as dúas partes ou un admin. */
const canEdit = (a: Access, r: ExpenseRow, splits: Split[], userId: number) =>
  a.isAdmin || r.paid_by === userId || (r.kind === 'expense' ? r.created_by === userId : splits.some((s) => s.userId === userId));

function toExpense(a: Access, r: ExpenseRow, userId: number): Expense {
  const splits = parseSplits(r);
  // Nun privado, quen só participa ve a súa parte (o que paga e quen o creou ven todo o reparto).
  const items = parseItems(r);
  const mine = a.seesAll || r.paid_by === userId;
  const full = mine || r.created_by === userId || items !== null;
  const payments = JSON.parse(r.payments) as Split[];
  return {
    id: r.id, kind: r.kind, title: r.title, day: r.day, amountCents: r.amount_cents, paidBy: r.paid_by, createdBy: r.created_by,
    splits: full ? splits : splits.filter((s) => s.userId === userId), ticket: r.ticket_type, chargeId: r.charge_id,
    canEdit: canEdit(a, r, splits, userId), items, payments: mine ? payments : payments.filter((p) => p.userId === userId), settlesId: r.settles_id,
  };
}

async function detail(ctx: Ctx, id: number, userId: number): Promise<PotDetail> {
  const a = await access(ctx, id, userId);
  const { db } = ctx;
  const [members, expenses, others, pending] = await db.batch([
    stmt(db, `SELECT u.id, u.username, u.avatar_updated_at, m.is_admin FROM pot_members m JOIN users u ON u.id = m.user_id
              WHERE m.pot_id = ? ORDER BY m.is_admin DESC, u.username`, id),
    stmt(db, `${EXPENSE_SQL} WHERE e.pot_id = ? ORDER BY e.day DESC, e.id DESC`, id),
    // Antigos membros que aparecen en gastos (para o nome).
    stmt(db, `SELECT DISTINCT u.id, u.username, u.avatar_updated_at FROM users u WHERE u.id IN (
                SELECT paid_by FROM pot_expenses WHERE pot_id = ?1 UNION SELECT s.user_id FROM pot_splits s JOIN pot_expenses e ON e.id = s.expense_id WHERE e.pot_id = ?1)
              AND u.id NOT IN (SELECT user_id FROM pot_members WHERE pot_id = ?1)`, id),
    pendingStatement(db, POT, id),
  ]);
  const rows = expenses!.results as ExpenseRow[];
  const entries = rows.map((r) => ({ paidBy: r.paid_by, amountCents: r.amount_cents, splits: parseSplits(r) }));
  const nets = new Map([...netBalances(entries)].map(([u, t]) => [u, t.paid - t.owed]));
  // Pagado e gastado contan só os gastos; os pagamentos entre membros só moven o neto.
  const totals = netBalances(entries.filter((_, i) => rows[i]!.kind === 'expense'));
  for (const u of nets.keys()) if (!totals.has(u)) totals.set(u, { paid: 0, owed: 0 });
  const visible = (u: number) => a.seesAll || u === userId;
  return {
    id, name: a.name, visibility: a.visibility, isAdmin: a.isAdmin, seesAll: a.seesAll,
    members: (members!.results as (UserRow & { is_admin: number })[]).map((u) => ({ user: toUserPublic(u), isAdmin: u.is_admin === 1 })),
    invited: a.isAdmin ? toPending(pending!.results) : [],
    others: (others!.results as UserRow[]).map(toUserPublic),
    expenses: rows.filter((r, i) => a.seesAll || involves(r, entries[i]!.splits, userId)).map((r) => toExpense(a, r, userId)),
    balances: [...totals].filter(([u]) => visible(u)).map(([u, t]) => ({ userId: u, paidCents: t.paid, owedCents: t.owed, netCents: nets.get(u)! })),
    transfers: settle(nets).filter((t) => a.seesAll || t.from === userId || t.to === userId),
  };
}

async function loadExpense(ctx: Ctx, a: Access, expenseId: number, userId: number): Promise<{ row: ExpenseRow; splits: Split[] }> {
  const row = await first<ExpenseRow>(ctx.db, `${EXPENSE_SQL} WHERE e.id = ? AND e.pot_id = ?`, expenseId, a.id);
  const splits = row ? parseSplits(row) : [];
  if (!row || !(a.seesAll || involves(row, splits, userId))) throw notFound(msg('Gasto non atopado.'));
  return { row, splits };
}

const memberIds = async (ctx: Ctx, potId: number): Promise<Set<number>> => new Set(await groupMembers(ctx.db, POT, potId));

const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const isCents = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= MAX_EXPENSE_CENTS;

type ParsedExpense = { title: string; day: string; amountCents: number; paidBy: number; splits: Split[]; items: ItemInput[] | null };
type ItemInput = { id: number | null; name: string; amountCents: number };

/** `existing`: os produtos que xa ten, ao editar. */
function parseItemsInput(raw: unknown, existing: ExpenseItem[]): ItemInput[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_ITEMS) throw bad('invalid_items', msg('Pon de 1 a {n} produtos.', { n: MAX_ITEMS }), 'split');
  const free = new Set(existing.map((i) => i.id));
  return raw.map((i: Record<string, unknown> | null) => {
    const name = typeof i?.name === 'string' ? i.name.trim() : '';
    if (name.length < 1 || name.length > MAX_ITEM_NAME) throw bad('invalid_items', msg('Cada produto precisa un nome de 1 a {n} caracteres.', { n: MAX_ITEM_NAME }), 'split');
    if (!isCents(i!.amountCents)) throw bad('invalid_items', msg('Importe non válido.'), 'split');
    if (i!.id !== undefined && !free.delete(i!.id as number)) throw itemsChanged();
    return { id: (i!.id as number | undefined) ?? null, name, amountCents: i!.amountCents };
  });
}

/** Valida o corpo dun gasto contra os membros actuais. */
function parseExpense(ctx: Ctx, body: Record<string, unknown>, members: Set<number>, existing: ExpenseItem[] = []): ParsedExpense {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (title.length < 1 || title.length > MAX_EXPENSE_TITLE) throw bad('invalid_title', msg('Concepto de 1 a {n} caracteres.', { n: MAX_EXPENSE_TITLE }), 'title');
  const today = todayOf(ctx.now());
  if (!isDay(body.day) || body.day < addDays(today, -3650) || body.day > addDays(today, 365)) throw bad('invalid_day', msg('Data non válida.'), 'day');
  if (!isCents(body.amountCents)) throw bad('invalid_amount', msg('Importe non válido.'), 'amountCents');
  const amountCents = body.amountCents;
  if (!isId(body.paidBy) || !members.has(body.paidBy)) throw bad('invalid_payer', msg('Quen paga ten que ser do bote.'), 'paidBy');
  const split = body.split as Record<string, unknown> | undefined;
  let splits: Split[];
  let items: ItemInput[] | null = null;
  if (split?.mode === 'equal') {
    const ids = split.userIds;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((u) => isId(u) && members.has(u))) {
      throw bad('invalid_split', msg('Escolle quen participa (membros do bote).'), 'split');
    }
    splits = splitEqual(amountCents, ids as number[]);
  } else if (split?.mode === 'amounts') {
    const raw = split.splits;
    if (!Array.isArray(raw) || raw.length === 0) throw bad('invalid_split', msg('Indica o importe de cada un.'), 'split');
    const seen = new Set<number>();
    splits = raw.map((s: { userId?: unknown; amountCents?: unknown }) => {
      if (!isId(s?.userId) || !members.has(s.userId) || seen.has(s.userId)) throw bad('invalid_split', msg('Cada parte ten que ser dun membro distinto.'), 'split');
      if (!Number.isSafeInteger(s.amountCents) || (s.amountCents as number) < 0) throw bad('invalid_split', msg('Importe non válido.'), 'split');
      seen.add(s.userId);
      return { userId: s.userId, amountCents: s.amountCents as number };
    }).filter((s) => s.amountCents > 0);
    if (splits.reduce((t, s) => t + s.amountCents, 0) !== amountCents) {
      throw bad('split_mismatch', msg('As partes teñen que sumar {amount}.', { amount: moneyText(amountCents) }), 'split');
    }
  } else if (split?.mode === 'items') {
    items = parseItemsInput(split.items, existing);
    if (items.reduce((t, i) => t + i.amountCents, 0) !== amountCents) {
      throw bad('split_mismatch', msg('Os produtos teñen que sumar {amount}.', { amount: moneyText(amountCents) }), 'split');
    }
    splits = splitItems(items.map((i) => ({ ...i, claimedBy: existing.find((e) => e.id === i.id)?.claimedBy ?? [] })), body.paidBy);
  } else {
    throw bad('invalid_split', msg('Reparto non válido.'), 'split');
  }
  return { title, day: body.day, amountCents, paidBy: body.paidBy, splits, items };
}

/** Garda os produtos de `expenseSql`: actualiza os que teñen id, engade os novos e borra o resto. */
const itemWrites = (ctx: Ctx, expenseSql: string, items: ItemInput[]): Stmt[] => {
  const json = JSON.stringify(items);
  return [
    stmt(ctx.db, `DELETE FROM pot_items WHERE expense_id = ${expenseSql} AND id NOT IN (SELECT j.value ->> '$.id' FROM json_each(?) j WHERE j.value ->> '$.id' IS NOT NULL)`, json),
    stmt(ctx.db, `UPDATE pot_items SET (position, name, amount_cents) =
      (SELECT j.key, j.value ->> '$.name', j.value ->> '$.amountCents' FROM json_each(?) j WHERE j.value ->> '$.id' = pot_items.id) WHERE expense_id = ${expenseSql}`, json),
    stmt(ctx.db, `INSERT INTO pot_items (expense_id, position, name, amount_cents)
      SELECT ${expenseSql}, j.key, j.value ->> '$.name', j.value ->> '$.amountCents' FROM json_each(?) j WHERE j.value ->> '$.id' IS NULL`, json),
    ...resplit(ctx, expenseSql),
  ];
};

/** Recalcula as partes dun gasto por produtos no propio batch: dúas persoas escollendo á vez non se pisan. Como `splitItems`. */
const resplit = (ctx: Ctx, expenseSql: string): Stmt[] => [
  stmt(ctx.db, `DELETE FROM pot_splits WHERE expense_id = ${expenseSql}`),
  stmt(ctx.db, `WITH parts AS (
      SELECT c.user_id, i.amount_cents / count(*) OVER item
        + (row_number() OVER (PARTITION BY c.item_id ORDER BY c.user_id) <= i.amount_cents % count(*) OVER item) AS cents
      FROM pot_items i JOIN pot_item_claims c ON c.item_id = i.id WHERE i.expense_id = ${expenseSql} WINDOW item AS (PARTITION BY c.item_id))
    INSERT INTO pot_splits (expense_id, user_id, amount_cents)
    SELECT ${expenseSql}, user_id, sum(cents) FROM (
      SELECT user_id, cents FROM parts
      UNION ALL SELECT paid_by, amount_cents - (SELECT coalesce(sum(cents), 0) FROM parts) FROM pot_expenses WHERE id = ${expenseSql})
    GROUP BY user_id HAVING sum(cents) > 0`),
];

const itemsChanged = () => new HttpError(409, 'items_changed', msg('Alguén cambiou os produtos mentres tanto. Volve abrir o ticket.'));

const splitsInsert = (ctx: Ctx, expenseSql: string, splits: Split[]) =>
  stmt(ctx.db, `INSERT INTO pot_splits (expense_id, user_id, amount_cents)
    SELECT ${expenseSql}, j.value ->> '$.userId', j.value ->> '$.amountCents' FROM json_each(?) j`, JSON.stringify(splits));

/** Volven a pendente os cargos traídos nos gastos que cumpren `where` (como desmarcalos en Subscricións). */
export const releaseCharges = (env: ModuleEnv, where: string, ...params: unknown[]): Stmt[] =>
  env.modules.ports.charges?.release(env, HOLDER, { sql: `SELECT charge_id FROM pot_expenses WHERE charge_id IS NOT NULL AND ${where}`, params }) ?? [];

export const ticketKeys = async (env: ModuleEnv, where: string, ...params: unknown[]) =>
  (await all<{ id: number }>(env.db, `SELECT id FROM pot_expenses WHERE ticket_type IS NOT NULL AND ${where}`, ...params)).map((r) => ticketKey(r.id));

/** Botes de `userId`; con `seesAll`, tamén o resto e como admin de todos (o admin da app). */
export async function potsOf(ctx: Ctx, userId: number, seesAll: boolean): Promise<PotSummary[]> {
  const rows = await all<{ id: number; name: string; visibility: PotVisibility; is_admin: number | null; members: number; people: string; balance: number }>(ctx.db,
    `SELECT p.id, p.name, p.visibility, m.is_admin,
            (SELECT count(*) FROM pot_members x WHERE x.pot_id = p.id) AS members,
            ${peopleSql(POT, 'p.id')} AS people,
            coalesce((SELECT sum(amount_cents) FROM pot_expenses e WHERE e.pot_id = p.id AND e.paid_by = ?1), 0)
              - coalesce((SELECT sum(s.amount_cents) FROM pot_splits s JOIN pot_expenses e ON e.id = s.expense_id WHERE e.pot_id = p.id AND s.user_id = ?1), 0) AS balance
     FROM pots p LEFT JOIN pot_members m ON m.pot_id = p.id AND m.user_id = ?1
     WHERE m.user_id IS NOT NULL OR ?2 ORDER BY m.user_id IS NULL, p.name COLLATE NOCASE, p.id`,
    userId, seesAll ? 1 : 0);
  return rows.map((r) => ({
    id: r.id, name: r.name, visibility: r.visibility, isAdmin: r.is_admin === 1 || seesAll, members: r.members,
    people: toPeople(r.people), isMember: r.is_admin !== null, balanceCents: r.balance,
  }));
}

export function potRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/pots', async (ctx) => {
    const user = requireUser(ctx);
    return { json: { pots: await potsOf(ctx, user.id, ctx.isAdmin) } satisfies PotListResponse };
  });

  router.add('POST', '/api/pots', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = parseName(body.name);
    const visibility = body.visibility;
    if (visibility !== 'private' && visibility !== 'public') throw bad('invalid_visibility', msg('Escolle privado ou público.'), 'visibility');
    const { db } = ctx;
    const now = ctx.now().toISOString();
    const results = await db.batch([
      stmt(db, 'INSERT INTO pots (name, visibility, created_by, created_at) VALUES (?, ?, ?, ?) RETURNING id', name, visibility, user.id, now),
      stmt(db, 'INSERT INTO pot_members (pot_id, user_id, is_admin, added_at) VALUES ((SELECT max(id) FROM pots), ?, 1, ?)', user.id, now),
    ]);
    const id = (results[0]!.results[0] as { id: number }).id;
    return { status: 201, json: await detail(ctx, id, user.id) };
  });

  router.add('GET', '/api/pots/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('PATCH', '/api/pots/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = body.name === undefined ? undefined : parseName(body.name);
    const visibility = body.visibility;
    if (visibility !== undefined && visibility !== 'private' && visibility !== 'public') throw bad('invalid_visibility', msg('Escolle privado ou público.'), 'visibility');
    const a = await requirePotAdmin(ctx, id!, user.id);
    const { db } = ctx;
    const changed = visibility !== undefined && visibility !== a.visibility;
    const members = changed ? [...await memberIds(ctx, id!)] : [];
    await db.batch(compact([
      stmt(db, 'UPDATE pots SET name = coalesce(?, name), visibility = coalesce(?, visibility) WHERE id = ?', name ?? null, visibility ?? null, id!),
      name !== undefined && name !== a.name && activity(ctx, id!, 'renamed', { from: a.name }),
      changed && notificationsInsert(ctx, user.id, members.map((u) => ({
        userId: u, kind: 'pot_visibility', 
        title: visibility === 'public' ? msg('O bote «{name}» agora é público', { name: name ?? a.name }) : msg('O bote «{name}» agora é privado', { name: name ?? a.name }),
        body: visibility === 'public' ? msg('Todos os do bote ven todos os gastos e saldos.') : msg('Cada un só ve os seus gastos e saldos.'), url: potUrl(id!),
      }))),
    ]));
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('DELETE', '/api/pots/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { name } = await requirePotAdmin(ctx, id!, user.id);
    const keys = await ticketKeys(ctx, 'pot_id = ?', id!);
    const members = await groupMembers(ctx.db, POT, id!);
    await ctx.db.batch(compact([
      ...releaseCharges(ctx, 'pot_id = ?', id!),
      ...deleteGroup(ctx.db, POT, id!),
      goneNotice(ctx, POT, members, name, deletedText(user.username)),
    ]));
    await removeFiles(ctx, keys);
    return { status: 204 };
  });

  // ---- Membros ----

  router.add('POST', '/api/pots/:id/members', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { username } = await readJson(ctx.req);
    const { name } = await requirePotAdmin(ctx, id!, user.id);
    await inviteToGroup(ctx, POT, id!, name, username);
    return { status: 201, json: await detail(ctx, id!, user.id) };
  });

  router.add('PATCH', '/api/pots/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (typeof body.isAdmin !== 'boolean') throw bad('invalid_admin', msg('isAdmin debe ser true ou false.'), 'isAdmin');
    await requirePotAdmin(ctx, id!, user.id);
    const before = await first<{ is_admin: number; username: string }>(ctx.db,
      'SELECT m.is_admin, u.username FROM pot_members m JOIN users u ON u.id = m.user_id WHERE m.pot_id = ? AND m.user_id = ?', id!, userId!);
    const r = await stmt(ctx.db,
      `UPDATE pot_members SET is_admin = ?3 WHERE pot_id = ?1 AND user_id = ?2
         AND (?3 = 1 OR EXISTS (SELECT 1 FROM pot_members o WHERE o.pot_id = ?1 AND o.user_id != ?2 AND o.is_admin = 1))`,
      id!, userId!, Number(body.isAdmin)).run();
    if (r.meta.changes === 0) {
      if (!before) throw notFound(msg('Non é membro do bote.'));
      throw new HttpError(409, 'last_admin', msg('Ten que quedar polo menos un administrador.'));
    }
    if (before && (before.is_admin === 1) !== body.isAdmin) await activity(ctx, id!, 'admin', { who: before.username, on: body.isAdmin }, userId!).run();
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('DELETE', '/api/pots/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    const self = userId === user.id;
    const { name } = self ? await access(ctx, id!, user.id) : await requirePotAdmin(ctx, id!, user.id);
    const { db } = ctx;
    const [target, counts, balance] = await db.batch([
      stmt(db, 'SELECT m.is_admin, u.username FROM pot_members m JOIN users u ON u.id = m.user_id WHERE m.pot_id = ? AND m.user_id = ?', id!, userId!),
      stmt(db, 'SELECT sum(is_admin) AS n, count(*) AS total FROM pot_members WHERE pot_id = ?', id!),
      stmt(db, `SELECT coalesce((SELECT sum(amount_cents) FROM pot_expenses WHERE pot_id = ?1 AND paid_by = ?2), 0)
        - coalesce((SELECT sum(s.amount_cents) FROM pot_splits s JOIN pot_expenses e ON e.id = s.expense_id WHERE e.pot_id = ?1 AND s.user_id = ?2), 0) AS net`,
        id!, userId!),
    ]);
    const t = target!.results[0] as { is_admin: number; username: string } | undefined;
    if (!t) throw notFound(msg('Non é membro do bote.'));
    const c = counts!.results[0] as { n: number; total: number };
    if ((balance!.results[0] as { net: number }).net !== 0) {
      throw new HttpError(409, 'has_balance', msg('Ten saldo pendente no bote: hai que liquidalo antes de saír.'));
    }
    if (c.total === 1) {
      const keys = await ticketKeys(ctx, 'pot_id = ?', id!);
      await db.batch(compact([
        ...releaseCharges(ctx, 'pot_id = ?', id!),
        ...deleteGroup(db, POT, id!),
        goneNotice(ctx, POT, [userId!], name, removedText(user.username)),
      ]));
      await removeFiles(ctx, keys);
      return { status: 204 };
    }
    if (t.is_admin && c.n === 1) throw new HttpError(409, 'last_admin', msg('Ten que quedar polo menos un administrador: nomea outro antes.'));
    await db.batch(compact([
      stmt(db, 'DELETE FROM pot_members WHERE pot_id = ? AND user_id = ?', id!, userId!),
      self ? activity(ctx, id!, 'left', {}) : activity(ctx, id!, 'removed', { who: t.username }),
      goneNotice(ctx, POT, [userId!], name, removedText(user.username)),
    ]));
    return { status: 204 };
  });

  // ---- Gastos ----

  router.add('POST', '/api/pots/:id/expenses', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const a = await access(ctx, id!, user.id);
    const e = parseExpense(ctx, body, await memberIds(ctx, id!));
    const { db } = ctx;
    const [ins] = await db.batch([
      stmt(db, `INSERT INTO pot_expenses (pot_id, kind, title, day, amount_cents, paid_by, created_by, created_at)
                VALUES (?, 'expense', ?, ?, ?, ?, ?, ?) RETURNING id`, id!, e.title, e.day, e.amountCents, e.paidBy, user.id, ctx.now().toISOString()),
      ...(e.items ? itemWrites(ctx, LAST_EXPENSE, e.items) : [splitsInsert(ctx, LAST_EXPENSE, e.splits)]),
      activity(ctx, id!, 'add', expenseData(a.visibility === 'public', { ...e, createdBy: user.id, byItems: e.items !== null }), LAST_EXPENSE),
    ]);
    const expenseId = (ins!.results[0] as { id: number }).id;
    return { status: 201, json: toExpense(a, (await loadExpense(ctx, a, expenseId, user.id)).row, user.id) };
  });

  router.add('PATCH', '/api/pots/:id/expenses/:expenseId', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const a = await access(ctx, id!, user.id);
    const { row, splits } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!canEdit(a, row, splits, user.id)) throw forbidden(msg('Só quen o creou, quen pagou ou un administrador pode editalo.'));
    if (row.kind !== 'expense' || row.charge_id !== null) throw new HttpError(409, 'not_editable', msg('Este movemento non se pode editar: bórrao.'));
    const before = parseItems(row) ?? [];
    const e = parseExpense(ctx, body, await memberIds(ctx, id!), before);
    const { db } = ctx;
    const after = expenseData(a.visibility === 'public', { ...e, createdBy: row.created_by, byItems: e.items !== null });
    const ids = (splits: Split[]) => splits.map((s) => s.userId);
    const same = (x: Split[], y: Split[]) => x.length === y.length && x.every((s) => y.some((o) => o.userId === s.userId && o.amountCents === s.amountCents));
    const edited = e.title !== row.title || e.day !== row.day || e.amountCents !== row.amount_cents || e.paidBy !== row.paid_by || !same(e.splits, splits)
      || JSON.stringify(e.items ?? []) !== JSON.stringify(before.map(({ id, name, amountCents }) => ({ id, name, amountCents })));
    const out = e.items ? [] : [row.paid_by, ...ids(splits)].filter((u) => !after.by.includes(u) && !ids(e.splits).includes(u));
    await db.batch(compact([
      stmt(db, 'UPDATE pot_expenses SET title = ?, day = ?, amount_cents = ?, paid_by = ? WHERE id = ?', e.title, e.day, e.amountCents, e.paidBy, expenseId!),
      ...(e.items ? itemWrites(ctx, String(expenseId!), e.items) : [
        stmt(db, 'DELETE FROM pot_items WHERE expense_id = ?', expenseId!),
        stmt(db, 'DELETE FROM pot_splits WHERE expense_id = ?', expenseId!),
        splitsInsert(ctx, String(expenseId!), e.splits),
      ]),
      edited && activity(ctx, id!, 'edit', { ...after, was: row.title, out }, expenseId!),
    ]));
    return { json: toExpense(a, (await loadExpense(ctx, a, expenseId!, user.id)).row, user.id) };
  });

  router.add('DELETE', '/api/pots/:id/expenses/:expenseId', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    const { row, splits } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!canEdit(a, row, splits, user.id)) throw forbidden(msg('Só quen o creou, quen pagou ou un administrador pode borralo.'));
    const { db } = ctx;
    const to = splits[0]?.userId;
    await db.batch(compact([
      ...releaseCharges(ctx, 'id = ?', expenseId!),
      row.kind === 'expense' ? activity(ctx, id!, 'delete', rowData(a, row, splits), expenseId!)
        : to !== undefined && activity(ctx, id!, 'unsettle', await paymentData(ctx, a, row.paid_by, to, row.amount_cents), expenseId!),
      stmt(db, 'DELETE FROM pot_expenses WHERE id = ?', expenseId!),
    ]));
    if (row.ticket_type) await removeFiles(ctx, [ticketKey(expenseId!)]);
    return { status: 204 };
  });

  // ---- Produtos dun ticket (regra 43) ----

  router.add('PUT', '/api/pots/:id/expenses/:expenseId/claims', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const { itemIds, payCents } = await readJson(ctx.req);
    if (!Array.isArray(itemIds) || itemIds.length > MAX_ITEMS || !itemIds.every(isId)) throw bad('invalid_items', msg('Escolle os produtos.'), 'itemIds');
    if (payCents !== undefined && !isCents(payCents)) throw bad('invalid_amount', msg('Importe non válido.'), 'payCents');
    const a = await access(ctx, id!, user.id);
    if (!a.member) throw forbidden(msg('Só os membros do bote poden escoller.'));
    const { row, splits } = await loadExpense(ctx, a, expenseId!, user.id);
    const items = parseItems(row);
    if (!items) throw new HttpError(409, 'not_by_items', msg('Este gasto xa non se reparte por produtos.'));
    const picked = new Set(itemIds as number[]);
    if ([...picked].some((i) => !items.some((x) => x.id === i))) throw itemsChanged();

    const claims = (list: { claimedBy: number[] }[]) => list.map((i) => i.claimedBy.includes(user.id));
    const after = items.map((i) => ({ ...i, claimedBy: [...i.claimedBy.filter((u) => u !== user.id), ...(picked.has(i.id) ? [user.id] : [])] }));
    const cents = claimedShare(after, user.id);
    if (payCents !== undefined && (user.id === row.paid_by || payCents !== cents - paidBefore(JSON.parse(row.payments), user.id))) {
      throw new HttpError(409, 'share_changed', msg('A túa parte cambiou mentres tanto. Revísaa e volve marcala.'), 'payCents');
    }
    const { db } = ctx;
    const changed = claims(items).some((c, i) => c !== claims(after)[i]);
    await db.batch(compact([
      stmt(db, 'DELETE FROM pot_item_claims WHERE user_id = ? AND item_id IN (SELECT id FROM pot_items WHERE expense_id = ?)', user.id, expenseId!),
      stmt(db, 'INSERT INTO pot_item_claims (item_id, user_id) SELECT id, ? FROM pot_items WHERE expense_id = ? AND id IN (SELECT value FROM json_each(?))',
        user.id, expenseId!, JSON.stringify([...picked])),
      ...resplit(ctx, String(expenseId!)),
      (changed || payCents !== undefined) && activity(ctx, id!, 'claim', {
        ...rowData(a, row, splits), mine: cents, was: claimedShare(items, user.id), paid: payCents ?? 0, payer: row.paid_by,
      } satisfies ClaimData, expenseId!),
      ...(payCents === undefined ? [] : [
        stmt(db, `INSERT INTO pot_expenses (pot_id, kind, title, day, amount_cents, paid_by, created_by, created_at, settles_id)
                  VALUES (?, 'transfer', ?, ?, ?, ?, ?, ?, ?)`, id!, msg('Pagamento')(ctx.lang), todayOf(ctx.now()), payCents, user.id, user.id, ctx.now().toISOString(), expenseId!),
        splitsInsert(ctx, LAST_EXPENSE, [{ userId: row.paid_by, amountCents: payCents as number }]),
      ]),
    ]));
    return { json: toExpense(a, (await loadExpense(ctx, a, expenseId!, user.id)).row, user.id) };
  });

  router.add('GET', '/api/pots/read-ticket', async (ctx) => ({ json: await aiQuota(ctx, requireUser(ctx).id) }));

  router.add('POST', '/api/pots/:id/read-ticket', async (ctx, { id }) => {
    const user = requireUser(ctx);
    // En base64 xa desde o navegador: convertelo aquí gastaría a CPU do plan gratuíto.
    const { image } = await readJson(ctx.req, MAX_READ_CHARS + 100);
    if (typeof image !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image)) throw bad('invalid_image', msg('A foto debe ser JPEG.'), 'image');
    await access(ctx, id!, user.id);
    return { json: await readTicketPhoto(ctx, user.id, image) };
  });

  // ---- Tickets (R2) ----

  router.add('PUT', '/api/pots/:id/expenses/:expenseId/ticket', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    const { row, splits } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!canEdit(a, row, splits, user.id) || row.kind !== 'expense') throw forbidden(msg('Non podes cambiar o ticket deste gasto.'));
    const files = requireFiles(ctx);
    const { data, type } = await readTicket(ctx.req);
    // Resérvase o espazo antes de subir e nunha soa sentenza: dúas subidas á vez non poden pasar do límite (regla 39).
    const { changes } = await run(ctx.db, `UPDATE pot_expenses SET ticket_type = ?2, ticket_bytes = ?3, ticket_by = ?4 WHERE id = ?1
      AND ${storageFits(ctx.modules, '?4', '?3', 'CASE WHEN ticket_by = ?4 THEN ticket_bytes ELSE 0 END', 'ticket_bytes')}`,
    expenseId!, type, data.length, user.id);
    if (changes === 0) throw await storageFull(ctx, user.id, data.length, row.ticket_by === user.id ? row.ticket_bytes : 0);
    try {
      await files.put(ticketKey(expenseId!), data, { httpMetadata: { contentType: type } });
    } catch (err) {
      await run(ctx.db, 'UPDATE pot_expenses SET ticket_type = ?, ticket_bytes = ?, ticket_by = ? WHERE id = ?',
        row.ticket_type, row.ticket_bytes, row.ticket_by, expenseId!);
      throw err;
    }
    await activity(ctx, id!, 'ticket', rowData(a, row, splits), expenseId!).run();
    return { json: toExpense(a, { ...row, ticket_type: type }, user.id) };
  }, { accept: TICKET_TYPES });

  router.add('GET', '/api/pots/:id/expenses/:expenseId/ticket', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    const { row } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!row.ticket_type) throw notFound(msg('Sen ticket.'));
    const files = requireFiles(ctx);
    // Os PDF descárganse: a CSP da API (default-src 'none') non deixa abrilos no visor do navegador.
    const ext = row.ticket_type.split('/')[1]!.replace('jpeg', 'jpg');
    const disposition = `${row.ticket_type === 'application/pdf' ? 'attachment' : 'inline'}; filename="ticket-${expenseId}.${ext}"`;
    return versionedReply(ctx.req, `${expenseId}-${row.ticket_type}`, () => readFile(files, ticketKey(expenseId!), row.ticket_type!),
      { 'content-disposition': disposition });
  });

  router.add('DELETE', '/api/pots/:id/expenses/:expenseId/ticket', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    const { row, splits } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!canEdit(a, row, splits, user.id)) throw forbidden(msg('Non podes cambiar o ticket deste gasto.'));
    await ctx.db.batch(compact([
      stmt(ctx.db, `UPDATE pot_expenses SET ${NO_TICKET} WHERE id = ?`, expenseId!),
      row.ticket_type !== null && activity(ctx, id!, 'unticket', rowData(a, row, splits), expenseId!),
    ]));
    await removeFiles(ctx, [ticketKey(expenseId!)]);
    return { status: 204 };
  });

  // ---- Liquidar ----

  router.add('POST', '/api/pots/:id/settle', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const a = await access(ctx, id!, user.id);
    const { from, to, amountCents } = body;
    const members = await memberIds(ctx, id!);
    if (!isId(from) || !isId(to) || from === to || !members.has(from) || !members.has(to)) throw bad('invalid_transfer', msg('Transferencia non válida.'), 'from');
    if (!isCents(amountCents)) throw bad('invalid_amount', msg('Importe non válido.'), 'amountCents');
    // Márcao quen paga ou quen cobra (ou un admin); avísase sempre ao outro.
    if (user.id !== from && user.id !== to && !a.isAdmin) throw forbidden(msg('Só quen paga ou quen cobra pode marcalo.'));
    const { db } = ctx;
    const payment = await paymentData(ctx, a, from, to, amountCents);
    const [ins] = await db.batch([
      stmt(db, `INSERT INTO pot_expenses (pot_id, kind, title, day, amount_cents, paid_by, created_by, created_at)
                VALUES (?, 'transfer', ?, ?, ?, ?, ?, ?) RETURNING id`, id!, msg('Pagamento')(ctx.lang), todayOf(ctx.now()), amountCents, from, user.id, ctx.now().toISOString()),
      splitsInsert(ctx, LAST_EXPENSE, [{ userId: to, amountCents }]),
      activity(ctx, id!, 'settle', payment, LAST_EXPENSE),
    ]);
    const expenseId = (ins!.results[0] as { id: number }).id;
    return { status: 201, json: toExpense(a, (await loadExpense(ctx, a, expenseId, user.id)).row, user.id) };
  });

  // ---- Débedas de subscricións ----

  /** Cargos vencidos sen pagar de produtos meus cuxo debedor é membro do bote (ningún se non hai subscricións). */
  async function importable(ctx: Ctx, potId: number, ownerId: number): Promise<ImportableCharge[]> {
    const { charges } = ctx.modules.ports;
    if (!charges) return [];
    return (await charges.pending(ctx, ownerId, [...await memberIds(ctx, potId)]))
      .map((c) => ({ chargeId: c.id, product: c.product, period: c.period, debtor: c.debtorId, amountCents: c.amountCents }));
  }

  router.add('GET', '/api/pots/:id/importable', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    if (!a.member) return { json: { charges: [] } };
    return { json: { charges: await importable(ctx, id!, user.id) } };
  });

  const unavailable = () => new HttpError(409, 'charge_unavailable', msg('Algún cargo xa non está pendente ou non é teu.'), 'chargeIds');

  router.add('POST', '/api/pots/:id/import', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const raw = (await readJson(ctx.req)).chargeIds;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100 || !raw.every(isId)) throw bad('invalid_charges', msg('Escolle de 1 a 100 cargos.'), 'chargeIds');
    const a = await access(ctx, id!, user.id);
    if (!a.member) throw forbidden(msg('Só os membros do bote poden traer débedas.'));
    const available = new Map((await importable(ctx, id!, user.id)).map((c) => [c.chargeId, c]));
    const picked = [...new Set(raw as number[])].map((cid) => {
      const c = available.get(cid);
      if (!c) throw unavailable();
      return c;
    });
    const { db } = ctx;
    const now = ctx.now();
    const today = todayOf(now);
    const writes: Stmt[] = [];
    for (const c of picked) {
      const title = `${c.product} · ${monthLabel(c.period, ctx.lang)}`;
      writes.push(
        stmt(db, `INSERT INTO pot_expenses (pot_id, kind, title, day, amount_cents, paid_by, created_by, created_at, charge_id)
                  VALUES (?, 'expense', ?, ?, ?, ?, ?, ?, ?)`, id!, title, today, c.amountCents, user.id, user.id, now.toISOString(), c.chargeId),
        splitsInsert(ctx, LAST_EXPENSE, [{ userId: c.debtor, amountCents: c.amountCents }]),
        activity(ctx, id!, 'add', { ...expenseData(a.visibility === 'public', { title, amountCents: c.amountCents, paidBy: user.id, createdBy: user.id,
          splits: [{ userId: c.debtor, amountCents: c.amountCents }] }), charge: true } satisfies ExpenseData, LAST_EXPENSE),
      );
    }
    writes.push(...ctx.modules.ports.charges!.settle(ctx, HOLDER, user.id, picked.map((c) => ({ id: c.chargeId, amountCents: c.amountCents }))));
    try {
      await db.batch(writes);
    } catch (err) {
      // Alguén pagou ou cambiou un cargo entre medias: non se trae ningún.
      if (isConstraintViolation(err)) throw unavailable();
      throw err;
    }
    return { status: 201, json: { imported: picked.length } };
  });
}
