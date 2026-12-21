// Regla 33: botes. Só os membros (e o admin da app, que pode todo) ven un bote; 404 para o resto. Nun bote privado cada
// un só ve os gastos nos que paga ou participa, o seu saldo e as súas transferencias. Os saldos calcúlanse ao ler.
import {
  addDays,
  formatCents,
  isDay,
  lastDuePeriod,
  MAX_EXPENSE_CENTS,
  MAX_EXPENSE_TITLE,
  MAX_POT_MEMBERS,
  monthLabel,
  netBalances,
  settle,
  splitEqual,
  todayOf,
  type Expense,
  type ExpenseKind,
  type ImportableCharge,
  type PotDetail,
  type PotListResponse,
  type PotVisibility,
  type Split,
  type TicketType,
} from '@colegas/shared';
import { requireUser, type Ctx } from '../context.ts';
import { all, first, stmt, type Db, type Stmt } from '../d1.ts';
import { readFile, readTicket, removeFiles, requireFiles, ticketKey, versionedReply } from '../files.ts';
import { forbidden, HttpError, notFound, readJson, type Router } from '../http.ts';
import { readSync, syncWrites } from '../ledger.ts';
import { toUserPublic, type UserRow } from '../model.ts';
import { compact, notificationsInsert, type NotificationItem } from '../notify.ts';
import { checkUsers, parseName } from './calendars.ts';

export const potUrl = (id: number) => `/botes?id=${id}`;

const potNotFound = () => notFound('Bote non atopado.');
const bad = (code: string, message: string, field: string) => new HttpError(400, code, message, field);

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
  if (!a.isAdmin) throw forbidden('Só os administradores do bote poden facelo.');
  return a;
}

type ExpenseRow = {
  id: number; kind: ExpenseKind; title: string; day: string; amount_cents: number; paid_by: number; created_by: number;
  charge_id: number | null; ticket_type: TicketType | null; splits: string;
};
const EXPENSE_SQL = `SELECT e.id, e.kind, e.title, e.day, e.amount_cents, e.paid_by, e.created_by, e.charge_id, e.ticket_type,
  (SELECT json_group_array(json_object('userId', user_id, 'amountCents', amount_cents)) FROM pot_splits s WHERE s.expense_id = e.id) AS splits
  FROM pot_expenses e`;

const parseSplits = (r: ExpenseRow): Split[] => JSON.parse(r.splits);
const involves = (r: ExpenseRow, splits: Split[], userId: number) =>
  r.paid_by === userId || r.created_by === userId || splits.some((s) => s.userId === userId);
/** Gasto: quen o creou, quen pagou ou un admin. Transferencia: as dúas partes ou un admin. */
const canEdit = (a: Access, r: ExpenseRow, splits: Split[], userId: number) =>
  a.isAdmin || r.paid_by === userId || (r.kind === 'expense' ? r.created_by === userId : splits.some((s) => s.userId === userId));

function toExpense(a: Access, r: ExpenseRow, userId: number): Expense {
  const splits = parseSplits(r);
  // Nun privado, quen só participa ve a súa parte (o que paga e quen o creou ven todo o reparto).
  const full = a.seesAll || r.paid_by === userId || r.created_by === userId;
  return {
    id: r.id, kind: r.kind, title: r.title, day: r.day, amountCents: r.amount_cents, paidBy: r.paid_by, createdBy: r.created_by,
    splits: full ? splits : splits.filter((s) => s.userId === userId), ticket: r.ticket_type, chargeId: r.charge_id,
    canEdit: canEdit(a, r, splits, userId),
  };
}

