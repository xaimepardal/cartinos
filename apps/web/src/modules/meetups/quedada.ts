// Regla 32: un calendario de quedadas. Vistas: todos (ninguén ocupado), filtro por persoas (todas libres) e as miñas marcas.
import { addMonths, periodOf, periodRange, todayOf, type Day, type Period, type UserPublic } from '@colegas/shared';
import {
  availableForAll,
  countDay,
  freeForAll,
  indexMarks,
  MAX_MONTH,
  MIN_MONTH,
  monthGrid,
  type CalendarDetail,
  type CalendarListResponse,
  type CalendarSummary,
  type DayStatus,
  type MarkIndex,
  type Meetup,
} from '@colegas/shared/meetups';
import { iconSvg } from '../../core/lib/icons.ts';
import { pendingInviteItem } from '../../core/lib/invitations.ts';
import { $, api, confirmDialog, h, handleError, loadMe, monthLabel, monthName, shortDay, svg, toast, userAvatar } from '../../core/lib/ui.ts';
import { cardPeople, renderGroupCards } from '../../core/lib/group-cards.ts';
import { openInviteLink } from '../../core/lib/invite-link.ts';
import { allowInvite, closeMembers, setMembersTitle } from '../../core/lib/members.ts';
import { flagButton, flagPerson, initReports, openReport } from '../../core/lib/moderation.ts';
import { attachUserSearch } from '../../core/lib/user-search.ts';
import { dayLabel, weekdays } from './calendar.ts';
import { tr } from './i18n.ts';

type Mode = 'all' | 'filter' | 'mine';
type Brush = DayStatus | 'clear';

let id = 0;
let calendars: CalendarSummary[] = [];
const actorSelect = $<HTMLSelectElement>('#actor-select');
let me = 0;
/** De quen se marcan os días e votos: eu ou, para o admin da app que chega dende /usuario, ese membro (?como=). */
let actor = 0;
let cal: CalendarDetail;
let idx: MarkIndex = new Map();
let month: Period | undefined;
let mode: Mode = 'all';
const selected = new Set<number>();

const grid = $('#grid');
const dayDialog = $<HTMLDialogElement>('#day-dialog');
const radio = (name: string) => ($<HTMLInputElement>(`input[name=${name}]:checked`).value);
const nameOf = (userId: number) => cal.members.find((m) => m.user.id === userId)?.user.username ?? tr('alguén');
const isMember = (userId: number) => cal.members.some((m) => m.user.id === userId);
const names = (ids: number[]) => (ids.length ? ids.map(nameOf).join(', ') : '—');
const today = () => todayOf(new Date());

async function load(): Promise<void> {
  const wanted = month;
  const loaded = await api<CalendarDetail>('GET', `/calendars/${id}${month ? `?month=${month}` : ''}`);
  if (loaded.id !== id || month !== wanted) return; // Xa se escolleu outro calendario ou mes.
  cal = loaded;
  month = cal.month;
  idx = indexMarks(cal.marks);
  // Un admin da app que non é membro só pode corrixir os doutros.
  if (!isMember(actor)) actor = isMember(me) || !cal.members[0] ? me : cal.members[0].user.id;
  for (const s of selected) if (!cal.members.some((m) => m.user.id === s)) selected.delete(s);
  render();
}

const reload = () => load().catch(handleError);

function render(): void {
  // As quedadas do detalle inclúen todas as futuras, sexa cal sexa o mes.
  const next = cal.meetups.find((m) => m.day >= today());
  const summary: CalendarSummary = {
    id, name: cal.name, isAdmin: cal.isAdmin, members: cal.members.length, people: cardPeople(cal.members, me),
    nextMeetup: next ? { day: next.day, title: next.title } : null,
  };
  calendars = calendars.some((c) => c.id === id) ? calendars.map((c) => (c.id === id ? summary : c)) : [...calendars, summary];
  renderCards();
  renderActor();
  $('#leave').hidden = !isMember(me);
  $('#delete').hidden = !cal.isAdmin;
  allowInvite(cal.isAdmin);
  $('#report').hidden = cal.isAdmin;
  renderGrid();
  renderFilter();
  renderMeetups();
  renderMembers();
}

