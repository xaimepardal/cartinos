// Regla 41: uso de la app. Qué hizo cada usuario y cuándo; nunca textos, importes, ids ni a quién buscó.
// Las rutas de la API se cuentan solas (usageHits); lo que solo ve el navegador llega por POST /api/usage.
import {
  addDays, daysBetween, isLang, todayOf, USAGE_PERIODS, weekdayIndex,
  type Day, type Lang, type Text, type UsageAction, type UsageEventsResponse, type UsageIssue, type UsageReport, type UserUsageReport,
} from '@colegas/shared';
import { userNotFound } from './admin.ts';
import { requireAdmin, type Ctx } from './context.ts';
import { all, first, stmt, type Db, type Stmt } from './d1.ts';
import { HttpError, readJson, type Reply, type Router } from './http.ts';
import { msg } from './i18n.ts';
import { toUserPublic } from './model.ts';
import type { Registry, UsageActionSpec, UsageSpec } from './module.ts';

const CORE: UsageSpec = {
  screens: {
    '/': msg('Inicio'),
    '/notificaciones': msg('Avisos'),
    '/perfil': msg('Perfil'),
    '/convite': msg('Ligazón de invitación'),
    '/perfil/avisos': msg('Configurar notificacións'),
  },
  actions: {
    code: { label: msg('Pedir o código de acceso'), done: ['POST /api/auth/email/start'] },
    enter: { label: msg('Entrar co código ou a ligazón'), open: 'POST /api/auth/email/start', done: ['POST /api/auth/email/verify'] },
    // Se abre al validar el email sin tener cuenta (email-login.ts).
    register: { label: msg('Completar o rexistro'), done: ['POST /api/auth/register'] },
    passkey: { label: msg('Entrar cunha passkey'), open: 'POST /api/auth/passkey/options', done: ['POST /api/auth/passkey/login'] },
    passkey_add: { label: msg('Crear unha passkey'), open: 'POST /api/me/passkeys/options', done: ['POST /api/me/passkeys'], undo: ['DELETE /api/me/passkeys/:id'] },
    // `done` y `fail` llegan del navegador: la suscripción se reenvía sola al abrir el perfil.
    push: { label: msg('Activar os avisos push'), open: '/#push-prompt', done: [], undo: ['DELETE /api/push/subscriptions'] },
    // Sin resultado cuenta como error (users.ts).
    search: { label: msg('Buscar unha persoa'), done: ['GET /api/users'] },
    accept: { label: msg('Aceptar unha invitación'), done: ['POST /api/invitations/:id/accept'] },
    reject: { label: msg('Rexeitar ou cancelar unha invitación'), done: ['DELETE /api/invitations/:id'] },
    invite_link: { label: msg('Crear unha ligazón para invitar'), done: ['POST /api/invite-links'], undo: ['DELETE /api/invite-links'] },
    invite_open: { label: msg('Abrir unha ligazón de invitación'), done: ['POST /api/invite-links/open'] },
    topics: { label: msg('Escoller que avisos recibe'), done: ['PUT /api/me/notification-settings'] },
    photo: { label: msg('Poñer foto'), done: ['PUT /api/me/avatar'], undo: ['DELETE /api/me/avatar'] },
    email: { label: msg('Cambiar o email'), open: 'POST /api/me/email/start', done: ['POST /api/me/email/verify'] },
    block: { label: msg('Bloquear a alguén'), done: ['POST /api/blocks'], undo: ['DELETE /api/blocks/:userId'] },
    release: { label: msg('Ver as novidades'), open: '/#release-dialog', done: ['POST /api/me/release'] },
    report: { label: msg('Denunciar'), done: ['POST /api/reports'] },
  },
  idle: [{
    label: msg('Invitacións sen responder dende hai máis de 7 días'),
    sql: 'SELECT count(*) AS total, count(*) FILTER (WHERE created_at < ?2) AS n FROM invitations WHERE ?1 = ?1',
  }],
};
/** Acciones que se hacen sin sesión: no se sabe de quién son. */
const ANONYMOUS = ['code', 'enter', 'register', 'passkey', 'invite_open'];
const OTHER = 'other';
const PUSH_RESULTS = ['denied', 'dismissed', 'unconfigured'];