async function detail(ctx: Ctx, id: number, userId: number): Promise<PotDetail> {
  const a = await access(ctx, id, userId);
  const { db } = ctx;
  const [members, expenses, others] = await db.batch([
    stmt(db, `SELECT u.id, u.username, u.avatar_updated_at, m.is_admin FROM pot_members m JOIN users u ON u.id = m.user_id
              WHERE m.pot_id = ? ORDER BY m.is_admin DESC, u.username`, id),
    stmt(db, `${EXPENSE_SQL} WHERE e.pot_id = ? ORDER BY e.day DESC, e.id DESC`, id),
    // Antigos membros que aparecen en gastos (para o nome).
    stmt(db, `SELECT DISTINCT u.id, u.username, u.avatar_updated_at FROM users u WHERE u.id IN (
                SELECT paid_by FROM pot_expenses WHERE pot_id = ?1 UNION SELECT s.user_id FROM pot_splits s JOIN pot_expenses e ON e.id = s.expense_id WHERE e.pot_id = ?1)
              AND u.id NOT IN (SELECT user_id FROM pot_members WHERE pot_id = ?1)`, id),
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
    others: (others!.results as UserRow[]).map(toUserPublic),
    expenses: rows.filter((r, i) => a.seesAll || involves(r, entries[i]!.splits, userId)).map((r) => toExpense(a, r, userId)),
    balances: [...totals].filter(([u]) => visible(u)).map(([u, t]) => ({ userId: u, paidCents: t.paid, owedCents: t.owed, netCents: nets.get(u)! })),
    transfers: settle(nets).filter((t) => a.seesAll || t.from === userId || t.to === userId),
  };
}

async function loadExpense(ctx: Ctx, a: Access, expenseId: number, userId: number): Promise<{ row: ExpenseRow; splits: Split[] }> {
  const row = await first<ExpenseRow>(ctx.db, `${EXPENSE_SQL} WHERE e.id = ? AND e.pot_id = ?`, expenseId, a.id);
  const splits = row ? parseSplits(row) : [];
  if (!row || !(a.seesAll || involves(row, splits, userId))) throw notFound('Gasto non atopado.');
  return { row, splits };
}

async function memberIds(ctx: Ctx, potId: number): Promise<Set<number>> {
  return new Set((await all<{ user_id: number }>(ctx.db, 'SELECT user_id FROM pot_members WHERE pot_id = ?', potId)).map((r) => r.user_id));
}

const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const isCents = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= MAX_EXPENSE_CENTS;

type ParsedExpense = { title: string; day: string; amountCents: number; paidBy: number; splits: Split[] };

/** Valida o corpo dun gasto contra os membros actuais. */
function parseExpense(ctx: Ctx, body: Record<string, unknown>, members: Set<number>): ParsedExpense {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (title.length < 1 || title.length > MAX_EXPENSE_TITLE) throw bad('invalid_title', `Concepto de 1 a ${MAX_EXPENSE_TITLE} caracteres.`, 'title');
  const today = todayOf(ctx.now());
  if (!isDay(body.day) || body.day < addDays(today, -3650) || body.day > addDays(today, 365)) throw bad('invalid_day', 'Data non válida.', 'day');
  if (!isCents(body.amountCents)) throw bad('invalid_amount', 'Importe non válido.', 'amountCents');
  const amountCents = body.amountCents;
  if (!isId(body.paidBy) || !members.has(body.paidBy)) throw bad('invalid_payer', 'Quen paga ten que ser do bote.', 'paidBy');
  const split = body.split as Record<string, unknown> | undefined;
  let splits: Split[];
  if (split?.mode === 'equal') {
    const ids = split.userIds;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((u) => isId(u) && members.has(u))) {
      throw bad('invalid_split', 'Escolle quen participa (membros do bote).', 'split');
    }
    splits = splitEqual(amountCents, ids as number[]);
  } else if (split?.mode === 'amounts') {
    const raw = split.splits;
    if (!Array.isArray(raw) || raw.length === 0) throw bad('invalid_split', 'Indica o importe de cada un.', 'split');
    const seen = new Set<number>();
    splits = raw.map((s: { userId?: unknown; amountCents?: unknown }) => {
      if (!isId(s?.userId) || !members.has(s.userId) || seen.has(s.userId)) throw bad('invalid_split', 'Cada parte ten que ser dun membro distinto.', 'split');
      if (!Number.isSafeInteger(s.amountCents) || (s.amountCents as number) < 0) throw bad('invalid_split', 'Importe non válido.', 'split');
      seen.add(s.userId);
      return { userId: s.userId, amountCents: s.amountCents as number };
    }).filter((s) => s.amountCents > 0);
    if (splits.reduce((t, s) => t + s.amountCents, 0) !== amountCents) {
      throw bad('split_mismatch', `As partes teñen que sumar ${formatCents(amountCents)}.`, 'split');
    }
  } else {
    throw bad('invalid_split', 'Reparto non válido.', 'split');
  }
  return { title, day: body.day, amountCents, paidBy: body.paidBy, splits };
}

