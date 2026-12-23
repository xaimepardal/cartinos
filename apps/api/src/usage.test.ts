// Regla 41: uso de la app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UsageEventsResponse, UsageReport, UserUsageReport } from '@colegas/shared';
import { usageSpecs } from './core/usage.ts';
import { createRegistry } from './modules.ts';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

const DAY = 24 * 3600 * 1000;

async function start(): Promise<{ env: TestEnv; root: Client; ana: Client; id: number }> {
  const env = startTestApp();
  const root = env.client();
  const ana = env.client();
  await root.register('root');
  const { id } = await ana.register('ana');
  await env.flush();
  return { env, root, ana, id };
}
const reportOf = async (c: Client, days = 30) => (await c.get(`/api/admin/usage?days=${days}`)).json as UsageReport;
const eventsOf = async (c: Client, id: number, skip = 0) => (await c.get(`/api/admin/users/${id}/usage/events?skip=${skip}`)).json as UsageEventsResponse;
const action = (r: { actions: UsageReport['actions'] }, id: string) => r.actions.find((a) => a.id === id)!;
const send = (c: Client, ...events: unknown[]) => c.post('/api/usage', { events });
const count = async (env: TestEnv, table: string, where = '1') => (await env.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>())!.n;
const pass = (env: TestEnv, ms: number) => { env.clock.now = new Date(env.clock.now.getTime() + ms); };

test('cuenta lo que se empieza, se acaba, se deshace y falla, por persona', async () => {
  const { env, root, ana, id } = await start();
  await send(ana, ['view:/botes', 60_000], ['open:/botes#create-dialog', 50_000], ['open:/botes#create-dialog', 40_000], ['mode:apk', 60_000]);
  assert.equal((await ana.post('/api/pots', { name: '', visibility: 'public' })).status, 400);
  const pot = (await ana.post('/api/pots', { name: 'Secreto', visibility: 'public' })).json;
  await ana.req('DELETE', `/api/pots/${pot.id}`);
  await ana.get('/api/users?q=ninguen');
  await env.flush();

  const r = await reportOf(root);
  const created = action(r, 'pot');
  assert.deepEqual([created.people, created.opened, created.done, created.undone, created.errors.map((e) => e.n)], [1, 2, 1, 1, [1]]);
  assert.deepEqual(action(r, 'search').errors, [{ code: 'no_results', n: 1 }]);
  assert.deepEqual(r.screens.find((s) => s.path === '/botes'), { path: '/botes', label: 'Botes', people: 1, n: 1 });
  assert.deepEqual(r.devices, { apk: 1, installed: 0, browser: 0 });
  assert.equal(action(r, 'register').done, 2);
  assert.equal(action(r, 'register').people, null);
  assert.equal(r.people.find((p) => p.user.id === id)!.activeDays, 1);

  const { events } = await eventsOf(root, id);
  const labels = events.map((e) => e.label);
  assert.equal(labels.at(-1), 'Abriu Botes');
  assert.ok(labels.includes('Fixo: Crear un bote') && labels.includes('Desfixo: Crear un bote'));
  assert.ok(events.some((e) => e.error && e.label.startsWith('Non puido: Crear un bote (')));
  assert.ok(events.every((e, i) => i === 0 || e.at <= events[i - 1]!.at));
  // Ni textos ni a quién buscó.
  const stored = JSON.stringify([(await env.db.prepare('SELECT * FROM usage_events').all()).results, (await env.db.prepare('SELECT * FROM usage_days').all()).results]);
  assert.doesNotMatch(stored, /Secreto|ninguen/);
  env.close();
});

test('solo se admiten los eventos conocidos y con sesión', async () => {
  const { env, ana } = await start();
  const before = await count(env, 'usage_events');
  await send(ana, ['view:/inventada', 0], ['done:pot', 0], ['view:/botes', 'x'], ['toString', 0], null, 'view:/botes');
  assert.equal((await send(env.client(), ['view:/botes', 0])).status, 204);
  assert.equal((await ana.post('/api/usage', { events: 'x' })).status, 400);
  await env.flush();
  assert.equal(await count(env, 'usage_events', "name NOT LIKE 'fail:%'"), before);
  env.close();
});

test('solo el admin ve el uso, y sus páginas del panel no cuentan', async () => {
  const { env, root, ana, id } = await start();
  for (const path of ['usage', `users/${id}/usage`, `users/${id}/usage/events`]) assert.equal((await ana.get(`/api/admin/${path}`)).status, 403);
  await env.flush();
  const before = await count(env, 'usage_events');
  assert.equal((await root.get('/api/admin/usage?days=5')).status, 400);
  assert.equal((await root.get('/api/admin/users/99/usage')).status, 404);
  await env.flush();
  assert.equal(await count(env, 'usage_events'), before);
  env.close();
});