/** Só para o admin da app cando corrixe a outra persoa. */
function renderActor(): void {
  const other = actor !== me;
  $('#actor-bar').hidden = !other;
  $('#mine-label').textContent = other ? tr('Marcar os de {name}', { name: nameOf(actor) }) : tr('Marcar os meus');
  if (!other) return;
  actorSelect.replaceChildren(...cal.members.map((m) => h('option', { value: String(m.user.id) }, m.user.username)));
  actorSelect.value = String(actor);
}

actorSelect.addEventListener('change', () => {
  actor = Number(actorSelect.value);
  render();
});

// ---- Calendario ----

/** Clase de cor e descrición accesible dun día segundo a vista. */
function dayState(d: Day): { cls: string | null; text: string } {
  const all = cal.members.map((m) => m.user.id);
  if (mode === 'mine') {
    const s = idx.get(actor)?.get(d);
    return { cls: s ?? null, text: s === 'free' ? tr('libre') : s === 'busy' ? tr('ocupado') : tr('sen marcar') };
  }
  if (mode === 'filter' && selected.size === 1) {
    const [only] = selected;
    const s = idx.get(only!)?.get(d);
    return { cls: s ?? null, text: `${nameOf(only!)}: ${s === 'free' ? tr('libre') : s === 'busy' ? tr('ocupado') : tr('sen marcar')}` };
  }
  if (mode === 'filter') {
    const c = countDay(idx, selected.size ? [...selected] : all, d);
    return { cls: freeForAll(c) ? 'free' : c.busy > 0 ? 'busy' : null, text: tr('{free} libres, {busy} ocupados', { free: c.free, busy: c.busy }) };
  }
  const c = countDay(idx, all, d);
  return {
    cls: freeForAll(c) ? 'free' : availableForAll(c) ? 'ok' : 'busy',
    text: tr('{free} libres, {busy} ocupados, {unmarked} sen marcar', { free: c.free, busy: c.busy, unmarked: c.unmarked }),
  };
}

function renderGrid(): void {
  $('#month-label').textContent = monthLabel(cal.month);
  $<HTMLButtonElement>('#prev-month').disabled = cal.month <= MIN_MONTH;
  $<HTMLButtonElement>('#next-month').disabled = cal.month >= MAX_MONTH;
  const meetupDays = new Set(cal.meetups.map((m) => m.day));
  const t = today();
  const cells: HTMLElement[] = weekdays.map((w) => h('span', { class: 'cal-grid__weekday', 'aria-hidden': 'true' }, w.slice(0, 2)));
  for (const d of monthGrid(cal.month)) {
    const { cls, text } = dayState(d);
    const extra = meetupDays.has(d) ? tr(', hai quedada proposta') : '';
    const btn = h('button', { type: 'button', class: 'cal-day', 'aria-label': `${dayLabel(d)}: ${text}${extra}` }, String(Number(d.slice(8))));
    btn.classList.toggle('cal-day--other', !d.startsWith(cal.month));
    btn.classList.toggle('cal-day--past', d < t);
    btn.classList.toggle('cal-day--today', d === t);
    btn.classList.toggle('cal-day--meetup', meetupDays.has(d));
    // Os días pasados non levan cor: xa non se pode quedar.
    if (cls && d >= t) btn.classList.add(`cal-day--${cls}`);
    btn.addEventListener('click', () => (mode === 'mine' ? mark(d) : openDay(d)));
    cells.push(btn);
  }
  grid.replaceChildren(...cells);

  const swatch = (label: string, v: string) => {
    const s = h('span', null, label);
    s.style.setProperty('--swatch', `var(${v})`);
    return s;
  };
  const busySwatch = (label: string) => swatch(label, '--app-color-busy');
  const meetup = h('span', { class: 'cal-legend__meetup' }, tr('Quedada'));
  $('#legend').replaceChildren(...(mode === 'all'
    ? [swatch(tr('Todos libres'), '--md-sys-color-primary'), swatch(tr('Ninguén ocupado'), '--md-sys-color-primary-container'), busySwatch(tr('Alguén ocupado'))]
    : mode === 'filter' && selected.size !== 1
      ? [swatch(tr('Libres todas'), '--md-sys-color-primary'), busySwatch(tr('Alguén ocupado'))]
      : [swatch(tr('Libre'), '--md-sys-color-primary'), busySwatch(tr('Ocupado'))]), meetup);
}