/** Algo que pasó, hace `ago` ms: el primer nombre es el que sale en la ficha; en los totales cuentan todos. */
export type UsageHit = { names: string[]; ago?: number };
export type UsageTracker = { byRoute: Map<string, string[]>; byClient: Map<string, string[]> };

export const usageSpecs = (modules: Registry): UsageSpec[] => [CORE, ...modules.list.flatMap((m) => m.usage ?? [])];
const actionsOf = (modules: Registry): Record<string, UsageActionSpec> => Object.assign({}, ...usageSpecs(modules).map((s) => s.actions));
const screensOf = (modules: Registry): Record<string, Text> => Object.assign({}, ...usageSpecs(modules).map((s) => s.screens));

/** Qué se apunta con cada ruta de la API y con cada evento que se le admite al navegador. */
export function usageTracker(modules: Registry): UsageTracker {
  const byRoute = new Map<string, string[]>();
  const byClient = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, name: string) => map.set(key, [...map.get(key) ?? [], name]);
  for (const path of Object.keys(screensOf(modules))) for (const kind of ['view', 'js', 'slow']) add(byClient, `${kind}:${path}`, `${kind}:${path}`);
  for (const [id, { open, done, undo = [] }] of Object.entries(actionsOf(modules))) {
    if (open?.includes('#')) add(byClient, `open:${open}`, `open:${id}`);
    else if (open?.startsWith('/')) add(byClient, `view:${open}`, `open:${id}`);
    else if (open) add(byRoute, open, `open:${id}`);
    for (const route of done) add(byRoute, route, `done:${id}`);
    for (const route of undo) add(byRoute, route, `undo:${id}`);
  }
  add(byClient, 'push:enabled', 'done:push');
  for (const r of PUSH_RESULTS) add(byClient, `push:${r}`, `fail:push:${r}`);
  for (const name of ['offline', 'network', 'mode:apk', 'mode:installed', 'mode:browser', 'theme:light', 'theme:dark']) add(byClient, name, name);
  return { byRoute, byClient };
}

/** Lo que se apunta de una petición ya respondida. Las rutas del panel no cuentan. */
export function usageHits({ byRoute }: UsageTracker, ctx: Ctx, key: string, reply: Reply): UsageHit[] {
  if (key.includes(' /api/admin/')) return [];
  const names = byRoute.get(key) ?? [];
  if ((reply.status ?? 200) < 400) return [...names.length > 0 ? [{ names }] : [], ...ctx.usage];
  const code = (reply.json as { error?: { code?: string } } | undefined)?.error?.code ?? 'internal';
  // Sin sesión no se escribe por cada petición rechazada por el límite.
  if (!ctx.user && (names.length === 0 || code === 'rate_limited')) return [];
  const failed = names.filter((n) => !n.startsWith('open:')).map((n) => `fail:${n.split(':')[1]}:${code}`);
  if (failed.length > 0) return [{ names: failed }];
  return ctx.req.method === 'GET' || ctx.req.method === 'HEAD' ? [] : [{ names: [`fail:${OTHER}:${code}`] }];
}

/** No son algo que hizo: solo van a los totales. */
const TRAIT = /^(mode|theme):/;