const splitsInsert = (ctx: Ctx, expenseSql: string, splits: Split[]) =>
  stmt(ctx.db, `INSERT INTO pot_splits (expense_id, user_id, amount_cents)
    SELECT ${expenseSql}, j.value ->> '$.userId', j.value ->> '$.amountCents' FROM json_each(?) j`, JSON.stringify(splits));

/** Volve a pendente o cargo de subscrición dun gasto traído (como desmarcalo en Subscricións). */
export const revertCharges = (db: Db, where: string, ...params: unknown[]) =>
  stmt(db, `UPDATE charges SET paid_at = NULL, paid_marked_by = NULL, paid_cents = from_credit_cents
    WHERE paid_at IS NOT NULL AND id IN (SELECT charge_id FROM pot_expenses WHERE charge_id IS NOT NULL AND ${where})`, ...params);

export const ticketKeys = async (ctx: Ctx, where: string, ...params: unknown[]) =>
  (await all<{ id: number }>(ctx.db, `SELECT id FROM pot_expenses WHERE ticket_type IS NOT NULL AND ${where}`, ...params)).map((r) => ticketKey(r.id));

export function potRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/pots', async (ctx) => {
    const user = requireUser(ctx);
    // O admin da app ve todos os botes.
    const rows = await all<{ id: number; name: string; visibility: PotVisibility; is_admin: number | null; members: number; balance: number }>(ctx.db,
      `SELECT p.id, p.name, p.visibility, m.is_admin,
              (SELECT count(*) FROM pot_members x WHERE x.pot_id = p.id) AS members,
              coalesce((SELECT sum(amount_cents) FROM pot_expenses e WHERE e.pot_id = p.id AND e.paid_by = ?1), 0)
                - coalesce((SELECT sum(s.amount_cents) FROM pot_splits s JOIN pot_expenses e ON e.id = s.expense_id WHERE e.pot_id = p.id AND s.user_id = ?1), 0) AS balance
       FROM pots p LEFT JOIN pot_members m ON m.pot_id = p.id AND m.user_id = ?1
       WHERE m.user_id IS NOT NULL OR ?2 ORDER BY m.user_id IS NULL, p.name COLLATE NOCASE, p.id`,
      user.id, ctx.isAdmin ? 1 : 0);
    const json: PotListResponse = {
      pots: rows.map((r) => ({
        id: r.id, name: r.name, visibility: r.visibility, isAdmin: r.is_admin === 1 || ctx.isAdmin, members: r.members, balanceCents: r.balance,
      })),
    };
    return { json };
  });

  router.add('POST', '/api/pots', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = parseName(body.name);
    const visibility = body.visibility;
    if (visibility !== 'private' && visibility !== 'public') throw bad('invalid_visibility', 'Escolle privado ou público.', 'visibility');
    const raw = body.memberIds ?? [];
    if (!Array.isArray(raw) || !raw.every(isId)) throw bad('invalid_members', 'Membros non válidos.', 'memberIds');
    const ids = [...new Set(raw as number[])].filter((id) => id !== user.id);
    if (ids.length + 1 > MAX_POT_MEMBERS) throw bad('too_many_members', `Como moito ${MAX_POT_MEMBERS} membros.`, 'memberIds');
    await checkUsers(ctx, ids, 'memberIds');
    const { db } = ctx;
    const now = ctx.now().toISOString();
    const results = await db.batch([
      stmt(db, 'INSERT INTO pots (name, visibility, created_by, created_at) VALUES (?, ?, ?, ?) RETURNING id', name, visibility, user.id, now),
      stmt(db, `INSERT INTO pot_members (pot_id, user_id, is_admin, added_at)
                SELECT (SELECT max(id) FROM pots), value, value = ?1, ?2 FROM json_each(?3)`, user.id, now, JSON.stringify([user.id, ...ids])),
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
    if (visibility !== undefined && visibility !== 'private' && visibility !== 'public') throw bad('invalid_visibility', 'Escolle privado ou público.', 'visibility');
    const a = await requirePotAdmin(ctx, id!, user.id);
    const { db } = ctx;
    const changed = visibility !== undefined && visibility !== a.visibility;
    const members = changed ? [...await memberIds(ctx, id!)] : [];
    await db.batch(compact([
      stmt(db, 'UPDATE pots SET name = coalesce(?, name), visibility = coalesce(?, visibility) WHERE id = ?', name ?? null, visibility ?? null, id!),
      changed && notificationsInsert(ctx, user.id, members.map((u) => ({
        userId: u, kind: 'pot_visibility', title: `O bote «${name ?? a.name}» agora é ${visibility === 'public' ? 'público' : 'privado'}`,
        body: visibility === 'public' ? 'Todos os do bote ven todos os gastos e saldos.' : 'Cada un só ve os seus gastos e saldos.', url: potUrl(id!),
      }))),
    ]));
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('DELETE', '/api/pots/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    await requirePotAdmin(ctx, id!, user.id);
    const keys = await ticketKeys(ctx, 'pot_id = ?', id!);
    await ctx.db.batch([
      revertCharges(ctx.db, 'pot_id = ?', id!),
      stmt(ctx.db, 'DELETE FROM notifications WHERE url = ?', potUrl(id!)),
      stmt(ctx.db, 'DELETE FROM pots WHERE id = ?', id!),
    ]);
    await removeFiles(ctx, keys);
    return { status: 204 };
  });

  // ---- Membros ----

  router.add('POST', '/api/pots/:id/members', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const userId = (await readJson(ctx.req)).userId;
    if (!isId(userId)) throw bad('invalid_user', 'Usuario non válido.', 'userId');
    await requirePotAdmin(ctx, id!, user.id);
    await checkUsers(ctx, [userId], 'userId');
    const members = await memberIds(ctx, id!);
    if (members.has(userId)) throw new HttpError(409, 'already_member', 'Xa está no bote.', 'userId');
    if (members.size >= MAX_POT_MEMBERS) throw new HttpError(409, 'too_many_members', `Como moito ${MAX_POT_MEMBERS} membros.`);
    await stmt(ctx.db, 'INSERT INTO pot_members (pot_id, user_id, added_at) VALUES (?, ?, ?)', id!, userId, ctx.now().toISOString()).run();
    return { status: 201, json: await detail(ctx, id!, user.id) };
  });

  router.add('PATCH', '/api/pots/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (typeof body.isAdmin !== 'boolean') throw bad('invalid_admin', 'isAdmin debe ser true ou false.', 'isAdmin');
    await requirePotAdmin(ctx, id!, user.id);
    const r = await stmt(ctx.db,
      `UPDATE pot_members SET is_admin = ?3 WHERE pot_id = ?1 AND user_id = ?2
         AND (?3 = 1 OR EXISTS (SELECT 1 FROM pot_members o WHERE o.pot_id = ?1 AND o.user_id != ?2 AND o.is_admin = 1))`,
      id!, userId!, Number(body.isAdmin)).run();
    if (r.meta.changes === 0) {
      if (!(await memberIds(ctx, id!)).has(userId!)) throw notFound('Non é membro do bote.');
      throw new HttpError(409, 'last_admin', 'Ten que quedar polo menos un administrador.');
    }
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('DELETE', '/api/pots/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    if (userId === user.id) await access(ctx, id!, user.id);
    else await requirePotAdmin(ctx, id!, user.id);
    const { db } = ctx;
    const [target, counts, balance] = await db.batch([
      stmt(db, 'SELECT is_admin FROM pot_members WHERE pot_id = ? AND user_id = ?', id!, userId!),
      stmt(db, 'SELECT sum(is_admin) AS n, count(*) AS total FROM pot_members WHERE pot_id = ?', id!),
      stmt(db, `SELECT coalesce((SELECT sum(amount_cents) FROM pot_expenses WHERE pot_id = ?1 AND paid_by = ?2), 0)
        - coalesce((SELECT sum(s.amount_cents) FROM pot_splits s JOIN pot_expenses e ON e.id = s.expense_id WHERE e.pot_id = ?1 AND s.user_id = ?2), 0) AS net`,
        id!, userId!),
    ]);
    const t = target!.results[0] as { is_admin: number } | undefined;
    if (!t) throw notFound('Non é membro do bote.');
    const c = counts!.results[0] as { n: number; total: number };
    if ((balance!.results[0] as { net: number }).net !== 0) {
      throw new HttpError(409, 'has_balance', 'Ten saldo pendente no bote: hai que liquidalo antes de saír.');
    }
    if (c.total === 1) {
      const keys = await ticketKeys(ctx, 'pot_id = ?', id!);
      await db.batch([
        revertCharges(ctx.db, 'pot_id = ?', id!),
        stmt(db, 'DELETE FROM notifications WHERE url = ?', potUrl(id!)),
        stmt(db, 'DELETE FROM pots WHERE id = ?', id!),
      ]);
      await removeFiles(ctx, keys);
      return { status: 204 };
    }
    if (t.is_admin && c.n === 1) throw new HttpError(409, 'last_admin', 'Ten que quedar polo menos un administrador: nomea outro antes.');
    await stmt(db, 'DELETE FROM pot_members WHERE pot_id = ? AND user_id = ?', id!, userId!).run();
    return { status: 204 };
  });

  // ---- Gastos ----

  router.add('POST', '/api/pots/:id/expenses', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const a = await access(ctx, id!, user.id);
    const e = parseExpense(ctx, body, await memberIds(ctx, id!));
    const { db } = ctx;
    const notices: NotificationItem[] = [...new Set([e.paidBy, ...e.splits.map((s) => s.userId)])].map((u) => {
      const mine = e.splits.find((s) => s.userId === u)?.amountCents ?? 0;
      return {
        userId: u, kind: 'pot_expense', title: `Novo gasto en «${a.name}»`,
        body: `${user.username} apuntou «${e.title}» (${formatCents(e.amountCents)}).${mine > 0 ? ` A túa parte: ${formatCents(mine)}.` : ''}`,
        url: potUrl(id!),
      };
    });
    const [ins] = await db.batch(compact([
      stmt(db, `INSERT INTO pot_expenses (pot_id, kind, title, day, amount_cents, paid_by, created_by, created_at)
                VALUES (?, 'expense', ?, ?, ?, ?, ?, ?) RETURNING id`, id!, e.title, e.day, e.amountCents, e.paidBy, user.id, ctx.now().toISOString()),
      splitsInsert(ctx, '(SELECT max(id) FROM pot_expenses)', e.splits),
      notificationsInsert(ctx, user.id, notices),
    ]));
    const expenseId = (ins!.results[0] as { id: number }).id;
    return { status: 201, json: toExpense(a, (await loadExpense(ctx, a, expenseId, user.id)).row, user.id) };
  });

  router.add('PATCH', '/api/pots/:id/expenses/:expenseId', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const a = await access(ctx, id!, user.id);
    const { row, splits } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!canEdit(a, row, splits, user.id)) throw forbidden('Só quen o creou, quen pagou ou un administrador pode editalo.');
    if (row.kind !== 'expense' || row.charge_id !== null) throw new HttpError(409, 'not_editable', 'Este movemento non se pode editar: bórrao.');
    const e = parseExpense(ctx, body, await memberIds(ctx, id!));
    const { db } = ctx;
    await db.batch([
      stmt(db, 'UPDATE pot_expenses SET title = ?, day = ?, amount_cents = ?, paid_by = ? WHERE id = ?', e.title, e.day, e.amountCents, e.paidBy, expenseId!),
      stmt(db, 'DELETE FROM pot_splits WHERE expense_id = ?', expenseId!),
      splitsInsert(ctx, String(expenseId!), e.splits),
    ]);
    return { json: toExpense(a, (await loadExpense(ctx, a, expenseId!, user.id)).row, user.id) };
  });

  router.add('DELETE', '/api/pots/:id/expenses/:expenseId', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    const { row, splits } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!canEdit(a, row, splits, user.id)) throw forbidden('Só quen o creou, quen pagou ou un administrador pode borralo.');
    const { db } = ctx;
    const to = splits[0]?.userId;
    await db.batch(compact([
      revertCharges(ctx.db, 'id = ?', expenseId!),
      row.kind === 'transfer' && to !== undefined && notificationsInsert(ctx, user.id, [row.paid_by, to].map((u) => ({
        userId: u, kind: 'pot_unsettled', title: `Pagamento desmarcado en «${a.name}»`,
        body: `${user.username} desmarcou o pagamento de ${formatCents(row.amount_cents)}.`, url: potUrl(id!),
      }))),
      stmt(db, 'DELETE FROM pot_expenses WHERE id = ?', expenseId!),
    ]));
    if (row.ticket_type) await removeFiles(ctx, [ticketKey(expenseId!)]);
    return { status: 204 };
  });

  // ---- Tickets (R2) ----

  router.add('PUT', '/api/pots/:id/expenses/:expenseId/ticket', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    const { row, splits } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!canEdit(a, row, splits, user.id) || row.kind !== 'expense') throw forbidden('Non podes cambiar o ticket deste gasto.');
    const files = requireFiles(ctx);
    const { data, type } = await readTicket(ctx.req);
    await files.put(ticketKey(expenseId!), data, { httpMetadata: { contentType: type } });
    await stmt(ctx.db, 'UPDATE pot_expenses SET ticket_type = ? WHERE id = ?', type, expenseId!).run();
    return { json: toExpense(a, { ...row, ticket_type: type }, user.id) };
  });

  router.add('GET', '/api/pots/:id/expenses/:expenseId/ticket', async (ctx, { id, expenseId }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    const { row } = await loadExpense(ctx, a, expenseId!, user.id);
    if (!row.ticket_type) throw notFound('Sen ticket.');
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
    if (!canEdit(a, row, splits, user.id)) throw forbidden('Non podes cambiar o ticket deste gasto.');
    await stmt(ctx.db, 'UPDATE pot_expenses SET ticket_type = NULL WHERE id = ?', expenseId!).run();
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
    if (!isId(from) || !isId(to) || from === to || !members.has(from) || !members.has(to)) throw bad('invalid_transfer', 'Transferencia non válida.', 'from');
    if (!isCents(amountCents)) throw bad('invalid_amount', 'Importe non válido.', 'amountCents');
    // Márcao quen paga ou quen cobra (ou un admin); avísase sempre ao outro.
    if (user.id !== from && user.id !== to && !a.isAdmin) throw forbidden('Só quen paga ou quen cobra pode marcalo.');
    const { db } = ctx;
    const names = await all<{ id: number; username: string }>(db, 'SELECT id, username FROM users WHERE id IN (?, ?)', from, to);
    const nameOf = (u: number) => names.find((n) => n.id === u)?.username ?? '?';
    const [ins] = await db.batch(compact([
      stmt(db, `INSERT INTO pot_expenses (pot_id, kind, title, day, amount_cents, paid_by, created_by, created_at)
                VALUES (?, 'transfer', 'Pagamento', ?, ?, ?, ?, ?) RETURNING id`, id!, todayOf(ctx.now()), amountCents, from, user.id, ctx.now().toISOString()),
      splitsInsert(ctx, '(SELECT max(id) FROM pot_expenses)', [{ userId: to, amountCents }]),
      notificationsInsert(ctx, user.id, [from, to].map((u) => ({
        userId: u, kind: 'pot_settled', title: `Pagamento en «${a.name}»`,
        body: `${user.username} marcou que ${nameOf(from)} lle pagou ${formatCents(amountCents)} a ${nameOf(to)}.`, url: potUrl(id!),
      }))),
    ]));
    const expenseId = (ins!.results[0] as { id: number }).id;
    return { status: 201, json: toExpense(a, (await loadExpense(ctx, a, expenseId, user.id)).row, user.id) };
  });

  // ---- Débedas de subscricións ----

  /** Cargos vencidos sen pagar de produtos meus cuxo debedor é membro do bote e que aínda non están nun bote. */
  async function importable(ctx: Ctx, potId: number, ownerId: number): Promise<ImportableCharge[]> {
    const { db } = ctx;
    const now = ctx.now();
    const pre = syncWrites(db, await readSync(db, ownerId, now), now);
    if (pre.length > 0) await db.batch(pre);
    const rows = await all<{ id: number; product: string; period: string; debtor: number; owed: number; billing_day: number }>(db,
      `SELECT c.id, p.name AS product, c.period, s.user_id AS debtor, c.amount_cents - c.paid_cents AS owed, p.billing_day
       FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
       WHERE p.owner_id = ?1 AND c.paid_at IS NULL AND c.amount_cents > c.paid_cents
         AND s.user_id IN (SELECT user_id FROM pot_members WHERE pot_id = ?2)
         AND NOT EXISTS (SELECT 1 FROM pot_expenses e WHERE e.charge_id = c.id)
       ORDER BY p.name COLLATE NOCASE, c.period, s.user_id`, ownerId, potId);
    return rows.filter((r) => r.period <= lastDuePeriod(now, r.billing_day))
      .map((r) => ({ chargeId: r.id, product: r.product, period: r.period, debtor: r.debtor, amountCents: r.owed }));
  }

  router.add('GET', '/api/pots/:id/importable', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const a = await access(ctx, id!, user.id);
    if (!a.member) return { json: { charges: [] } };
    return { json: { charges: await importable(ctx, id!, user.id) } };
  });

  router.add('POST', '/api/pots/:id/import', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const raw = (await readJson(ctx.req)).chargeIds;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100 || !raw.every(isId)) throw bad('invalid_charges', 'Escolle de 1 a 100 cargos.', 'chargeIds');
    const a = await access(ctx, id!, user.id);
    if (!a.member) throw forbidden('Só os membros do bote poden traer débedas.');
    const available = new Map((await importable(ctx, id!, user.id)).map((c) => [c.chargeId, c]));
    const picked = [...new Set(raw as number[])].map((cid) => {
      const c = available.get(cid);
      if (!c) throw new HttpError(409, 'charge_unavailable', 'Algún cargo xa non está pendente ou non é teu.', 'chargeIds');
      return c;
    });
    const { db } = ctx;
    const now = ctx.now();
    const today = todayOf(now);
    const writes: Stmt[] = [];
    for (const c of picked) {
      writes.push(
        stmt(db, `INSERT INTO pot_expenses (pot_id, kind, title, day, amount_cents, paid_by, created_by, created_at, charge_id)
                  VALUES (?, 'expense', ?, ?, ?, ?, ?, ?, ?)`, id!, `${c.product} · ${monthLabel(c.period)}`, today, c.amountCents, user.id, user.id, now.toISOString(), c.chargeId),
        splitsInsert(ctx, '(SELECT max(id) FROM pot_expenses)', [{ userId: c.debtor, amountCents: c.amountCents }]),
        stmt(db, 'UPDATE charges SET paid_at = ?, paid_marked_by = ?, paid_cents = amount_cents WHERE id = ? AND paid_at IS NULL', now.toISOString(), user.id, c.chargeId),
      );
    }
    const byDebtor = new Map<number, { n: number; total: number }>();
    for (const c of picked) {
      const d = byDebtor.get(c.debtor) ?? { n: 0, total: 0 };
      byDebtor.set(c.debtor, { n: d.n + 1, total: d.total + c.amountCents });
    }
    const notices = notificationsInsert(ctx, user.id, [...byDebtor].map(([u, d]) => ({
      userId: u, kind: 'pot_expense', title: `Débedas de subscrición en «${a.name}»`,
      body: `${user.username} pasou ${d.n === 1 ? '1 cargo' : `${d.n} cargos`} (${formatCents(d.total)}) ao bote. En Subscricións quedan pagados.`, url: potUrl(id!),
    })));
    if (notices) writes.push(notices);
    await db.batch(writes);
    return { status: 201, json: { imported: picked.length } };
  });
}