test('apagarlo borra lo guardado y deja de registrar; los totales no bajan', async () => {
  const { env, root, ana, id } = await start();
  await send(ana, ['view:/botes', 0]);
  await env.flush();
  await env.cron();
  const totals = await count(env, 'usage_totals');
  assert.ok(totals > 0);
  assert.equal((await ana.req('PATCH', '/api/me', { usage: false })).status, 200);
  await send(ana, ['view:/botes', 0]);
  await env.flush();
  assert.equal(await count(env, 'usage_events', `user_id = ${id}`) + await count(env, 'usage_days', `user_id = ${id}`), 0);
  assert.equal((await ana.get('/api/me')).json.usage, false);
  const r = (await root.get(`/api/admin/users/${id}/usage`)).json as UserUsageReport;
  assert.deepEqual([r.off, r.activeDays], [true, 0]);
  pass(env, 3600_000);
  await env.cron();
  assert.equal(await count(env, 'usage_totals'), totals);
  await ana.req('PATCH', '/api/me', { usage: true });
  await send(ana, ['view:/botes', 0]);
  await env.flush();
  assert.equal(await count(env, 'usage_events', `user_id = ${id}`), 1);
  env.close();
});

test('eliminar la cuenta borra su uso y no deja el de esa última petición', async () => {
  const { env, ana, id } = await start();
  await send(ana, ['view:/perfil', 0]);
  await env.flush();
  assert.equal((await ana.post('/api/me/delete', { username: 'ana' })).status, 204);
  await env.flush();
  assert.equal(await count(env, 'usage_events', `user_id = ${id}`) + await count(env, 'usage_days', `user_id = ${id}`), 0);
  env.close();
});

test('el detalle dura un año y los totales, siempre', async () => {
  const { env, root, ana, id } = await start();
  const month = env.clock.now.toISOString().slice(0, 7);
  await send(ana, ['view:/botes', 0]);
  await env.flush();
  await env.cron();
  pass(env, 364 * DAY);
  await env.cron();
  assert.ok(await count(env, 'usage_events', `user_id = ${id}`) > 0);
  pass(env, 3 * DAY);
  await env.cron();
  assert.equal(await count(env, 'usage_events') + await count(env, 'usage_days'), 0);
  assert.ok(await count(env, 'usage_totals', "name = 'view:/botes'") === 1);
  const r = await reportOf(root);
  assert.ok(r.months.some((m) => m.month === month && m.people >= 1));
  env.close();
});

test('personas activas y retención por semana de alta', async () => {
  const { env, root, ana } = await start();
  await send(root, ['view:/', 0]);
  await send(ana, ['view:/', 0]);
  await env.flush();
  pass(env, 7 * DAY);
  await send(ana, ['view:/', 0]);
  await env.flush();
  const r = await reportOf(root);
  assert.equal(r.active.today, 1);
  assert.equal(r.active.month, 2);
  assert.equal(r.daily.length, 30);
  assert.equal(r.daily.at(-1)!.n, 1);
  assert.deepEqual([r.cohorts[0]!.size, ...r.cohorts[0]!.weeks], [2, 2, 1]);
  assert.deepEqual(r.funnels[1]!.steps.map((s) => s.n)[0], 2);
  assert.equal(r.funnels[1]!.steps[2]!.n, 1);
  env.close();
});

test('la ficha pagina los eventos', async () => {
  const { env, root, ana, id } = await start();
  for (let i = 0; i < 2; i++) await send(ana, ...Array.from({ length: 80 }, (_, k) => ['view:/botes', k * 1000]));
  await env.flush();
  const total = await count(env, 'usage_events', `user_id = ${id}`);
  const one = await eventsOf(root, id);
  assert.deepEqual([one.events.length, one.hasMore], [100, true]);
  const two = await eventsOf(root, id, 100);
  assert.deepEqual([two.events.length, two.hasMore], [total - 100, false]);
  env.close();
});

test('las rutas, pantallas y diálogos que se miden existen', async () => {
  const web = join(import.meta.dirname, '..', '..', 'web', 'src');
  const read = (f: string) => readFileSync(join(web, f), 'utf8');
  const all = readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.astro')).map(read).join('\n');
  const page = (path: string) => join(web, 'pages', path === '/' ? 'index.astro' : `${path}.astro`);
  const env = startTestApp();
  const exists = async (key: string) => {
    const [method, path] = key.split(' ') as [string, string];
    const r = await env.client().req(method, path.replaceAll(/:\w+/g, '1'));
    return r.status !== 405 && r.json?.error?.message !== 'Ruta non atopada.';
  };
  for (const spec of usageSpecs(createRegistry())) {
    for (const path of Object.keys(spec.screens)) assert.ok(existsSync(page(path)), path);
    for (const { open, done, undo = [] } of Object.values(spec.actions)) {
      for (const key of [...done, ...undo, ...open?.includes(' ') ? [open] : []]) assert.ok(await exists(key), key);
      if (open?.startsWith('/')) {
        const [path, dialog] = open.split('#') as [string, string?];
        assert.ok(existsSync(page(path)), open);
        if (dialog) assert.ok(all.includes(`<dialog id="${dialog}"`), open);
      }
    }
  }
  env.close();
});
