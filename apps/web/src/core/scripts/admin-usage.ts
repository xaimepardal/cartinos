// Regla 41: pestaña Uso de /admin y de la ficha de cada usuario (UsagePanel.astro).
import { todayOf, type Day, type UsageAction, type UsageEvent, type UsageEventsResponse, type UsageReport, type UserUsageReport } from '@colegas/shared';
import { linkRow, line } from '../lib/admin-user.ts';
import { adminApi } from '../lib/admin.ts';
import { lang } from '../lib/lang.ts';
import { $, dayMonth, formatDecimal, h, handleError, monthLabel, userAvatar } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

const dayText = (d: Day) => dayMonth(Number(d.slice(8)), Number(d.slice(5, 7)));
const num = (n: number | null) => (n === null ? '–' : formatDecimal(n));
const percent = (part: number, total: number) => `${total === 0 ? 0 : Math.round((part / total) * 100)} %`;

type Cell = string | Node;
function table(selector: string, head: string[], rows: { cells: Cell[]; bad?: boolean }[]): void {
  $(selector).replaceChildren(rows.length === 0 ? h('p', { class: 'body-medium' }, tr('Aínda non hai datos.')) : h('table', { class: 'usage-table' },
    h('thead', null, h('tr', null, ...head.map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', null, ...rows.map(({ cells: [first, ...rest], bad }) =>
      h('tr', { class: bad ? 'usage-table__bad' : '' }, h('th', { scope: 'row' }, first), ...rest.map((c) => h('td', null, c)))))));
}

const stats = (items: [string, string][]) => $('#usage-stats').replaceChildren(...items.map(([label, value]) => h('div', null, h('dt', null, label), h('dd', null, value))));

const used = (a: UsageAction) => (a.opened ?? 0) + a.done + a.undone + a.errors.length > 0;
/** Falla o, empezada más de una vez, se deja a medias la mayoría. */
const stuck = (a: UsageAction) => a.errors.length > 0 || (a.opened !== null && a.opened > 1 && a.done < a.opened / 2);
const errorCount = (a: UsageAction) => a.errors.reduce((n, e) => n + e.n, 0);

function renderCommon(r: UsageReport | UserUsageReport, forUser: boolean): void {
  const actions = r.actions.filter(used).sort((a, b) => Number(stuck(b)) - Number(stuck(a)) || b.done - a.done);
  table('#usage-actions', [tr('Acción'), ...(forUser ? [] : [tr('Persoas')]), tr('Empezan'), tr('Acaban'), tr('Desfán'), tr('Erros')], actions.map((a) => ({
    bad: stuck(a),
    cells: [
      h('span', null, a.label, ...a.errors.slice(0, 3).map((e) => h('small', null, `${e.code} × ${e.n}`))),
      ...(forUser ? [] : [num(a.people)]), num(a.opened), num(a.done), num(a.undone), num(errorCount(a)),
    ],
  })));
  const unused = [...r.actions.filter((a) => !used(a)).map((a) => a.label), ...r.screens.filter((s) => s.n === 0).map((s) => tr('Pantalla «{name}»', { name: s.label }))];
  $('#usage-unused').textContent = unused.length > 0 ? unused.join(' · ') : tr('Úsase todo.');
  const people = (n: number) => (forUser ? [] : [num(n)]);
  const peopleHead = forUser ? [] : [tr('Persoas')];
  table('#usage-screens', [tr('Pantalla'), ...peopleHead, tr('Visitas')],
    r.screens.filter((s) => s.n > 0).sort((a, b) => b.n - a.n).map((s) => ({ cells: [s.label, ...people(s.people), num(s.n)] })));
  table('#usage-issues', [tr('Fallo'), tr('Pantalla'), ...peopleHead, tr('Veces')], r.issues.map((i) => ({ cells: [i.label, i.screen ?? '–', ...people(i.people), num(i.n)] })));
}