async function mark(d: Day, brush = radio('brush') as Brush): Promise<void> {
  if (d < today()) return toast(tr('Non se poden marcar días pasados.'));
  const mine = idx.get(actor) ?? new Map<Day, DayStatus>();
  idx.set(actor, mine);
  const prev = mine.get(d);
  if (brush === 'clear') mine.delete(d);
  else mine.set(d, brush);
  renderGrid();
  try {
    await api('PUT', `/calendars/${id}/marks`, { days: [d], status: brush === 'clear' ? null : brush, userId: actor });
    cal.marks = [...cal.marks.filter((m) => !(m.userId === actor && m.day === d)), ...(brush === 'clear' ? [] : [{ userId: actor, day: d, status: brush }])];
  } catch (err) {
    if (prev) mine.set(d, prev);
    else mine.delete(d);
    renderGrid();
    handleError(err);
  }
}

function renderFilter(): void {
  $('#filter-bar').hidden = mode !== 'filter';
  $('#mine-bar').hidden = mode !== 'mine';
  const chip = (label: string, pressed: boolean, onClick: () => void, user?: UserPublic) => {
    const b = h('button', { type: 'button', class: `chip chip--action${user ? '' : ' chip--plain'}`, 'aria-pressed': String(pressed) }, user && userAvatar(user, 'avatar--xs'), label);
    b.addEventListener('click', onClick);
    return b;
  };
  $('#filter-chips').replaceChildren(
    chip(tr('Todas'), selected.size === 0, () => {
      selected.clear();
      renderFilter();
      renderGrid();
    }),
    ...cal.members.map((m) => chip(m.user.username, selected.has(m.user.id), () => {
      if (!selected.delete(m.user.id)) selected.add(m.user.id);
      renderFilter();
      renderGrid();
    }, m.user)),
  );
}

// ---- Día e quedadas ----

/** O meu estado nese día: calquera membro, admin ou non, márcase aquí ou en "Marcar os meus". */
function myDayRow(d: Day): HTMLElement {
  const current = idx.get(actor)?.get(d) ?? 'clear';
  const option = (value: Brush, label: string) => {
    const b = h('button', { type: 'button', class: 'btn btn--outlined', 'aria-pressed': String(current === value) }, label);
    b.addEventListener('click', async () => {
      await mark(d, value);
      renderDayBody(d);
    });
    return b;
  };
  const label = actor === me ? tr('O teu día') : tr('O día de {name}', { name: nameOf(actor) });
  return h('div', { class: 'stack' },
    h('p', { class: 'body-medium' }, h('strong', null, `${label}:`)),
    h('div', { class: 'vote-row', role: 'group', 'aria-label': label },
      option('free', tr('Libre')), option('busy', tr('Ocupado')), option('clear', tr('Sen marcar'))));
}

function renderDayBody(d: Day): void {
  const all = cal.members.map((m) => m.user.id);
  const by = (s: DayStatus | undefined) => all.filter((u) => idx.get(u)?.get(d) === s);
  const line = (label: string, ids: number[]) => h('p', { class: 'body-medium' }, h('strong', null, `${label} (${ids.length}): `), names(ids));
  const meetups = cal.meetups.filter((m) => m.day === d);
  $('#day-body').replaceChildren(
    ...(d >= today() ? [myDayRow(d)] : []),
    line(tr('Libres'), by('free')),
    line(tr('Ocupados'), by('busy')),
    line(tr('Sen marcar'), by(undefined)),
    ...(meetups.length ? [h('ul', { class: 'list' }, ...meetups.map(meetupItem))] : []),
  );
}

