// Regla 32: quedadas. Só os membros (e o admin da app, que pode todo) ven un calendario; 404 para o resto. Os admins do
// calendario xestionan membros, nome e propostas alleas. As marcas e os votos son do propio usuario; só o admin da app
// corrixe os doutro. Propoñer avisa no momento; o demais vai á cola de actividade (regla 42).
import { type Text, dayText, addDays, isDay, isPeriod, periodOf, todayOf } from '@colegas/shared';
import {
  MAX_DAYS_AHEAD,
  MAX_MARK_DAYS,
  MAX_MEETUP_TITLE,
  MAX_MONTH,
  MIN_MONTH,
  monthGrid,
  type CalendarDetail,
  type CalendarListResponse,
  type CalendarSummary,
  type DayStatus,
  type Meetup,
} from '@colegas/shared/meetups';
import { requireUser, type Ctx } from '../../core/context.ts';
import { all, first, stmt } from '../../core/d1.ts';
import { forbidden, HttpError, notFound, readJson, type Router } from '../../core/http.ts';
import { toUserPublic, type UserRow } from '../../core/model.ts';
import { compact, notificationsInsert } from '../../core/notify.ts';
import { deletedText, deleteGroup, goneNotice, groupMembers, inviteToGroup, parseName, peopleSql, pendingStatement, removedText, toPending, toPeople } from '../../core/groups.ts';
import { activityInsert } from '../../core/activity.ts';
import type { MarksData, MeetupData, VoteData } from './activity.ts';
import { CALENDAR, calendarUrl } from './group.ts';
import { msg } from './i18n.ts';

const calendarNotFound = () => notFound(msg('Calendario non atopado.'));
const bad = (code: string, message: Text, field: string) => new HttpError(400, code, message, field);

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

const activity = (ctx: Ctx, targetId: number, verb: string, data: object, ref?: number) =>
  activityInsert(ctx, ctx.user!.id, { scope: CALENDAR.kind, targetId, verb, data, ...(ref === undefined ? {} : { ref }) });

const nameOf = async (ctx: Ctx, userId: number): Promise<string> =>
  (userId === ctx.user!.id ? ctx.user! : (await first<{ username: string }>(ctx.db, 'SELECT username FROM users WHERE id = ?', userId))!).username;

/** De quen son as marcas ou o voto: propios ou, só para o admin da app, os do membro `userId`. */
async function subject(ctx: Ctx, calendarId: number, userId: unknown): Promise<number> {
  const me = ctx.user!.id;
  const id = userId === undefined ? me : userId;
  if (!Number.isSafeInteger(id)) throw bad('invalid_user', msg('Usuario non válido.'), 'userId');
  if (id !== me && !ctx.isAdmin) throw forbidden(msg('Só podes cambiar os teus días e votos.'));
  await membership(ctx, calendarId, id as number);
  return id as number;
}

async function requireCalendarAdmin(ctx: Ctx, calendarId: number, userId: number): Promise<Membership> {
  const m = await access(ctx, calendarId, userId);
  if (!m.is_admin) throw forbidden(msg('Só os administradores do calendario poden facelo.'));
  return m;
}

