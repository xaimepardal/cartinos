// Regla 32: quedadas. Só os membros (e o admin da app, que pode todo) ven un calendario; 404 para o resto. Os admins do
// calendario xestionan membros, nome e propostas alleas. As marcas e os votos son do propio usuario; só o admin da app
// corrixe os doutro. Só se avisa ao propoñer unha quedada.
import {
  addDays,
  isDay,
  isPeriod,
  MAX_CALENDAR_MEMBERS,
  MAX_DAYS_AHEAD,
  MAX_MARK_DAYS,
  MAX_MEETUP_TITLE,
  MAX_NAME_LENGTH,
  monthGrid,
  periodOf,
  todayOf,
  type CalendarDetail,
  type CalendarListResponse,
  type CalendarSummary,
  type DayStatus,
  type Meetup,
} from '@colegas/shared';
import { requireUser, type Ctx } from '../context.ts';
import { all, first, stmt } from '../d1.ts';
import { forbidden, HttpError, notFound, readJson, type Router } from '../http.ts';
import { toUserPublic, type UserRow } from '../model.ts';
import { compact, notificationsInsert } from '../notify.ts';
import { inviteToGroup, pendingStatement, toPending } from './invitations.ts';

export const calendarUrl = (id: number) => `/quedada?id=${id}`;

const calendarNotFound = () => notFound('Calendario non atopado.');
const bad = (code: string, message: string, field: string) => new HttpError(400, code, message, field);

type Membership = { name: string; is_admin: number };
type MeetupRow = { id: number; day: string; title: string; proposed_by: number; yes: string; no: string };

const MEETUP_SQL = `SELECT m.id, m.day, m.title, m.proposed_by,
  (SELECT json_group_array(user_id) FROM meetup_votes v WHERE v.meetup_id = m.id AND v.answer = 'yes') AS yes,
  (SELECT json_group_array(user_id) FROM meetup_votes v WHERE v.meetup_id = m.id AND v.answer = 'no') AS no
  FROM meetups m`;

const toMeetup = (r: MeetupRow): Meetup => ({
  id: r.id, day: r.day, title: r.title, proposedBy: r.proposed_by, yes: JSON.parse(r.yes), no: JSON.parse(r.no),
});

async function membership(ctx: Ctx, calendarId: number, userId: number): Promise<Membership> {
  const m = await first<Membership>(ctx.db,
    `SELECT c.name, m.is_admin FROM calendars c JOIN calendar_members m ON m.calendar_id = c.id WHERE c.id = ? AND m.user_id = ?`,
    calendarId, userId);
  if (!m) throw calendarNotFound();
  return m;
}

/** Membro ou admin da app, que é admin de calquera calendario. */
async function access(ctx: Ctx, calendarId: number, userId: number): Promise<Membership> {
  if (!ctx.isAdmin) return membership(ctx, calendarId, userId);
  const c = await first<{ name: string }>(ctx.db, 'SELECT name FROM calendars WHERE id = ?', calendarId);
  if (!c) throw calendarNotFound();
  return { name: c.name, is_admin: 1 };
}

/** De quen son as marcas ou o voto: propios ou, só para o admin da app, os do membro `userId`. */
async function subject(ctx: Ctx, calendarId: number, userId: unknown): Promise<number> {
  const me = ctx.user!.id;
  const id = userId === undefined ? me : userId;
  if (!Number.isSafeInteger(id)) throw bad('invalid_user', 'Usuario non válido.', 'userId');
  if (id !== me && !ctx.isAdmin) throw forbidden('Só podes cambiar os teus días e votos.');
  await membership(ctx, calendarId, id as number);
  return id as number;
}

async function requireCalendarAdmin(ctx: Ctx, calendarId: number, userId: number): Promise<Membership> {
  const m = await access(ctx, calendarId, userId);
  if (!m.is_admin) throw forbidden('Só os administradores do calendario poden facelo.');
  return m;
}

export function parseName(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) throw bad('invalid_name', `Nome de 1 a ${MAX_NAME_LENGTH} caracteres.`, 'name');
  return name;
}

/** Día entre hoxe e hoxe + MAX_DAYS_AHEAD (Madrid). */
function parseFutureDay(ctx: Ctx, v: unknown, field: string): string {
  const today = todayOf(ctx.now());
  if (!isDay(v) || v < today || v > addDays(today, MAX_DAYS_AHEAD)) {
    throw bad('invalid_day', 'Día non válido: dende hoxe e ata dous anos.', field);
  }
  return v;
}