/** Columnas por día; el valor de la señalada se lee encima y todos están en la tabla. */
function renderDaily(daily: UsageReport['daily']): void {
  const max = Math.max(1, ...daily.map((d) => d.n));
  const last = daily.at(-1)!;
  const readout = h('p', { class: 'body-medium', 'aria-hidden': 'true' });
  const show = (d: { day: Day; n: number }) => readout.replaceChildren(h('strong', null, num(d.n)), ` · ${dayText(d.day)}`);
  const bars = h('div', { class: 'usage-bars', role: 'img', 'aria-label': tr('Persoas activas cada día, como moito {max}', { max }) });
  for (const d of daily) {
    const bar = h('span', { class: 'usage-bars__slot' }, h('span', { class: 'usage-bars__bar' }));
    bar.style.setProperty('--share', String(d.n / max));
    bar.addEventListener('pointerenter', () => show(d));
    bars.append(bar);
  }
  bars.addEventListener('pointerleave', () => show(last));
  show(last);
  const values = h('div', { id: 'usage-daily-table', class: 'usage-scroll' });
  $('#usage-daily').replaceChildren(readout, bars, h('div', { class: 'usage-bars__axis' }, h('span', null, dayText(daily[0]!.day)), h('span', null, dayText(last.day))),
    h('details', null, h('summary', null, tr('Ver a táboa')), values));
  table('#usage-daily-table', [tr('Día'), tr('Persoas')], [...daily].reverse().map((d) => ({ cells: [dayText(d.day), num(d.n)] })));
}

function renderFunnels(funnels: UsageReport['funnels']): void {
  $('#usage-funnels').replaceChildren(...funnels.map((f) => {
    const max = Math.max(1, ...f.steps.map((s) => s.n));
    return h('div', { class: 'usage-funnel' }, h('h4', { class: 'list-item__headline' }, f.label), ...f.steps.map((s, i) => {
      const fill = h('span', { class: 'spend-bar__fill' });
      fill.style.setProperty('--spend', String(s.n / max));
      return h('div', null,
        h('span', { class: 'usage-funnel__label' }, h('span', null, s.label), h('span', null, i === 0 ? num(s.n) : `${num(s.n)} · ${percent(s.n, f.steps[0]!.n)}`)),
        h('span', { class: 'spend-bar spend-bar--wide usage-funnel__bar' }, fill));
    }));
  }));
}

function renderCohorts(cohorts: UsageReport['cohorts']): void {
  const width = Math.max(0, ...cohorts.map((c) => c.weeks.length));
  table('#usage-cohorts', [tr('Semana do'), tr('Altas'), ...Array.from({ length: width - 1 }, (_, i) => `+${i + 1}`)], cohorts.map((c) => ({
    cells: [dayText(c.week), num(c.size), ...c.weeks.slice(1).map((n) => {
      const cell = h('span', { class: 'usage-heat', title: tr('{n} de {size}', { n, size: c.size }) }, percent(n, c.size));
      cell.style.setProperty('--share', String(n / c.size));
      return cell;
    })],
  })));
}