function openDay(d: Day): void {
  $('#day-title').textContent = dayLabel(d, true).replace(/^./, (c) => c.toUpperCase());
  renderDayBody(d);
  const future = d >= today() && isMember(me);
  $('#propose').hidden = !future;
  $('#propose-ok').hidden = !future;
  $<HTMLInputElement>('#meetup-title').value = '';
  dayDialog.returnValue = '';
  dayDialog.showModal();
  dayDialog.addEventListener('close', async () => {
    if (dayDialog.returnValue !== 'propose') return;
    try {
      await api<Meetup>('POST', `/calendars/${id}/meetups`, { day: d, title: $<HTMLInputElement>('#meetup-title').value.trim() });
      toast(tr('Quedada proposta'));
      await load();
    } catch (err) {
      handleError(err);
    }
  }, { once: true });
}

function meetupItem(m: Meetup): HTMLLIElement {
  const mine = m.yes.includes(actor) ? 'yes' : m.no.includes(actor) ? 'no' : null;
  const vote = (answer: 'yes' | 'no', label: string) => {
    const b = h('button', { type: 'button', class: 'btn btn--outlined', 'aria-pressed': String(mine === answer) }, `${label} (${m[answer].length})`);
    b.addEventListener('click', async () => {
      try {
        await api('PUT', `/calendars/${id}/meetups/${m.id}/vote`, { answer: mine === answer ? null : answer, userId: actor });
        await load();
        if (dayDialog.open) dayDialog.close();
      } catch (err) {
        handleError(err);
      }
    });
    return b;
  };
  const canDelete = cal.isAdmin || m.proposedBy === me;
  const del = canDelete ? h('button', { type: 'button', class: 'icon-button', 'aria-label': tr('Borrar a quedada {title}', { title: m.title }) }, svg(iconSvg('delete'))) : null;
  del?.addEventListener('click', async () => {
    if (!(await ask(tr('Borrar a quedada?'), tr('«{title}» do {day}. Bórranse tamén os votos.', { title: m.title, day: dayLabel(m.day) })))) return;
    try {
      await api('DELETE', `/calendars/${id}/meetups/${m.id}`);
      await load();
    } catch (err) {
      handleError(err);
    }
  });
  return h('li', { class: 'list-item entry' },
    h('span', { class: 'list-item__headline' }, m.title),
    h('span', { class: 'list-item__supporting' }, tr('{day} · propúxoa {name}', { day: dayLabel(m.day), name: nameOf(m.proposedBy) })),
    h('span', { class: 'list-item__supporting' }, tr('Si: {yes} · Non: {no}', { yes: names(m.yes), no: names(m.no) })),
    h('span', { class: 'entry__foot' },
      h('span', { class: 'vote-row' }, vote('yes', tr('Si')), vote('no', tr('Non'))),
      h('span', { class: 'list-item__actions' }, m.proposedBy === me || !isMember(me) ? null : flagButton({ type: 'meetup', id: m.id, name: m.title, person: cal.members.find((x) => x.user.id === m.proposedBy)?.user ?? null }), del)));
}

function renderMeetups(): void {
  const upcoming = cal.meetups.filter((m) => m.day >= today());
  $('#meetup-list').replaceChildren(...upcoming.map(meetupItem));
  $('#meetup-list').hidden = upcoming.length === 0;
  $('#meetups-summary').textContent = upcoming.length ? String(upcoming.length) : '';
  $('#meetups-empty').hidden = upcoming.length > 0;
}

// ---- Persoas ----

