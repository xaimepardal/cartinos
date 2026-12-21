// Regla 32: quedadas. Tipos da API e lóxica pura de calendario (días 'YYYY-MM-DD', semana de luns a domingo).
import { localDate, type Period } from './period.ts';
import type { UserPublic } from './api.ts';
import type { PendingInvite } from './invitations.ts';

export type Day = string;
export type DayStatus = 'free' | 'busy';
export type VoteAnswer = 'yes' | 'no';

export const MAX_CALENDAR_MEMBERS = 50;
export const MAX_MEETUP_TITLE = 80;
/** Días por petición de PUT /marks (un mes de grella completo cabe). */
export const MAX_MARK_DAYS = 62;
/** Marcas e propostas: dende hoxe ata este número de días. */
export const MAX_DAYS_AHEAD = 730;

export const WEEKDAYS_GL = ['Luns', 'Martes', 'Mércores', 'Xoves', 'Venres', 'Sábado', 'Domingo'] as const;

export type CalendarSummary = {
  id: number;
  name: string;
  isAdmin: boolean;
  members: number;
  /** Próxima quedada proposta (hoxe ou despois). */
  nextMeetup: { day: Day; title: string } | null;
};
/** GET /calendars */
export type CalendarListResponse = { calendars: CalendarSummary[] };
/** POST /calendars → 201 CalendarDetail. Quen o crea é admin. */
export type CreateCalendarRequest = { name: string };
/** PATCH /calendars/:id (admin) → CalendarDetail */
export type UpdateCalendarRequest = { name: string };
/** DELETE /calendars/:id (admin) → 204 */

export type CalendarMember = { user: UserPublic; isAdmin: boolean };
export type Meetup = { id: number; day: Day; title: string; proposedBy: number; yes: number[]; no: number[] };
export type Mark = { userId: number; day: Day; status: DayStatus };

/**
 * GET /calendars/:id?month=YYYY-MM → marcas e quedadas da grella dese mes (monthGrid) e, ademais, as quedadas
 * dende hoxe. Sen month, o mes en curso.
 */
export type CalendarDetail = {
  id: number;
  name: string;
  isAdmin: boolean;
  members: CalendarMember[];
  /** Só para admins. */
  invited: PendingInvite[];
  month: Period;
  marks: Mark[];
  meetups: Meetup[];
};

/** POST /calendars/:id/members (admin) InviteRequest → CalendarDetail (invita; regla 35) */
/** PATCH /calendars/:id/members/:userId (admin) {isAdmin} → CalendarDetail. Sempre queda polo menos un admin. */
/** DELETE /calendars/:id/members/:userId (admin, ou o propio para saír) → 204. Leva as súas marcas e votos. */
/** PUT /calendars/:id/marks → 204. status null borra a marca. `userId`: só o admin da app, para corrixir as doutro membro. */
export type SetMarksRequest = { days: Day[]; status: DayStatus | null; userId?: number };
/** POST /calendars/:id/meetups → 201 Meetup */
export type CreateMeetupRequest = { day: Day; title?: string };
/** DELETE /calendars/:id/meetups/:meetupId (admin ou quen a propuxo) → 204 */
/** PUT /calendars/:id/meetups/:meetupId/vote → Meetup. null quita o voto. `userId`: coma nas marcas. */
export type VoteRequest = { answer: VoteAnswer | null; userId?: number };

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDay(v: unknown): v is Day {
  const m = typeof v === 'string' ? DAY_RE.exec(v) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
}

const toUtc = (d: Day) => Date.parse(`${d}T00:00:00Z`);
const fromUtc = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);

export const addDays = (d: Day, n: number): Day => fromUtc(toUtc(d) + n * 86_400_000);
export const daysBetween = (a: Day, b: Day): number => Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
/** 0 = luns … 6 = domingo. */
export const weekdayIndex = (d: Day): number => (new Date(toUtc(d)).getUTCDay() + 6) % 7;

/** Hoxe en Madrid. */
export function todayOf(now: Date): Day {
  const { period, day } = localDate(now);
  return `${period}-${String(day).padStart(2, '0')}`;
}

/** Días da grella dun mes: do luns da semana do día 1 ao domingo da semana do último (35 ou 42). */
export function monthGrid(p: Period): Day[] {
  const first = `${p}-01`;
  const [y, m] = p.split('-').map(Number) as [number, number];
  const last = fromUtc(Date.UTC(y, m, 0));
  const start = addDays(first, -weekdayIndex(first));
  const end = addDays(last, 6 - weekdayIndex(last));
  const out: Day[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Marcas indexadas: usuario → día → estado. */
export type MarkIndex = Map<number, Map<Day, DayStatus>>;

export function indexMarks(marks: Mark[]): MarkIndex {
  const idx: MarkIndex = new Map();
  for (const m of marks) {
    let byDay = idx.get(m.userId);
    if (!byDay) idx.set(m.userId, (byDay = new Map()));
    byDay.set(m.day, m.status);
  }
  return idx;
}

export type DayCount = { free: number; busy: number; unmarked: number };

export function countDay(idx: MarkIndex, userIds: number[], day: Day): DayCount {
  const c: DayCount = { free: 0, busy: 0, unmarked: 0 };
  for (const id of userIds) {
    const s = idx.get(id)?.get(day);
    if (s === undefined) c.unmarked++;
    else c[s]++;
  }
  return c;
}

/**
 * Vista por defecto: o día vale se ninguén o marcou ocupado (libre ou sen marcar para todos).
 * Filtro por persoas: o día vale se todas as escollidas o marcaron libre.
 */
export const availableForAll = (c: DayCount): boolean => c.busy === 0;
export const freeForAll = (c: DayCount): boolean => c.busy === 0 && c.unmarked === 0;