export async function countUsage({ db, now, user }: Pick<Ctx, 'db' | 'now' | 'user'>, hits: UsageHit[]): Promise<void> {
  const t = now().getTime();
  const totals = new Map<string, { day: Day; name: string; n: number }>();
  const events: { at: string; name: string }[] = [];
  for (const { names, ago = 0 } of hits) {
    const date = new Date(t - ago);
    const day = todayOf(date);
    for (const name of names) {
      const total = totals.get(`${day} ${name}`) ?? { day, name, n: 0 };
      total.n++;
      totals.set(`${day} ${name}`, total);
    }
    if (user && !TRAIT.test(names[0]!)) events.push({ at: date.toISOString(), name: names[0]! });
  }
  // En la misma sentencia: puede que lo haya desactivado o eliminado la cuenta en esta petición.
  const tracked = '(?1 = 0 OR EXISTS (SELECT 1 FROM users WHERE id = ?1 AND usage_off = 0 AND deleted_at IS NULL))';
  await db.batch([
    stmt(db, `INSERT INTO usage_days (day, user_id, name, n) SELECT j.value ->> '$.day', ?1, j.value ->> '$.name', j.value ->> '$.n' FROM json_each(?2) j
              WHERE ${tracked} ON CONFLICT (day, user_id, name) DO UPDATE SET n = n + excluded.n`, user?.id ?? 0, JSON.stringify([...totals.values()])),
    ...events.length === 0 ? [] : [
      stmt(db, `INSERT INTO usage_events (user_id, at, name) SELECT ?1, j.value ->> '$.at', j.value ->> '$.name' FROM json_each(?2) j WHERE ${tracked}`,
        user!.id, JSON.stringify(events)),
    ],
  ]);
}

/**
 * Pasa a los totales los días desde el último ya contado y el anterior: un evento puede llegar con un día de retraso. Nunca baja lo contado,
 * aunque alguien borre lo suyo después.
 */
export function usageTotals(db: Db): Stmt {
  const since = "day >= date(coalesce((SELECT max(day) FROM usage_totals), '2000-01-02'), '-1 day')";
  return stmt(db, `INSERT INTO usage_totals (day, name, n, people)
    SELECT day, name, sum(n), count(DISTINCT nullif(user_id, 0)) FROM usage_days WHERE ${since} GROUP BY day, name
    UNION ALL SELECT day, 'active', sum(n), count(DISTINCT user_id) FROM usage_days WHERE ${since} AND user_id != 0 GROUP BY day
    ON CONFLICT (day, name) DO UPDATE SET n = max(n, excluded.n), people = max(people, excluded.people)`);
}

export async function forgetUsage(db: Db, userId: number): Promise<void> {
  await db.batch(['usage_events', 'usage_days'].map((t) => stmt(db, `DELETE FROM ${t} WHERE user_id = ?`, userId)));
}

// ---- Informes ----

type NameRow = { name: string; n: number; people: number };
const COUNTS = 'SELECT name, sum(n) AS n, count(DISTINCT nullif(user_id, 0)) AS people FROM usage_days';

function summarize(ctx: Ctx, rows: NameRow[]): { actions: UsageAction[]; screens: UsageReport['screens']; issues: UsageIssue[] } {
  const { modules, lang } = ctx;
  const byName = new Map(rows.map((r) => [r.name, r]));
  const n = (name: string) => byName.get(name)?.n ?? 0;
  const screens = Object.entries(screensOf(modules)).map(([path, label]) => ({
    path, label: label(lang), people: byName.get(`view:${path}`)?.people ?? 0, n: n(`view:${path}`),
  }));
  const errors = new Map<string, UsageAction['errors']>();
  for (const r of rows) {
    const [kind, id, code] = r.name.split(':');
    if (kind === 'fail') errors.set(id!, [...errors.get(id!) ?? [], { code: code!, n: r.n }]);
  }
  const action = (id: string, label: Text, opened: number | null): UsageAction => ({
    id, label: label(lang), people: ANONYMOUS.includes(id) ? null : byName.get(`done:${id}`)?.people ?? 0,
    opened, done: n(`done:${id}`), undone: n(`undo:${id}`), errors: (errors.get(id) ?? []).sort((a, b) => b.n - a.n),
  });
  const actions = Object.entries(actionsOf(modules)).map(([id, a]) => action(id, a.label, a.open || id === 'register' ? n(`open:${id}`) : null));
  if (errors.has(OTHER)) actions.push(action(OTHER, msg('Outras accións'), null));
  const issues = rows.flatMap((r): UsageIssue[] => {
    const [kind, path] = r.name.split(':') as [string, string?];
    const label = ISSUES[kind];
    return label ? [{ label: label(lang), screen: screens.find((s) => s.path === path)?.label ?? null, people: r.people, n: r.n }] : [];
  });
  return { actions, screens, issues: issues.sort((a, b) => b.n - a.n) };
}