function renderMembers(): void {
  setMembersTitle(cal.members.length, cal.invited.length);
  $('#member-list').replaceChildren(...[...cal.members.map((m) => {
    const actions: HTMLElement[] = m.user.id === me || !isMember(me) ? [] : [flagPerson(m.user)];
    if (cal.isAdmin) {
      const toggle = h('button', { type: 'button', class: 'btn btn--text' }, m.isAdmin ? tr('Quitar admin') : tr('Facer admin'));
      toggle.addEventListener('click', () => act(() => api('PATCH', `/calendars/${id}/members/${m.user.id}`, { isAdmin: !m.isAdmin })));
      actions.push(toggle);
      if (m.user.id !== me) {
        const remove = h('button', { type: 'button', class: 'icon-button', 'aria-label': tr('Quitar a {user}', { user: m.user.username }) }, svg(iconSvg('personRemove')));
        remove.addEventListener('click', async () => {
          if (await ask(tr('Quitar a {user}?', { user: m.user.username }), tr('Bórranse as súas marcas e votos neste calendario.'))) {
            await act(() => api('DELETE', `/calendars/${id}/members/${m.user.id}`));
          }
        });
        actions.push(remove);
      }
    }
    return h('li', { class: 'list-item list-item--actions' },
      userAvatar(m.user, 'avatar--sm'),
      h('span', { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, m.user.username),
        m.isAdmin ? h('span', { class: 'list-item__supporting' }, tr('Administrador')) : null),
      h('span', { class: 'list-item__actions' }, ...actions));
  }), ...cal.invited.map((i) => pendingInviteItem(i, load))]);
}

async function act(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    await load();
  } catch (err) {
    handleError(err);
  }
}

function ask(title: string, body: string): Promise<boolean> {
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  return confirmDialog($<HTMLDialogElement>('#confirm-dialog'));
}

// ---- Eventos ----

for (const input of document.querySelectorAll<HTMLInputElement>('input[name=mode]')) {
  input.addEventListener('change', () => {
    mode = radio('mode') as Mode;
    renderFilter();
    renderGrid();
  });
}
$('#prev-month').addEventListener('click', () => ((month = addMonths(cal.month, -1)), reload()));
$('#next-month').addEventListener('click', () => ((month = addMonths(cal.month, 1)), reload()));

const monthDialog = $<HTMLDialogElement>('#month-dialog');
const yearSelect = $<HTMLSelectElement>('#year-select');
const [minYear, maxYear] = [MIN_MONTH, MAX_MONTH].map((p) => Number(p.slice(0, 4))) as [number, number];
yearSelect.replaceChildren(...Array.from({ length: maxYear - minYear + 1 }, (_, i) => h('option', null, String(minYear + i))));

function goTo(p: Period): void {
  monthDialog.close();
  month = p;
  void reload();
}

function renderMonths(): void {
  const year = yearSelect.value;
  const current = periodOf(new Date());
  $<HTMLButtonElement>('#prev-year').disabled = Number(year) <= minYear;
  $<HTMLButtonElement>('#next-year').disabled = Number(year) >= maxYear;
  $('#month-grid').replaceChildren(...periodRange(`${year}-01`, `${year}-12`).map((p) => {
    const b = h('button', { type: 'button', class: 'month-grid__month', 'aria-label': monthLabel(p), 'aria-pressed': String(p === cal.month) }, monthName(p).slice(0, 3));
    b.classList.toggle('month-grid__month--current', p === current);
    b.addEventListener('click', () => goTo(p));
    return b;
  }));
}

const shiftYear = (n: number) => {
  yearSelect.value = String(Number(yearSelect.value) + n);
  renderMonths();
};
$('#month-open').addEventListener('click', () => {
  yearSelect.value = cal.month.slice(0, 4);
  renderMonths();
  monthDialog.showModal();
});
yearSelect.addEventListener('change', renderMonths);
$('#prev-year').addEventListener('click', () => shiftYear(-1));
$('#next-year').addEventListener('click', () => shiftYear(1));
$('#this-month').addEventListener('click', () => goTo(periodOf(new Date())));

async function rename(): Promise<void> {
  const input = $<HTMLInputElement>('#rename-input');
  input.value = cal.name;
  if (!(await confirmDialog($<HTMLDialogElement>('#rename-dialog')))) return;
  await act(() => api('PATCH', `/calendars/${id}`, { name: input.value.trim() }));
}