/** Día entre hoxe e hoxe + MAX_DAYS_AHEAD (Madrid). */
function parseFutureDay(ctx: Ctx, v: unknown, field: string): string {
  const today = todayOf(ctx.now());
  if (!isDay(v) || v < today || v > addDays(today, MAX_DAYS_AHEAD)) {
    throw bad('invalid_day', msg('Día non válido: dende hoxe e ata dous anos.'), field);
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
    pendingStatement(db, CALENDAR, id),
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
  if (!row) throw notFound(msg('Quedada non atopada.'));
  return toMeetup(row);
}

const adminCount = (ctx: Ctx, id: number) =>
  first<{ n: number; total: number }>(ctx.db, 'SELECT sum(is_admin) AS n, count(*) AS total FROM calendar_members WHERE calendar_id = ?', id);

export async function calendarsOf(ctx: Ctx, userId: number): Promise<CalendarSummary[]> {
  const rows = await all<{ id: number; name: string; is_admin: number; members: number; people: string; next: string | null }>(ctx.db,
    `SELECT c.id, c.name, m.is_admin,
            (SELECT count(*) FROM calendar_members x WHERE x.calendar_id = c.id) AS members,
            ${peopleSql(CALENDAR, 'c.id')} AS people,
            (SELECT json_object('day', day, 'title', title) FROM meetups WHERE calendar_id = c.id AND day >= ?2 ORDER BY day, id LIMIT 1) AS next
     FROM calendar_members m JOIN calendars c ON c.id = m.calendar_id WHERE m.user_id = ?1 ORDER BY c.name COLLATE NOCASE, c.id`,
    userId, todayOf(ctx.now()));
  return rows.map((r) => ({ id: r.id, name: r.name, isAdmin: r.is_admin === 1, members: r.members, people: toPeople(r.people), nextMeetup: r.next ? JSON.parse(r.next) : null }));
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
    if (month !== null && (!isPeriod(month) || month < MIN_MONTH || month > MAX_MONTH)) throw bad('invalid_month', msg('Mes non válido.'), 'month');
    return { json: await detail(ctx, id!, user.id, month ?? undefined) };
  });

  router.add('PATCH', '/api/calendars/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const name = parseName((await readJson(ctx.req)).name);
    const old = await requireCalendarAdmin(ctx, id!, user.id);
    await ctx.db.batch(compact([
      stmt(ctx.db, 'UPDATE calendars SET name = ? WHERE id = ?', name, id!),
      name !== old.name && activity(ctx, id!, 'renamed', { from: old.name }),
    ]));
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('DELETE', '/api/calendars/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { name } = await requireCalendarAdmin(ctx, id!, user.id);
    const members = await groupMembers(ctx.db, CALENDAR, id!);
    await ctx.db.batch(compact([...deleteGroup(ctx.db, CALENDAR, id!), goneNotice(ctx, CALENDAR, members, name, deletedText(user.username))]));
    return { status: 204 };
  });

  router.add('POST', '/api/calendars/:id/members', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const { name } = await requireCalendarAdmin(ctx, id!, user.id);
    await inviteToGroup(ctx, CALENDAR, id!, name, body.username);
    return { status: 201, json: await detail(ctx, id!, user.id) };
  });

  router.add('PATCH', '/api/calendars/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (typeof body.isAdmin !== 'boolean') throw bad('invalid_admin', msg('isAdmin debe ser true ou false.'), 'isAdmin');
    await requireCalendarAdmin(ctx, id!, user.id);
    const before = await first<{ is_admin: number; username: string }>(ctx.db,
      'SELECT m.is_admin, u.username FROM calendar_members m JOIN users u ON u.id = m.user_id WHERE m.calendar_id = ? AND m.user_id = ?', id!, userId!);
    // Sempre queda polo menos un admin (a condición vai na mesma sentenza).
    const r = await stmt(ctx.db,
      `UPDATE calendar_members SET is_admin = ?3 WHERE calendar_id = ?1 AND user_id = ?2
         AND (?3 = 1 OR EXISTS (SELECT 1 FROM calendar_members o WHERE o.calendar_id = ?1 AND o.user_id != ?2 AND o.is_admin = 1))`,
      id!, userId!, Number(body.isAdmin)).run();
    if (r.meta.changes === 0) {
      if (!before) throw notFound(msg('Non é membro do calendario.'));
      throw new HttpError(409, 'last_admin', msg('Ten que quedar polo menos un administrador.'));
    }
    if (before && (before.is_admin === 1) !== body.isAdmin) await activity(ctx, id!, 'admin', { who: before.username, on: body.isAdmin }, userId!).run();
    return { json: await detail(ctx, id!, user.id) };
  });

  router.add('DELETE', '/api/calendars/:id/members/:userId', async (ctx, { id, userId }) => {
    const user = requireUser(ctx);
    const self = userId === user.id;
    const { name } = self ? await membership(ctx, id!, user.id) : await requireCalendarAdmin(ctx, id!, user.id);
    const target = await first<{ is_admin: number; username: string }>(ctx.db,
      'SELECT m.is_admin, u.username FROM calendar_members m JOIN users u ON u.id = m.user_id WHERE m.calendar_id = ? AND m.user_id = ?', id!, userId!);
    if (!target) throw notFound(msg('Non é membro do calendario.'));
    const counts = (await adminCount(ctx, id!))!;
    const { db } = ctx;
    // Se sae o último membro, o calendario desaparece.
    if (counts.total === 1) {
      await db.batch(compact([...deleteGroup(db, CALENDAR, id!), goneNotice(ctx, CALENDAR, [userId!], name, removedText(user.username))]));
      return { status: 204 };
    }
    if (target.is_admin && counts.n === 1) throw new HttpError(409, 'last_admin', msg('Ten que quedar polo menos un administrador: nomea outro antes.'));
    await db.batch(compact([
      stmt(db, 'DELETE FROM meetup_votes WHERE user_id = ? AND meetup_id IN (SELECT id FROM meetups WHERE calendar_id = ?)', userId!, id!),
      stmt(db, 'DELETE FROM calendar_members WHERE calendar_id = ? AND user_id = ?', id!, userId!),
      self ? activity(ctx, id!, 'left', {}) : activity(ctx, id!, 'removed', { who: target.username }),
      goneNotice(ctx, CALENDAR, [userId!], name, removedText(user.username)),
    ]));
    return { status: 204 };
  });

  router.add('PUT', '/api/calendars/:id/marks', async (ctx, { id }) => {
    requireUser(ctx);
    const body = await readJson(ctx.req);
    const status = body.status;
    if (status !== null && status !== 'free' && status !== 'busy') throw bad('invalid_status', msg('Estado non válido.'), 'status');
    if (!Array.isArray(body.days) || body.days.length < 1 || body.days.length > MAX_MARK_DAYS) {
      throw bad('invalid_days', msg('De 1 a {n} días.', { n: MAX_MARK_DAYS }), 'days');
    }
    const days = [...new Set(body.days.map((d, i) => parseFutureDay(ctx, d, `days[${i}]`)))];
    const target = await subject(ctx, id!, body.userId);
    const json = JSON.stringify(days);
    const old = new Map((await all<{ day: string; status: DayStatus }>(ctx.db,
      'SELECT day, status FROM calendar_marks WHERE calendar_id = ? AND user_id = ? AND day IN (SELECT value FROM json_each(?))', id!, target, json)).map((m) => [m.day, m.status]));
    const changed = days.filter((d) => (old.get(d) ?? null) !== status);
    if (changed.length === 0) return { status: 204 };
    const data: MarksData = { who: await nameOf(ctx, target), days: changed.map((d) => [d, old.get(d) ?? null, status]) };
    await ctx.db.batch([status === null
      ? stmt(ctx.db, 'DELETE FROM calendar_marks WHERE calendar_id = ? AND user_id = ? AND day IN (SELECT value FROM json_each(?))', id!, target, json)
      : stmt(ctx.db,
        `INSERT INTO calendar_marks (calendar_id, user_id, day, status) SELECT ?1, ?2, value, ?3 FROM json_each(?4)
         WHERE EXISTS (SELECT 1 FROM calendar_members WHERE calendar_id = ?1 AND user_id = ?2)
         ON CONFLICT DO UPDATE SET status = excluded.status`, id!, target, status, json),
    activity(ctx, id!, 'marks', data)]);
    return { status: 204 };
  });

  router.add('POST', '/api/calendars/:id/meetups', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const day = parseFutureDay(ctx, body.day, 'day');
    const title = body.title === undefined || body.title === null ? '' : typeof body.title === 'string' ? body.title.trim() : null;
    if (title === null || title.length > MAX_MEETUP_TITLE) throw bad('invalid_title', msg('Título de como moito {n} caracteres.', { n: MAX_MEETUP_TITLE }), 'title');
    const cal = await membership(ctx, id!, user.id);
    // Regla 37: a quen bloqueou a quen propón non se lle avisa.
    const members = await all<{ user_id: number }>(ctx.db, 'SELECT user_id FROM calendar_members WHERE calendar_id = ? AND user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)', id!, user.id);
    const { db } = ctx;
    const finalTitle = title || msg('Quedada')(ctx.lang);
    const [ins] = await db.batch(compact([
      stmt(db, `INSERT INTO meetups (calendar_id, day, title, proposed_by, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id`,
        id!, day, finalTitle, user.id, ctx.now().toISOString()),
      // Quen propón vai a Si.
      stmt(db, "INSERT INTO meetup_votes (meetup_id, user_id, answer) VALUES ((SELECT max(id) FROM meetups), ?, 'yes')", user.id),
      notificationsInsert(ctx, user.id, members.map((m) => ({
        userId: m.user_id, kind: 'meetup_proposed', title: msg('Quedada proposta en «{name}»', { name: cal.name }),
        body: msg('{user} propón «{title}» o {day}. Vas?', { user: user.username, title: finalTitle, day: dayText(day) }), url: calendarUrl(id!),
      }))),
    ]));
    return { status: 201, json: await loadMeetup(ctx, id!, (ins!.results[0] as { id: number }).id) };
  });

  router.add('DELETE', '/api/calendars/:id/meetups/:meetupId', async (ctx, { id, meetupId }) => {
    const user = requireUser(ctx);
    const m = await access(ctx, id!, user.id);
    const meetup = await loadMeetup(ctx, id!, meetupId!);
    if (!m.is_admin && meetup.proposedBy !== user.id) throw forbidden(msg('Só quen a propuxo ou un administrador pode borrala.'));
    await ctx.db.batch([
      stmt(ctx.db, 'DELETE FROM meetups WHERE id = ?', meetupId!),
      activity(ctx, id!, 'unproposed', { title: meetup.title, day: meetup.day } satisfies MeetupData, meetupId!),
    ]);
    return { status: 204 };
  });

  router.add('PUT', '/api/calendars/:id/meetups/:meetupId/vote', async (ctx, { id, meetupId }) => {
    requireUser(ctx);
    const { answer, userId } = await readJson(ctx.req);
    if (answer !== null && answer !== 'yes' && answer !== 'no') throw bad('invalid_answer', msg('Resposta non válida.'), 'answer');
    const target = await subject(ctx, id!, userId);
    const meetup = await loadMeetup(ctx, id!, meetupId!);
    const from = meetup.yes.includes(target) ? 'yes' : meetup.no.includes(target) ? 'no' : null;
    if (from === answer) return { json: meetup };
    const data: VoteData = { who: await nameOf(ctx, target), title: meetup.title, day: meetup.day, from, to: answer };
    await ctx.db.batch([answer === null
      ? stmt(ctx.db, 'DELETE FROM meetup_votes WHERE meetup_id = ? AND user_id = ?', meetupId!, target)
      : stmt(ctx.db, 'INSERT INTO meetup_votes (meetup_id, user_id, answer) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET answer = excluded.answer',
        meetupId!, target, answer),
    activity(ctx, id!, 'vote', data, meetupId!)]);
    return { json: await loadMeetup(ctx, id!, meetupId!) };
  });
}