const ISSUES: Record<string, Text> = {
  js: msg('Erro na páxina'), slow: msg('Resposta lenta (máis de 3 s)'), network: msg('Fallo de conexión'), offline: msg('Quedou sen internet'),
};

function readDays(ctx: Ctx): number {
  const days = Number(ctx.url.searchParams.get('days') ?? 30);
  if (!(USAGE_PERIODS as readonly number[]).includes(days)) throw new HttpError(400, 'invalid_value', msg('Período non válido.'), 'days');
  return days;
}

const COHORTS = 8;
const monday = (d: Day): Day => addDays(d, -weekdayIndex(d));

type UserRow = {
  id: number; username: string; avatar_updated_at: string | null; created_at: string; deleted_at: string | null; disabled_at: string | null; usage_off: number; lang: Lang | null;
};
type ActivityRow = { user_id: number; day: Day; done: number; errors: number };
type MonthRow = { month: string; people: number; days: number; done: number; errors: number };
type DeviceRow = { user_id: number; apk: number; installed: number; browser: number; dark: number; light: number };

async function report(ctx: Ctx, days: number): Promise<UsageReport> {
  const { db, modules, lang } = ctx;
  const today = todayOf(ctx.now());
  const from = addDays(today, 1 - days);
  const cohortsFrom = addDays(monday(today), -7 * (COHORTS - 1));
  // El mes de «activas» son siempre 30 días.
  const since = [from, cohortsFrom, addDays(today, -29)].sort()[0]!;
  const idle = usageSpecs(modules).flatMap((s) => s.idle ?? []);
  const results = await db.batch([
    stmt(db, `${COUNTS} WHERE day >= ? GROUP BY name`, from),
    stmt(db, `SELECT user_id, day, sum(CASE WHEN name LIKE 'done:%' THEN n ELSE 0 END) AS done, sum(CASE WHEN name LIKE 'fail:%' THEN n ELSE 0 END) AS errors
              FROM usage_days WHERE day >= ? AND user_id != 0 GROUP BY user_id, day`, since),
    stmt(db, `SELECT user_id, max(name = 'mode:apk') AS apk, max(name = 'mode:installed') AS installed, max(name = 'mode:browser') AS browser,
                max(name = 'theme:dark') AS dark, max(name = 'theme:light') AS light
              FROM usage_days WHERE day >= ? AND user_id != 0 GROUP BY user_id`, from),
    stmt(db, `SELECT id, username, avatar_updated_at, created_at, deleted_at, disabled_at, usage_off, coalesce(locale, locale_seen) AS lang FROM users ORDER BY username`),
    stmt(db, `SELECT substr(day, 1, 7) AS month, sum(CASE WHEN name = 'active' THEN people ELSE 0 END) AS people, count(DISTINCT day) AS days,
                sum(CASE WHEN name LIKE 'done:%' THEN n ELSE 0 END) AS done, sum(CASE WHEN name LIKE 'fail:%' THEN n ELSE 0 END) AS errors
              FROM usage_totals GROUP BY month ORDER BY month`),
    ...idle.map((i) => stmt(db, i.sql, addDays(today, -30), addDays(today, -7))),
  ]);
  const [names, activity, devices, users, months, ...idleRows] = results.map((r) => r.results) as [NameRow[], ActivityRow[], DeviceRow[], UserRow[], MonthRow[], ...{ n: number; total: number }[][]];

  const activeDays = new Map<number, ActivityRow[]>();
  for (const a of activity) activeDays.set(a.user_id, [...activeDays.get(a.user_id) ?? [], a]);
  const of = (u: UserRow) => activeDays.get(u.id) ?? [];
  const inPeriod = (u: UserRow) => of(u).filter((a) => a.day >= from);
  const perDay = new Map<Day, number>();
  for (const a of activity) perDay.set(a.day, (perDay.get(a.day) ?? 0) + 1);
  const activeSince = (day: Day) => new Set(activity.filter((a) => a.day >= day).map((a) => a.user_id)).size;
  const joined = (u: UserRow) => todayOf(new Date(u.created_at));
  // Quien lo desactivó no tiene datos: contarlo parecería que no volvió.
  const measured = users.filter((u) => u.usage_off === 0);

  const { actions, screens, issues } = summarize(ctx, names);
  const action = (id: string) => actions.find((a) => a.id === id)!;
  const newcomers = measured.filter((u) => joined(u) >= from);
  const cohorts = Array.from({ length: COHORTS }, (_, i): UsageReport['cohorts'][number] => {
    const week = addDays(cohortsFrom, 7 * i);
    const members = measured.filter((u) => monday(joined(u)) === week);
    const weeks = Array.from({ length: COHORTS - i }, (_, w) =>
      members.filter((u) => (w === 0 ? true : of(u).some((a) => monday(a.day) === addDays(week, 7 * w)))).length);
    return { week, size: members.length, weeks };
  }).filter((c) => c.size > 0);

  return {
    days, actions, screens, issues, cohorts,
    daily: Array.from({ length: days }, (_, i) => {
      const day = addDays(from, i);
      return { day, n: perDay.get(day) ?? 0 };
    }),
    active: { today: activeSince(today), week: activeSince(addDays(today, -6)), month: activeSince(addDays(today, -29)) },
    funnels: [
      {
        label: msg('Entrar co email')(lang),
        steps: [
          { label: msg('Piden o código')(lang), n: action('code').done },
          { label: msg('Escríbeno ben ou abren a ligazón')(lang), n: action('enter').done },
        ],
      },
      {
        label: msg('Contas novas')(lang),
        steps: [
          { label: msg('Crean a conta')(lang), n: newcomers.length },
          { label: msg('Fan algo')(lang), n: newcomers.filter((u) => of(u).some((a) => a.done > 0)).length },
          { label: msg('Volven outro día')(lang), n: newcomers.filter((u) => of(u).some((a) => daysBetween(joined(u), a.day) > 0)).length },
        ],
      },
    ],
    // Cada persona, una vez: la app de Android también abre páginas como web instalada.
    devices: {
      apk: devices.filter((d) => d.apk).length,
      installed: devices.filter((d) => !d.apk && d.installed).length,
      browser: devices.filter((d) => !d.apk && !d.installed && d.browser).length,
    },
    themes: { light: devices.filter((d) => d.light && !d.dark).length, dark: devices.filter((d) => d.dark).length },
    langs: users.reduce((acc, u) => {
      if (isLang(u.lang) && inPeriod(u).length > 0) acc[u.lang]++;
      return acc;
    }, { gl: 0, es: 0, en: 0 }),
    months: months.map(({ days: n, people, ...m }) => ({ ...m, people: Math.round((people / n) * 10) / 10 })),
    idle: idle.map((i, k) => ({ label: i.label(lang), ...idleRows[k]![0]! })),
    people: users.filter((u) => u.deleted_at === null && u.disabled_at === null).map((u) => {
      const rows = inPeriod(u);
      return {
        user: toUserPublic(u), off: u.usage_off === 1, activeDays: rows.length,
        done: rows.reduce((n, a) => n + a.done, 0), errors: rows.reduce((n, a) => n + a.errors, 0),
        lastDay: of(u).map((a) => a.day).sort().at(-1) ?? null,
      };
    }).sort((a, b) => b.activeDays - a.activeDays || b.done - a.done),
  };
}