async function detail(ctx: Ctx, id: number, userId: number, month = periodOf(ctx.now())): Promise<CalendarDetail> {
  const { db } = ctx;
  const grid = monthGrid(month);
  const [cal, members, marks, meetups, pending] = await db.batch([
    stmt(db, `SELECT c.name, max(coalesce(m.is_admin, 0), ?3) AS is_admin FROM calendars c LEFT JOIN calendar_members m ON m.calendar_id = c.id AND m.user_id = ?2
              WHERE c.id = ?1 AND (m.user_id IS NOT NULL OR ?3)`, id, userId, ctx.isAdmin ? 1 : 0),
    stmt(db, `SELECT u.id, u.username, u.avatar_updated_at, m.is_admin FROM calendar_members m JOIN users u ON u.id = m.user_id
              WHERE m.calendar_id = ? ORDER BY m.is_admin DESC, u.username`, id),
    stmt(db, 'SELECT user_id, day, status FROM calendar_marks WHERE calendar_id = ? AND day BETWEEN ? AND ?', id, grid[0], grid.at(-1)),
    stmt(db, `${MEETUP_SQL} WHERE m.calendar_id = ?1 AND (m.day BETWEEN ?2 AND ?3 OR m.day >= ?4) ORDER BY m.day, m.id LIMIT 200`,
      id, grid[0], grid.at(-1), todayOf(ctx.now())),
    pendingStatement(db, 'calendar', id),
  ]);
  const me = cal!.results[0] as Membership | undefined;
  if (!me) throw calendarNotFound();
  return {
    id,
    name: me.name,
    isAdmin: me.is_admin === 1,
    month,
    members: (members!.results as (UserRow & { is_admin: number })[]).map((u) => ({ user: toUserPublic(u), isAdmin: u.is_admin === 1 })),
    invited: me.is_admin === 1 ? toPending(pending!.results) : [],
    marks: (marks!.results as { user_id: number; day: string; status: DayStatus }[]).map((m) => ({ userId: m.user_id, day: m.day, status: m.status })),
    meetups: (meetups!.results as MeetupRow[]).map(toMeetup),
  };
}

async function loadMeetup(ctx: Ctx, calendarId: number, meetupId: number): Promise<Meetup> {
  const row = await first<MeetupRow>(ctx.db, `${MEETUP_SQL} WHERE m.id = ? AND m.calendar_id = ?`, meetupId, calendarId);
  if (!row) throw notFound('Quedada non atopada.');
  return toMeetup(row);
}

const adminCount = (ctx: Ctx, id: number) =>
  first<{ n: number; total: number }>(ctx.db, 'SELECT sum(is_admin) AS n, count(*) AS total FROM calendar_members WHERE calendar_id = ?', id);

export async function calendarsOf(ctx: Ctx, userId: number): Promise<CalendarSummary[]> {
  const rows = await all<{ id: number; name: string; is_admin: number; members: number; next: string | null }>(ctx.db,
    `SELECT c.id, c.name, m.is_admin,
            (SELECT count(*) FROM calendar_members x WHERE x.calendar_id = c.id) AS members,
            (SELECT json_object('day', day, 'title', title) FROM meetups WHERE calendar_id = c.id AND day >= ?2 ORDER BY day, id LIMIT 1) AS next
     FROM calendar_members m JOIN calendars c ON c.id = m.calendar_id WHERE m.user_id = ?1 ORDER BY c.name COLLATE NOCASE, c.id`,
    userId, todayOf(ctx.now()));
  return rows.map((r) => ({ id: r.id, name: r.name, isAdmin: r.is_admin === 1, members: r.members, nextMeetup: r.next ? JSON.parse(r.next) : null }));
}