$('#leave').addEventListener('click', async () => {
  if (!(await ask(tr('Saír do calendario?'), tr('Bórranse as túas marcas e votos. Se es a última persoa, bórrase o calendario.')))) return;
  try {
    await api('DELETE', `/calendars/${id}/members/${me}`);
    location.href = '/quedadas';
  } catch (err) {
    handleError(err);
  }
});

$('#report').addEventListener('click', () => openReport({ type: 'calendar', id, name: cal.name, person: null }));
initReports();

$('#delete').addEventListener('click', async () => {
  if (!(await ask(tr('Borrar o calendario?'), tr('Bórranse para todos as marcas e as quedadas. Non se pode desfacer.')))) return;
  try {
    await api('DELETE', `/calendars/${id}`);
    location.href = '/quedadas';
  } catch (err) {
    handleError(err);
  }
});

attachUserSearch({
  input: $<HTMLInputElement>('#search'),
  results: $('#search-results'),
  action: tr('Enviar invitación'),
  exclude: () => new Set([...cal.members, ...cal.invited].map((m) => m.user.id)),
  onPick: (u) => void act(async () => {
    await api('POST', `/calendars/${id}/members`, { username: u.username });
    toast(tr('Invitación enviada a {user}', { user: u.username }));
  }),
});

$('#invite-link').addEventListener('click', () => openInviteLink({ type: 'calendar', id, name: cal.name }));

// ---- Varios calendarios: o primeiro por defecto, tarxetas e crear ----

async function loadList(): Promise<void> {
  calendars = (await api<CalendarListResponse>('GET', '/calendars')).calendars;
}

function renderCards(): void {
  renderGroupCards(calendars.map((c) => ({
    id: c.id, name: c.name, people: c.people, members: c.members, canRename: c.isAdmin,
    line: c.nextMeetup ? `${shortDay(c.nextMeetup.day)} · ${c.nextMeetup.title}` : tr('Sen quedadas'),
  })), id, (calendarId) => void show(calendarId).catch(handleError), () => void rename());
}

/** Cambia de calendario (mes en curso e sen filtro). */
async function show(calendarId: number, as = me): Promise<void> {
  id = calendarId;
  closeMembers();
  renderCards();
  month = undefined;
  actor = as;
  selected.clear();
  history.replaceState(null, '', `/quedadas?id=${id}${as === me ? '' : `&como=${as}`}`);
  await load();
}

const createDialog = $<HTMLDialogElement>('#create-dialog');
for (const btn of document.querySelectorAll('.new-calendar')) {
  btn.addEventListener('click', async () => {
    const input = $<HTMLInputElement>('#create-name');
    input.value = '';
    if (!(await confirmDialog(createDialog)) || !input.value.trim()) return;
    try {
      const created = await api<CalendarDetail>('POST', '/calendars', { name: input.value.trim() });
      await loadList();
      $('#empty').hidden = true;
      await show(created.id);
      $('#calendar').hidden = false;
    } catch (err) {
      handleError(err);
    }
  });
}

async function init(): Promise<void> {
  try {
    const [m] = await Promise.all([loadMe(), loadList()]);
    me = m.user.id;
    const appAdmin = m.isAdmin;
    const params = new URLSearchParams(location.search);
    const wanted = Number(params.get('id'));
    // O admin da app abre calquera calendario.
    if (wanted > 0 && (appAdmin || calendars.some((c) => c.id === wanted))) await show(wanted, (appAdmin && Number(params.get('como'))) || me);
    else if (calendars[0]) await show(calendars[0].id);
    else {
      $('#empty').hidden = false;
      return;
    }
    $('#calendar').hidden = false;
  } catch (err) {
    handleError(err);
  } finally {
    $('#loading').hidden = true;
  }
}

void init();

// Enter nun campo dun diálogo fai a acción principal (en method=dialog o primeiro botón, Cancelar, gañaría).
for (const [dialogId, value] of [['create-dialog', 'confirm'], ['rename-dialog', 'confirm'], ['day-dialog', 'propose']] as const) {
  const dialog = $<HTMLDialogElement>(`#${dialogId}`);
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    dialog.close(value);
  });
}
