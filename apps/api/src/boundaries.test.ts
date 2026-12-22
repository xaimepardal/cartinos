// Límites entre módulos (docs/arquitectura.md): lo que TypeScript no comprueba.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BACKUP_METADATA_TABLES, backupTables, notBackedUp } from './core/backup.ts';
import type { AppModule } from './core/module.ts';
import { createRegistry, MODULES } from './modules.ts';
import { startTestApp } from './test-helpers.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const API = 'apps/api/src';
const IDS = MODULES.map((m) => m.id);

const sources = (dir: string): string[] => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
  .map((f) => join(dir, f)).filter((f) => /\.(ts|astro)$/.test(f) && !f.endsWith('.test.ts'));
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

/** Zona de un archivo o de un import: 'core', 'contracts', el id de un módulo u 'outside' (quien compone los módulos). */
function zoneOf(path: string): string {
  const [, zone, id] = /^(?:apps\/\w+\/src|packages\/shared\/src)\/(core|contracts|modules\/(\w+)|\w+(?=\/))/.exec(path) ?? [];
  if (id) return id;
  return zone && ['core', 'contracts', ...IDS].includes(zone) ? zone : 'outside';
}

function importsOf(file: string): { target: string; zone: string; typeOnly: boolean }[] {
  return [...read(file).matchAll(/(import type [^'"]*?from |from |import |import\()['"]([^'"]+)['"]/g)].flatMap(([, how, spec]) => {
    const shared = /^@colegas\/shared(?:\/(\w+))?$/.exec(spec!);
    if (!shared && !spec!.startsWith('.')) return [];
    const target = shared ? spec! : join(dirname(file), spec!);
    return [{ target, zone: shared ? shared[1] ?? 'core' : zoneOf(target), typeOnly: how!.startsWith('import type') }];
  });
}

test('un módulo solo importa del núcleo, de los contratos y de sí mismo; el núcleo, de ningún módulo', () => {
  const bad: string[] = [];
  let checked = 0;
  for (const file of [API, 'apps/web/src', 'packages/shared/src'].flatMap(sources)) {
    const zone = zoneOf(file);
    if (zone === 'outside') continue;
    checked++;
    for (const i of importsOf(file)) {
      const ok = i.zone === zone || (zone !== 'core' && i.zone === 'core') || (i.zone === 'contracts' && i.typeOnly);
      if (!ok) bad.push(`${file} → ${i.target}`);
    }
  }
  assert.ok(checked > 60, String(checked));
  assert.deepEqual(bad, []);
});

test('el SQL de cada módulo solo nombra sus tablas y las del núcleo', () => {
  const owner = new Map<string, string>();
  for (const t of [...backupTables(createRegistry([])).map((t) => t.name), ...notBackedUp(createRegistry([])), ...BACKUP_METADATA_TABLES]) owner.set(t, 'core');
  for (const m of MODULES) for (const t of [...m.tables.map((t) => t.name), ...m.ephemeral ?? []]) owner.set(t, m.id);
  const bad: string[] = [];
  for (const file of sources(API)) {
    const zone = zoneOf(file);
    if (zone === 'outside') continue;
    for (const [, inSql, literal] of read(file).matchAll(/\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+([a-z_]+)|'([a-z_]+)'/g)) {
      const table = inSql ?? literal!;
      const by = owner.get(table);
      if (by && by !== zone && by !== 'core') bad.push(`${file}: ${table} (${by})`);
    }
  }
  assert.deepEqual(bad, []);
});

for (const modules of [[], ...MODULES.map((m) => [m])] as AppModule[][]) {
  test(`la app funciona solo con ${modules[0]?.id ?? 'el núcleo'}`, async () => {
    const env = startTestApp(undefined, undefined, { modules });
    try {
      const admin = env.client();
      const ana = env.client();
      await admin.register('root');
      const { id } = await ana.register('ana');
      for (const path of ['/me', '/invitations', '/notifications', '/admin/users', `/admin/users/${id}`, '/admin/reports']) {
        const r = await admin.get(`/api${path}`);
        assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.json)}`);
      }
      const own = { subs: '/products', pots: '/pots', meetups: '/calendars' };
      for (const [m, path] of Object.entries(own)) assert.equal((await ana.get(`/api${path}`)).status, modules.some((x) => x.id === m) ? 200 : 404, path);
      if (modules[0]?.id === 'pots') {
        const pot = (await ana.post('/api/pots', { name: 'Piso', visibility: 'public' })).json;
        assert.deepEqual((await ana.get(`/api/pots/${pot.id}/importable`)).json, { charges: [] });
        assert.equal((await ana.post(`/api/pots/${pot.id}/import`, { chargeIds: [1] })).status, 409);
      }
      await env.cron();
      const backup = (await admin.post('/api/admin/backups')).json;
      assert.equal((await ana.post('/api/me/delete', { username: 'ana' })).status, 204);
      assert.equal((await admin.post(`/api/admin/backups/${backup.id}/restore`)).status, 204);
    } finally {
      env.close();
    }
  });
}

test('el cron de un módulo que falla no impide el de los demás', async () => {
  const ran: string[] = [];
  const module = (id: string, cron: AppModule['cron']): AppModule => ({ id, name: () => id, routes() {}, tables: [], cron: cron! });
  const env = startTestApp(undefined, undefined, {
    modules: [module('a', async () => { throw new Error('falla'); }), module('b', async () => { ran.push('b'); return {}; })],
  });
  await assert.rejects(env.cron(), /falla/);
  assert.deepEqual(ran, ['b']);
  env.close();
});

test('dos módulos no pueden declarar lo mismo', () => {
  assert.throws(() => createRegistry([MODULES[0]!, MODULES[0]!]), /duplicado/);
});