async function requireUserRow(ctx: Ctx, id: number): Promise<{ usage_off: number }> {
  const user = await first<{ usage_off: number }>(ctx.db, 'SELECT usage_off FROM users WHERE id = ? AND deleted_at IS NULL', id);
  if (!user) throw userNotFound();
  return user;
}

async function userReport(ctx: Ctx, userId: number, days: number): Promise<UserUsageReport> {
  const { db } = ctx;
  const { usage_off } = await requireUserRow(ctx, userId);
  const from = addDays(todayOf(ctx.now()), 1 - days);
  const [names, active] = (await db.batch([
    stmt(db, `${COUNTS} WHERE day >= ? AND user_id = ? GROUP BY name`, from, userId),
    stmt(db, 'SELECT count(DISTINCT day) AS n FROM usage_days WHERE day >= ? AND user_id = ?', from, userId),
  ])).map((r) => r.results) as [NameRow[], { n: number }[]];
  return { days, off: usage_off === 1, activeDays: active[0]!.n, ...summarize(ctx, names) };
}

const EVENTS_PAGE = 100;

async function userEvents(ctx: Ctx, userId: number, skip: number): Promise<UsageEventsResponse> {
  const { db, lang, modules } = ctx;
  await requireUserRow(ctx, userId);
  const rows = await all<{ at: string; name: string }>(db,
    'SELECT at, name FROM usage_events WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT ? OFFSET ?', userId, EVENTS_PAGE + 1, skip);
  const actions = actionsOf(modules);
  const screens = screensOf(modules);
  const describe = (name: string): { text: Text; error: boolean } => {
    const [kind, id = '', code = ''] = name.split(':') as [string, string?, string?];
    const issue = ISSUES[kind];
    if (issue) return { text: screens[id] ? msg('{what} en {screen}', { what: issue, screen: screens[id] }) : issue, error: true };
    if (kind === 'view') return { text: msg('Abriu {what}', { what: screens[id] ?? id }), error: false };
    // Una acción retirada del código sale con su id.
    const what = id === OTHER ? msg('Outras accións') : actions[id]?.label ?? id;
    if (kind === 'open') return { text: msg('Empezou: {what}', { what }), error: false };
    if (kind === 'done') return { text: msg('Fixo: {what}', { what }), error: false };
    if (kind === 'undo') return { text: msg('Desfixo: {what}', { what }), error: false };
    return { text: msg('Non puido: {what} ({code})', { what, code }), error: true };
  };
  return {
    events: rows.slice(0, EVENTS_PAGE).map(({ at, name }) => {
      const { text, error } = describe(name);
      return { at, label: text(lang), error };
    }),
    hasMore: rows.length > EVENTS_PAGE,
  };
}