export function calendarRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/calendars', async (ctx) =>
    ({ json: { calendars: await calendarsOf(ctx, requireUser(ctx).id) } satisfies CalendarListResponse }));

  router.add('POST', '/api/calendars', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = parseName(body.name);
    const { db } = ctx;
    const now = ctx.now().toISOString();
    // Batch = transacción: max(id) é o calendario que se acaba de inserir.
    const results = await db.batch([
      stmt(db, 'INSERT INTO calendars (name, created_by, created_at) VALUES (?, ?, ?) RETURNING id', name, user.id, now),
      stmt(db, 'INSERT INTO calendar_members (calendar_id, user_id, is_admin, added_at) VALUES ((SELECT max(id) FROM calendars), ?, 1, ?)', user.id, now),
    ]);
    const id = (results[0]!.results[0] as { id: number }).id;
    return { status: 201, json: await detail(ctx, id, user.id) };
  });

  router.add('GET', '/api/calendars/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const month = ctx.url.searchParams.get('month');
    if (month !== null && (!isPeriod(month) || month < '2000-01' || month > '2100-12')) throw bad('invalid_month', 'Mes non válido.', 'month');
    return { json: await detail(ctx, id!, user.id, month ?? undefined) };
  });

  router.add('PATCH', '/api/calendars/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const name = parseName((await readJson(ctx.req)).name);
    await requireCalendarAdmin(ctx, id!, user.id);
    await stmt(ctx.db, 'UPDATE calendars SET name = ? WHERE id = ?', name, id!).run();
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('DELETE', '/api/calendars/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    await requireCalendarAdmin(ctx, id!, user.id);
    await ctx.db.batch([
      stmt(ctx.db, 'DELETE FROM notifications WHERE url = ?', calendarUrl(id!)),
      stmt(ctx.db, 'DELETE FROM calendars WHERE id = ?', id!),
    ]);
    return { status: 204 };
  });

  router.add('POST', '/api/calendars/:id/members', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const { name } = await requireCalendarAdmin(ctx, id!, user.id);
    await inviteToGroup(ctx, 'calendar', id!, name, body.username, MAX_CALENDAR_MEMBERS);
    return { status: 201, json: await detail(ctx, id!, user.id) };
  });

  router.add('PATCH', '/api/calendars/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (typeof body.isAdmin !== 'boolean') throw bad('invalid_admin', 'isAdmin debe ser true ou false.', 'isAdmin');
    await requireCalendarAdmin(ctx, id!, user.id);
    // Sempre queda polo menos un admin (a condición vai na mesma sentenza).
    const r = await stmt(ctx.db,
      `UPDATE calendar_members SET is_admin = ?3 WHERE calendar_id = ?1 AND user_id = ?2
         AND (?3 = 1 OR EXISTS (SELECT 1 FROM calendar_members o WHERE o.calendar_id = ?1 AND o.user_id != ?2 AND o.is_admin = 1))`,
      id!, userId!, Number(body.isAdmin)).run();
    if (r.meta.changes === 0) {
      const exists = await first(ctx.db, 'SELECT 1 FROM calendar_members WHERE calendar_id = ? AND user_id = ?', id!, userId!);
      if (!exists) throw notFound('Non é membro do calendario.');
      throw new HttpError(409, 'last_admin', 'Ten que quedar polo menos un administrador.');
    }
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('DELETE', '/api/calendars/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    const self = userId === user.id;
    if (self) await membership(ctx, id!, user.id);
    else await requireCalendarAdmin(ctx, id!, user.id);
    const target = await first<{ is_admin: number }>(ctx.db, 'SELECT is_admin FROM calendar_members WHERE calendar_id = ? AND user_id = ?', id!, userId!);
    if (!target) throw notFound('Non é membro do calendario.');
    const counts = (await adminCount(ctx, id!))!;
    const { db } = ctx;
    // Se sae o último membro, o calendario desaparece.
    if (counts.total === 1) {
      await db.batch([stmt(db, 'DELETE FROM notifications WHERE url = ?', calendarUrl(id!)), stmt(db, 'DELETE FROM calendars WHERE id = ?', id!)]);
      return { status: 204 };
    }
    if (target.is_admin && counts.n === 1) throw new HttpError(409, 'last_admin', 'Ten que quedar polo menos un administrador: nomea outro antes.');
    await db.batch([
      stmt(db, 'DELETE FROM meetup_votes WHERE user_id = ? AND meetup_id IN (SELECT id FROM meetups WHERE calendar_id = ?)', userId!, id!),
      stmt(db, 'DELETE FROM calendar_members WHERE calendar_id = ? AND user_id = ?', id!, userId!),
    ]);
    return { status: 204 };
  });

  router.add('PUT', '/api/calendars/:id/marks', async (ctx, { id }) => {
    requireUser(ctx);
    const body = await readJson(ctx.req);
    const status = body.status;
    if (status !== null && status !== 'free' && status !== 'busy') throw bad('invalid_status', 'Estado non válido.', 'status');
    if (!Array.isArray(body.days) || body.days.length < 1 || body.days.length > MAX_MARK_DAYS) {
      throw bad('invalid_days', `De 1 a ${MAX_MARK_DAYS} días.`, 'days');
    }
    const days = [...new Set(body.days.map((d, i) => parseFutureDay(ctx, d, `days[${i}]`)))];
    const target = await subject(ctx, id!, body.userId);
    const json = JSON.stringify(days);
    await (status === null
      ? stmt(ctx.db, 'DELETE FROM calendar_marks WHERE calendar_id = ? AND user_id = ? AND day IN (SELECT value FROM json_each(?))', id!, target, json)
      : stmt(ctx.db,
        `INSERT INTO calendar_marks (calendar_id, user_id, day, status) SELECT ?1, ?2, value, ?3 FROM json_each(?4)
         WHERE EXISTS (SELECT 1 FROM calendar_members WHERE calendar_id = ?1 AND user_id = ?2)
         ON CONFLICT DO UPDATE SET status = excluded.status`, id!, target, status, json)).run();
    return { status: 204 };
  });

  router.add('POST', '/api/calendars/:id/meetups', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const day = parseFutureDay(ctx, body.day, 'day');
    const title = body.title === undefined || body.title === null ? '' : typeof body.title === 'string' ? body.title.trim() : null;
    if (title === null || title.length > MAX_MEETUP_TITLE) throw bad('invalid_title', `Título de como moito ${MAX_MEETUP_TITLE} caracteres.`, 'title');
    const cal = await membership(ctx, id!, user.id);
    // Regla 37: a quen bloqueou a quen propón non se lle avisa.
    const members = await all<{ user_id: number }>(ctx.db, 'SELECT user_id FROM calendar_members WHERE calendar_id = ? AND user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)', id!, user.id);
    const { db } = ctx;
    const finalTitle = title || 'Quedada';
    const [ins] = await db.batch(compact([
      stmt(db, `INSERT INTO meetups (calendar_id, day, title, proposed_by, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id`,
        id!, day, finalTitle, user.id, ctx.now().toISOString()),
      // Quen propón vai a Si.
      stmt(db, "INSERT INTO meetup_votes (meetup_id, user_id, answer) VALUES ((SELECT max(id) FROM meetups), ?, 'yes')", user.id),
      notificationsInsert(ctx, user.id, members.map((m) => ({
        userId: m.user_id, kind: 'meetup_proposed', title: `Quedada proposta en «${cal.name}»`,
        body: `${user.username} propón «${finalTitle}» o ${day.split('-').reverse().join('/')}. Vas?`, url: calendarUrl(id!),
      }))),
    ]));
    return { status: 201, json: await loadMeetup(ctx, id!, (ins!.results[0] as { id: number }).id) };
  });

  router.add('DELETE', '/api/calendars/:id/meetups/:meetupId', async (ctx, { id, meetupId }) => {
    const user = requireUser(ctx);
    const m = await access(ctx, id!, user.id);
    const meetup = await loadMeetup(ctx, id!, meetupId!);
    if (!m.is_admin && meetup.proposedBy !== user.id) throw forbidden('Só quen a propuxo ou un administrador pode borrala.');
    await stmt(ctx.db, 'DELETE FROM meetups WHERE id = ?', meetupId!).run();
    return { status: 204 };
  });

  router.add('PUT', '/api/calendars/:id/meetups/:meetupId/vote', async (ctx, { id, meetupId }) => {
    requireUser(ctx);
    const { answer, userId } = await readJson(ctx.req);
    if (answer !== null && answer !== 'yes' && answer !== 'no') throw bad('invalid_answer', 'Resposta non válida.', 'answer');
    const target = await subject(ctx, id!, userId);
    await loadMeetup(ctx, id!, meetupId!);
    await (answer === null
      ? stmt(ctx.db, 'DELETE FROM meetup_votes WHERE meetup_id = ? AND user_id = ?', meetupId!, target)
      : stmt(ctx.db, 'INSERT INTO meetup_votes (meetup_id, user_id, answer) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET answer = excluded.answer',
        meetupId!, target, answer)).run();
    return { json: await loadMeetup(ctx, id!, meetupId!) };
  });
}
