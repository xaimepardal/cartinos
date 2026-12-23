// Regla 32: quedadas. Tipos da API e lóxica pura de calendario (días 'YYYY-MM-DD', semana de luns a domingo).
import type { UserPublic } from '../core/api.ts';
import { addDays, fromUtc, weekdayIndex, type Day } from '../core/days.ts';
import type { Lang } from '../core/i18n.ts';
import type { PendingInvite } from '../core/invitations.ts';
import type { Period } from '../core/period.ts';

export type DayStatus = 'free' | 'busy';
export type VoteAnswer = 'yes' | 'no';

export const MAX_CALENDAR_MEMBERS = 50;
export const MAX_MEETUP_TITLE = 80;
/** Días por petición de PUT /marks (un mes de grella completo cabe). */
export const MAX_MARK_DAYS = 62;
/** Marcas e propostas: dende hoxe ata este número de días. */
export const MAX_DAYS_AHEAD = 730;

/** Meses que se poden abrir no calendario. */
export const MIN_MONTH: Period = '2000-01';
export const MAX_MONTH: Period = '2100-12';

export const WEEKDAYS: Record<Lang, readonly string[]> = {
  gl: ['Luns', 'Martes', 'Mércores', 'Xoves', 'Venres', 'Sábado', 'Domingo'],
  es: ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'],
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
};

export type CalendarSummary = {
  id: number;
  name: string;
  isAdmin: boolean;
  members: number;
  /** Os primeiros, para os avatares; quen consulta vai ao final. */
  people: UserPublic[];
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

export type NotificationKind = 'meetup_proposed' | 'meetup_vote' | 'calendar_marks' | 'calendar_changed';
export const TOPICS = {
  meetups: ['meetup_proposed'],
  meetup_votes: ['meetup_vote'],
  calendar_days: ['calendar_marks'],
  calendar_changes: ['calendar_changed'],
} as const satisfies Record<string, readonly NotificationKind[]>;
/** GET /admin/users/:id: `isAdmin` es el de ese usuario. */
export type MeetupsAdminDetail = { calendars: CalendarSummary[] };