/** Más de lo que cabe en una visita; lo que pase se descarta. */
const MAX_EVENTS = 200;
const MAX_AGO_MS = 24 * 3600 * 1000;

export function usageRoutes(router: Router<Ctx>): void {
  let tracker: UsageTracker | undefined;
  router.add('POST', '/api/usage', async (ctx) => {
    // Lo manda el navegador al salir de la página: sin sesión no es un error.
    if (!ctx.user) return { status: 204 };
    tracker ??= usageTracker(ctx.modules);
    const { events } = await readJson(ctx.req);
    if (!Array.isArray(events)) throw new HttpError(400, 'invalid_value', msg('Eventos non válidos.'), 'events');
    for (const event of events.slice(0, MAX_EVENTS)) {
      const [name, ago] = Array.isArray(event) ? event : [];
      const names = tracker.byClient.get(name);
      if (names && Number.isFinite(ago)) ctx.usage.push({ names, ago: Math.min(Math.max(Math.round(ago), 0), MAX_AGO_MS) });
    }
    return { status: 204 };
  });

  router.add('GET', '/api/admin/usage', async (ctx) => {
    requireAdmin(ctx);
    return { json: await report(ctx, readDays(ctx)) };
  });

  router.add('GET', '/api/admin/users/:id/usage', async (ctx, { id }) => {
    requireAdmin(ctx);
    return { json: await userReport(ctx, id!, readDays(ctx)) };
  });

  router.add('GET', '/api/admin/users/:id/usage/events', async (ctx, { id }) => {
    requireAdmin(ctx);
    const skip = Number(ctx.url.searchParams.get('skip') ?? 0);
    if (!Number.isSafeInteger(skip) || skip < 0) throw new HttpError(400, 'invalid_value', msg('Agardábase un número.'), 'skip');
    return { json: await userEvents(ctx, id!, skip) };
  });
}
