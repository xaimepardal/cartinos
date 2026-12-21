// Regla 32: quedadas. Só os membros ven un calendario (404 para o resto); os admins do calendario xestionan membros,
// nome e propostas alleas. As marcas e os votos son sempre do propio usuario. Só se avisa ao propoñer unha quedada.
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
  type DayStatus,
  type Meetup,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { all, first, stmt } from '../d1.ts';
import { forbidden, HttpError, notFound, readJson, type Router } from '../http.ts';
import { toUserPublic, type UserRow } from '../model.ts';
import { compact, notificationsInsert } from '../notify.ts';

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

async function requireCalendarAdmin(ctx: Ctx, calendarId: number, userId: number): Promise<Membership> {
  const m = await membership(ctx, calendarId, userId);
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

/** Usuarios activos que existen; 400 co índice do primeiro que non. */
export async function checkUsers(ctx: Ctx, ids: number[], field: string): Promise<void> {
  if (ids.length === 0) return;
  const rows = await all<{ id: number }>(ctx.db,
    'SELECT id FROM users WHERE disabled_at IS NULL AND id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
  const ok = new Set(rows.map((r) => r.id));
  const i = ids.findIndex((id) => !ok.has(id));
  if (i >= 0) throw bad('unknown_user', 'O usuario non existe ou está desactivado.', `${field}[${i}]`);
}

async function detail(ctx: Ctx, id: number, userId: number, month = periodOf(ctx.now())): Promise<CalendarDetail> {
  const { db } = ctx;
  const grid = monthGrid(month);
  const [cal, members, marks, meetups] = await db.batch([
    stmt(db, `SELECT c.name, m.is_admin FROM calendars c JOIN calendar_members m ON m.calendar_id = c.id WHERE c.id = ? AND m.user_id = ?`, id, userId),
    stmt(db, `SELECT u.id, u.username, u.avatar_updated_at, m.is_admin FROM calendar_members m JOIN users u ON u.id = m.user_id
              WHERE m.calendar_id = ? ORDER BY m.is_admin DESC, u.username`, id),
    stmt(db, 'SELECT user_id, day, status FROM calendar_marks WHERE calendar_id = ? AND day BETWEEN ? AND ?', id, grid[0], grid.at(-1)),
    stmt(db, `${MEETUP_SQL} WHERE m.calendar_id = ?1 AND (m.day BETWEEN ?2 AND ?3 OR m.day >= ?4) ORDER BY m.day, m.id LIMIT 200`,
      id, grid[0], grid.at(-1), todayOf(ctx.now())),
  ]);
  const me = cal!.results[0] as Membership | undefined;
  if (!me) throw calendarNotFound();
  return {
    id,
    name: me.name,
    isAdmin: me.is_admin === 1,
    month,
    members: (members!.results as (UserRow & { is_admin: number })[]).map((u) => ({ user: toUserPublic(u), isAdmin: u.is_admin === 1 })),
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

export function calendarRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/calendars', async (ctx) => {
    const user = requireUser(ctx);
    const rows = await all<{ id: number; name: string; is_admin: number; members: number; next: string | null }>(ctx.db,
      `SELECT c.id, c.name, m.is_admin,
              (SELECT count(*) FROM calendar_members x WHERE x.calendar_id = c.id) AS members,
              (SELECT json_object('day', day, 'title', title) FROM meetups WHERE calendar_id = c.id AND day >= ?2 ORDER BY day, id LIMIT 1) AS next
       FROM calendar_members m JOIN calendars c ON c.id = m.calendar_id WHERE m.user_id = ?1 ORDER BY c.name COLLATE NOCASE, c.id`,
      user.id, todayOf(ctx.now()));
    const json: CalendarListResponse = {
      calendars: rows.map((r) => ({ id: r.id, name: r.name, isAdmin: r.is_admin === 1, members: r.members, nextMeetup: r.next ? JSON.parse(r.next) : null })),
    };
    return { json };
  });

  router.add('POST', '/api/calendars', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = parseName(body.name);
    const raw = body.memberIds ?? [];
    if (!Array.isArray(raw) || !raw.every((v) => Number.isSafeInteger(v) && v > 0)) throw bad('invalid_members', 'Membros non válidos.', 'memberIds');
    const memberIds = [...new Set(raw as number[])].filter((id) => id !== user.id);
    if (memberIds.length + 1 > MAX_CALENDAR_MEMBERS) throw bad('too_many_members', `Como moito ${MAX_CALENDAR_MEMBERS} membros.`, 'memberIds');
    await checkUsers(ctx, memberIds, 'memberIds');
    const { db } = ctx;
    const now = ctx.now().toISOString();
    // Batch = transacción: max(id) é o calendario que se acaba de inserir.
    const results = await db.batch([
      stmt(db, 'INSERT INTO calendars (name, created_by, created_at) VALUES (?, ?, ?) RETURNING id', name, user.id, now),
      stmt(db, `INSERT INTO calendar_members (calendar_id, user_id, is_admin, added_at)
                SELECT (SELECT max(id) FROM calendars), value, value = ?1, ?2 FROM json_each(?3)`, user.id, now, JSON.stringify([user.id, ...memberIds])),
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
    const userId = body.userId;
    if (!Number.isSafeInteger(userId) || (userId as number) <= 0) throw bad('invalid_user', 'Usuario non válido.', 'userId');
    await requireCalendarAdmin(ctx, id!, user.id);
    await checkUsers(ctx, [userId as number], 'userId');
    const exists = await first(ctx.db, 'SELECT 1 FROM calendar_members WHERE calendar_id = ? AND user_id = ?', id!, userId);
    if (exists) throw new HttpError(409, 'already_member', 'Xa está no calendario.', 'userId');
    const counts = await adminCount(ctx, id!);
    if (counts!.total >= MAX_CALENDAR_MEMBERS) throw new HttpError(409, 'too_many_members', `Como moito ${MAX_CALENDAR_MEMBERS} membros.`);
    await stmt(ctx.db, 'INSERT INTO calendar_members (calendar_id, user_id, added_at) VALUES (?, ?, ?)', id!, userId, ctx.now().toISOString()).run();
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
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const status = body.status;
    if (status !== null && status !== 'free' && status !== 'busy') throw bad('invalid_status', 'Estado non válido.', 'status');
    if (!Array.isArray(body.days) || body.days.length < 1 || body.days.length > MAX_MARK_DAYS) {
      throw bad('invalid_days', `De 1 a ${MAX_MARK_DAYS} días.`, 'days');
    }
    const days = [...new Set(body.days.map((d, i) => parseFutureDay(ctx, d, `days[${i}]`)))];
    await membership(ctx, id!, user.id);
    const json = JSON.stringify(days);
    await (status === null
      ? stmt(ctx.db, 'DELETE FROM calendar_marks WHERE calendar_id = ? AND user_id = ? AND day IN (SELECT value FROM json_each(?))', id!, user.id, json)
      : stmt(ctx.db,
        `INSERT INTO calendar_marks (calendar_id, user_id, day, status) SELECT ?1, ?2, value, ?3 FROM json_each(?4)
         WHERE EXISTS (SELECT 1 FROM calendar_members WHERE calendar_id = ?1 AND user_id = ?2)
         ON CONFLICT DO UPDATE SET status = excluded.status`, id!, user.id, status, json)).run();
    return { status: 204 };
  });

  router.add('POST', '/api/calendars/:id/meetups', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const day = parseFutureDay(ctx, body.day, 'day');
    const title = body.title === undefined || body.title === null ? '' : typeof body.title === 'string' ? body.title.trim() : null;
    if (title === null || title.length > MAX_MEETUP_TITLE) throw bad('invalid_title', `Título de como moito ${MAX_MEETUP_TITLE} caracteres.`, 'title');
    const cal = await membership(ctx, id!, user.id);
    const members = await all<{ user_id: number }>(ctx.db, 'SELECT user_id FROM calendar_members WHERE calendar_id = ?', id!);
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
    const m = await membership(ctx, id!, user.id);
    const meetup = await loadMeetup(ctx, id!, meetupId!);
    if (!m.is_admin && meetup.proposedBy !== user.id) throw forbidden('Só quen a propuxo ou un administrador pode borrala.');
    await stmt(ctx.db, 'DELETE FROM meetups WHERE id = ?', meetupId!).run();
    return { status: 204 };
  });

  router.add('PUT', '/api/calendars/:id/meetups/:meetupId/vote', async (ctx, { id, meetupId }) => {
    const user = requireUser(ctx);
    const answer = (await readJson(ctx.req)).answer;
    if (answer !== null && answer !== 'yes' && answer !== 'no') throw bad('invalid_answer', 'Resposta non válida.', 'answer');
    await membership(ctx, id!, user.id);
    await loadMeetup(ctx, id!, meetupId!);
    await (answer === null
      ? stmt(ctx.db, 'DELETE FROM meetup_votes WHERE meetup_id = ? AND user_id = ?', meetupId!, user.id)
      : stmt(ctx.db, 'INSERT INTO meetup_votes (meetup_id, user_id, answer) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET answer = excluded.answer',
        meetupId!, user.id, answer)).run();
    return { json: await loadMeetup(ctx, id!, meetupId!) };
  });
}