function renderReport(r: UsageReport): void {
  stats([[tr('Hoxe'), num(r.active.today)], [tr('7 días'), num(r.active.week)], [tr('30 días'), num(r.active.month)]]);
  renderDaily(r.daily);
  renderFunnels(r.funnels);
  renderCohorts(r.cohorts);
  renderCommon(r, false);
  table('#usage-idle', [tr('Que'), tr('Cantos'), tr('De')], r.idle.map((i) => ({ cells: [i.label, num(i.n), num(i.total)] })));
  table('#usage-devices', ['', tr('Persoas')], [
    [tr('App de Android'), r.devices.apk], [tr('Web instalada'), r.devices.installed], [tr('Navegador'), r.devices.browser],
    [tr('Tema claro'), r.themes.light], [tr('Tema escuro'), r.themes.dark],
    ['Galego', r.langs.gl], ['Español', r.langs.es], ['English', r.langs.en],
  ].map(([label, n]) => ({ cells: [label as string, num(n as number)] })));
  $('#usage-people').replaceChildren(...r.people.map((p) => linkRow(`/usuario?id=${p.user.id}#uso`, userAvatar(p.user, 'avatar--sm'), p.user.username, [], [
    line(p.off ? tr('Rexistro apagado') : p.lastDay === null ? tr('Sen actividade')
      : tr('{days} días activos · {done} accións · {errors} erros · último, {last}', { days: p.activeDays, done: num(p.done), errors: num(p.errors), last: dayText(p.lastDay) })),
  ])));
  table('#usage-months', [tr('Mes'), tr('Persoas'), tr('Accións'), tr('Erros')], [...r.months].reverse().map((m) => ({ cells: [monthLabel(m.month), num(m.people), num(m.done), num(m.errors)] })));
}

/** Botones de período; al volver a cargar se mantiene lo que había. */
function initPeriod(load: (days: number) => Promise<void>): void {
  const buttons = [...$('#usage-days').querySelectorAll('button')];
  let latest = 0;
  async function select(days: number): Promise<void> {
    const request = ++latest;
    for (const b of buttons) b.setAttribute('aria-pressed', String(Number(b.dataset['days']) === days));
    $('#usage-report').classList.add('usage-stale');
    try {
      await load(days);
      $('#usage-report').hidden = false;
    } catch (err) {
      handleError(err);
    }
    if (request !== latest) return;
    $('#usage-report').classList.remove('usage-stale');
    $('#usage-loading').hidden = true;
  }
  for (const b of buttons) b.addEventListener('click', () => void select(Number(b.dataset['days'])));
  void select(30);
}

export const initUsage = (): void => initPeriod(async (days) => renderReport(await adminApi<UsageReport>('GET', `/usage?days=${days}`)));

// ---- Ficha ----

let started = false;

export function initUserUsage(id: number): void {
  if (started) return;
  started = true;
  initPeriod(async (days) => {
    const r = await adminApi<UserUsageReport>('GET', `/users/${id}/usage?days=${days}`);
    $('#usage-off').hidden = !r.off;
    stats([
      [tr('Días activos'), num(r.activeDays)], [tr('Accións'), num(r.actions.reduce((n, a) => n + a.done, 0))], [tr('Erros'), num(r.actions.reduce((n, a) => n + errorCount(a), 0))],
    ]);
    renderCommon(r, true);
  });

  const TIME = new Intl.DateTimeFormat(lang, { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const more = $<HTMLButtonElement>('#usage-more');
  let count = 0;
  let day: Day | null = null;
  let list: HTMLElement;
  function add(e: UsageEvent): void {
    const date = new Date(e.at);
    const today = todayOf(date);
    if (today !== day) {
      day = today;
      list = h('ol', { class: 'usage-events' });
      $('#usage-events').append(h('h4', { class: 'section-title' }, `${dayText(today)}, ${today.slice(0, 4)}`), list);
    }
    list.append(h('li', { class: e.error ? 'usage-events__error' : '' }, h('time', { datetime: e.at }, TIME.format(date)), h('span', null, e.label)));
  }
  async function loadEvents(): Promise<void> {
    more.disabled = true;
    try {
      const { events, hasMore } = await adminApi<UsageEventsResponse>('GET', `/users/${id}/usage/events?skip=${count}`);
      events.forEach(add);
      count += events.length;
      if (count === 0) $('#usage-events').replaceChildren(h('p', { class: 'body-medium' }, tr('Aínda non hai datos.')));
      more.hidden = !hasMore;
    } catch (err) {
      handleError(err);
    } finally {
      more.disabled = false;
    }
  }
  more.addEventListener('click', () => void loadEvents());
  void loadEvents();
}
