// Regla 42: avisos de lo que pasa en un calendario. Todos los miembros ven lo mismo.
import { addDays, dayText, listJoin, literal, sentences, type Day, type Text } from '@colegas/shared';
import type { DayStatus, VoteAnswer } from '@colegas/shared/meetups';
import { groupDigest } from '../../core/groups.ts';
import type { ActivityEvent, ActivitySource } from '../../core/module.ts';
import type { NotificationItem } from '../../core/notify.ts';
import { CALENDAR, calendarUrl } from './group.ts';
import { msg } from './i18n.ts';

type Status = DayStatus | null;
/** `who`: de quién son los días o el voto (solo el admin de la app cambia los de otro). `days`: [día, antes, ahora]. */
export type MarksData = { who: string; days: [Day, Status, Status][] };
export type VoteData = { who: string; title: string; day: Day; from: VoteAnswer | null; to: VoteAnswer | null };
export type MeetupData = { title: string; day: Day };

const MAX_ITEMS = 4;
const listText = (items: Text[]): Text => (lang) =>
  listJoin([...items.slice(0, MAX_ITEMS), ...(items.length > MAX_ITEMS ? [msg('{n} máis', { n: items.length - MAX_ITEMS })] : [])].map((t) => t(lang)), lang);

/** Días seguidos juntos: "20/12/2026–24/12/2026". */
export function rangesText(days: Day[]): Text {
  const ranges: [Day, Day][] = [];
  for (const d of [...days].sort()) {
    const last = ranges.at(-1);
    if (last && addDays(last[1], 1) === d) last[1] = d;
    else ranges.push([d, d]);
  }
  return listText(ranges.map(([a, b]): Text => (lang) => (a === b ? dayText(a)(lang) : `${dayText(a)(lang)}–${dayText(b)(lang)}`)));
}

function marksNotice(events: ActivityEvent[], actor: string, name: string): { title: Text; body: Text } | null {
  const first = new Map<Day, Status>();
  const now = new Map<Day, Status>();
  for (const { data } of events) {
    for (const [day, from, to] of (data as MarksData).days) {
      if (!first.has(day)) first.set(day, from);
      now.set(day, to);
    }
  }
  const of = (s: Status) => [...now].filter(([d, to]) => to === s && first.get(d) !== s).map(([d]) => d);
  const [free, busy, none] = [of('free'), of('busy'), of(null)];
  const [f, b, c] = [free.length, busy.length, none.length];
  if (f + b + c === 0) return null;
  const { who } = events[0]!.data as MarksData;
  const did: Text[] = [];
  if (f > 0) did.push(f === 1 ? msg('marcou 1 día libre') : msg('marcou {n} días libres', { n: f }));
  if (b > 0) did.push(f > 0 ? (b === 1 ? msg('1 ocupado') : msg('{n} ocupados', { n: b })) : b === 1 ? msg('marcou 1 día ocupado') : msg('marcou {n} días ocupados', { n: b }));
  if (c > 0) did.push(c === 1 ? msg('deixou 1 día sen marcar') : msg('deixou {n} días sen marcar', { n: c }));
  const what: Text = (lang) => listJoin(did.map((t) => t(lang)), lang);
  return {
    title: who === actor ? msg('{user} {what} no calendario «{name}»', { user: actor, what, name })
      : msg('{user} cambiou os días de {who} no calendario «{name}»', { user: actor, who, name }),
    body: sentences(
      f > 0 && msg('Libre: {days}.', { days: rangesText(free) }),
      b > 0 && msg('Ocupado: {days}.', { days: rangesText(busy) }),
      c > 0 && msg('Sen marcar: {days}.', { days: rangesText(none) }),
    ),
  };
}

function votesNotice(events: ActivityEvent[], actor: string, name: string): { title: Text; body: Text } | null {
  const votes = [...Map.groupBy(events, (e) => e.ref).values()]
    .map((list) => ({ ...(list.at(-1)!.data as VoteData), from: (list[0]!.data as VoteData).from })).filter((v) => v.from !== v.to);
  if (votes.length === 0) return null;
  const { who, title, day, to } = votes[0]!;
  if (votes.length === 1 && who === actor) {
    return {
      title: to === 'yes' ? msg('{user} vai a «{title}»', { user: who, title }) : to === 'no' ? msg('{user} non vai a «{title}»', { user: who, title })
        : msg('{user} retirou o seu voto en «{title}»', { user: who, title }),
      body: (lang) => `${name} · ${dayText(day)(lang)}`,
    };
  }
  const of = (a: VoteAnswer | null) => votes.filter((v) => v.to === a).map((v): Text => (lang) => `«${v.title}» (${dayText(v.day)(lang)})`);
  const [yes, no, none] = [of('yes'), of('no'), of(null)];
  return {
    title: who === actor ? msg('{user} votou en {n} quedadas de «{name}»', { user: actor, n: votes.length, name })
      : msg('{user} cambiou os votos de {who} en «{name}»', { user: actor, who, name }),
    body: sentences(
      yes.length > 0 && msg('Vai: {list}.', { list: listText(yes) }),
      no.length > 0 && msg('Non vai: {list}.', { list: listText(no) }),
      none.length > 0 && msg('Sen voto: {list}.', { list: listText(none) }),
    ),
  };
}

export const calendarActivity: ActivitySource = {
  // Regla 37: a quien bloqueó a quien actúa no se le avisa.
  info: `SELECT json_object('name', name, 'members', json((SELECT json_group_array(user_id) FROM calendar_members
           WHERE calendar_id = a.target_id AND user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = a.actor_id))))
         FROM calendars WHERE id = a.target_id`,
  digest: ({ targetId, actor, info, events }) => {
    const items: NotificationItem[] = [];
    const add = (kind: string, notice: { title: Text; body: Text } | null) => {
      if (notice) items.push(...info.members.map((userId: number) => ({ userId, kind, ...notice, url: calendarUrl(targetId) })));
    };
    const of = (verb: string) => events.filter((e) => e.verb === verb);
    const perPerson = (list: ActivityEvent[]) => Map.groupBy(list, (e) => e.data.who as string).values();
    const deleted = of('unproposed');
    const gone = new Set(deleted.map((e) => e.ref));
    for (const list of perPerson(of('marks'))) add('calendar_marks', marksNotice(list, actor.username, info.name));
    for (const list of perPerson(of('vote').filter((e) => !gone.has(e.ref)))) add('meetup_vote', votesNotice(list, actor.username, info.name));
    return [...items, ...groupDigest(CALENDAR, targetId, actor.username, info, events, deleted.map(({ data }) => {
      const { title, day } = data as MeetupData;
      return msg('{user} borrou a quedada «{title}» ({day}).', { user: actor.username, title: literal(title), day: dayText(day) });
    }))];
  },
};
