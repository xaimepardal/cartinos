import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BackupInfo } from '@colegas/shared';
import { BACKUP_METADATA_TABLES, base64ToHex, gzip, hexToBase64, NOT_BACKED_UP, RETENTION, SCHEMA_MIGRATION, TABLES } from './backup.ts';
import { fakeWebp, startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let admin: Client, ana: Client;
let ids: { admin: number; ana: number };
let adminKey: string;
let anaKey: string;

const keyOf = (link: string) => new URL(link).hash.slice(3);

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [admin, ana] = [env.client(), env.client()];
  const root = await admin.register('root');
  const second = await ana.register('ana');
  ids = { admin: root.id, ana: second.id };
  [adminKey, anaKey] = [root.key, second.key];
});
afterEach(() => env.close());

const MIGRATIONS = join(import.meta.dirname, '..', 'migrations');

/** Todas las tablas salvo sessions, tal cual (BLOB incluidos). */
async function snapshot(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  // Las imágenes no van en la copia (se conservan las actuales): fuera de la comparación.
  // Los ajustes efímeros (EPHEMERAL_SETTINGS) tampoco: el `where` de TABLES los excluye igual que en la copia.
  for (const t of TABLES) {
    const where = 'where' in t && t.where ? ` WHERE ${t.where}` : '';
    out[t.name] = (await env.db.prepare(`SELECT ${t.cols.join(', ')} FROM ${t.name}${where} ORDER BY 1, 2`).all()).results;
  }
  return out;
}

const list = async (): Promise<BackupInfo[]> => (await admin.get('/api/admin/backups')).json.backups;
const download = async (id: string) => new Uint8Array(await (await admin.raw('GET', `/api/admin/backups/${id}/download`)).arrayBuffer());
const gunzipJson = async (data: Uint8Array) =>
  JSON.parse(await new Response(new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
const upload = (c: Client, data: Uint8Array) => c.req('POST', '/api/admin/backups/restore-upload', data, { 'content-type': 'application/gzip' });

async function relogin(): Promise<void> {
  admin = env.client();
  assert.equal((await admin.post('/api/auth/key', { key: adminKey })).status, 200);
}

test('TABLES y SCHEMA_MIGRATION coinciden con las migraciones', () => {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files.at(-1)!.slice(0, 4), SCHEMA_MIGRATION);
  const db = new DatabaseSync(':memory:');
  for (const f of files) db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  const all = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
  // Fuera de la copia solo sessions y la cola de avisos de pagos (payment_events), de forma explícita.
  assert.deepEqual([...NOT_BACKED_UP].sort(), ['payment_events', 'sessions']);
  for (const t of NOT_BACKED_UP) assert.ok(all.includes(t), t);
  const excluded: readonly string[] = [...NOT_BACKED_UP, ...BACKUP_METADATA_TABLES];
  for (const t of BACKUP_METADATA_TABLES) assert.ok(all.includes(t), t);
  assert.deepEqual(TABLES.map((t) => t.name).sort(), all.filter((t) => !excluded.includes(t)));
  for (const t of TABLES) {
    const cols = db.prepare('SELECT name, type FROM pragma_table_info(?)').all(t.name) as { name: string; type: string }[];
    // Las columnas de imagen no van en la copia (se conservan al restaurar).
    const backed = cols.filter((c) => !/^(avatar|image)(_mime|_updated_at)?$/.test(c.name));
    assert.deepEqual(t.cols, backed.map((c) => c.name), t.name);
    assert.deepEqual(t.blobs ?? [], backed.filter((c) => c.type === 'BLOB').map((c) => c.name), t.name);
  }
  db.close();
});

test('conversión hex <-> base64', () => {
  for (let n = 0; n < 70; n++) {
    const bytes = crypto.getRandomValues(new Uint8Array(n));
    const hex = Buffer.from(bytes).toString('hex').toUpperCase();
    const b64 = Buffer.from(bytes).toString('base64');
    assert.equal(hexToBase64(hex), b64, `n=${n}`);
    assert.equal(base64ToHex(b64), hex, `n=${n}`);
    assert.equal(base64ToHex(b64.replace(/=+$/, '')), hex, `sin relleno n=${n}`);
  }
  assert.equal(base64ToHex('a$b='), null);
  assert.equal(base64ToHex('abcde'), null);
});

test('crear, listar, descargar y borrar; no admin 403', async () => {
  const r = await admin.post('/api/admin/backups');
  assert.equal(r.status, 201);
  const info: BackupInfo = r.json;
  assert.equal(info.kind, 'manual');
  assert.equal(info.createdAt, '2026-12-15T12:00:00.000Z');
  assert.ok(info.sizeBytes > 0);
  assert.equal(info.rows, 4, '2 usuarios + open_registration + registration_pin');
  assert.deepEqual(await list(), [info]);

  const res = await admin.raw('GET', `/api/admin/backups/${info.id}/download`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/gzip');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="colegas-2026-12-15-1300.json.gz"');
  const data = new Uint8Array(await res.arrayBuffer());
  assert.equal(data.byteLength, info.sizeBytes);
  const file = await gunzipJson(data);
  assert.deepEqual([file.format, file.version, file.migration, file.createdAt], ['colegas-backup', 1, SCHEMA_MIGRATION, info.createdAt]);
  assert.ok(!('sessions' in file.tables));
  assert.match(file.tables.users[0].access_key_enc, /^[A-Za-z0-9+/]+=*$/, 'BLOB en base64');

  for (const [method, path] of [['GET', '/api/admin/backups'], ['POST', '/api/admin/backups'], ['GET', `/api/admin/backups/${info.id}/download`],
    ['DELETE', `/api/admin/backups/${info.id}`], ['POST', `/api/admin/backups/${info.id}/restore`]] as const) {
    const x = await ana.req(method, path, method === 'POST' ? {} : undefined);
    assert.equal(x.status, 403, `${method} ${path}`);
    assert.equal(x.json.error.code, 'not_admin');
  }
  assert.equal((await upload(ana, data)).status, 403);

  assert.equal((await admin.del(`/api/admin/backups/${info.id}`)).status, 204);
  assert.deepEqual(await list(), []);
  assert.equal((await admin.del(`/api/admin/backups/${info.id}`)).status, 404);
  assert.equal((await admin.get(`/api/admin/backups/${info.id}/download`)).status, 404);
});

test('ida y vuelta: copia → cambios → restaurar deja los datos iguales, conserva las imágenes actuales y cierra sesiones', async () => {
  await admin.put('/api/me/avatar', fakeWebp(300));
  const p = (await ana.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [{ userId: ids.admin, kind: 'fixed', value: 400 }],
  })).json;
  await ana.put(`/api/products/${p.id}/image`, fakeWebp(200));
  await admin.patch('/api/admin/settings', { openRegistration: false });
  const before = await snapshot();
  assert.ok(before.notifications!.length > 0 && before.charges!.length > 0);
  const backup: BackupInfo = (await admin.post('/api/admin/backups')).json;

  env.clock.now = new Date('2026-12-16T12:00:00Z');
  await admin.put('/api/me/avatar', fakeWebp(301));
  await ana.del(`/api/products/${p.id}`);
  await admin.post('/api/admin/users', { username: 'nuevo' });
  await admin.patch('/api/admin/settings', { openRegistration: true });
  assert.notDeepEqual(await snapshot(), before);

  const r = await admin.post(`/api/admin/backups/${backup.id}/restore`);
  assert.equal(r.status, 204);
  assert.match(r.res.headers.get('set-cookie')!, /Max-Age=0/);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM sessions').first<{ n: number }>())!.n, 0);
  assert.equal((await ana.get('/api/me')).status, 401, 'todas las sesiones cerradas');
  const img = await env.db.prepare(
    `SELECT (SELECT avatar_updated_at IS NOT NULL FROM users WHERE id = ?) AS avatar, (SELECT length(image) FROM products WHERE id = ?) AS image`,
  ).bind(ids.admin, p.id).first<{ avatar: number; image: number }>();
  // El avatar está en R2: se conserva su versión.
  assert.deepEqual(img, { avatar: 1, image: 200 }, 'imágenes actuales conservadas');
  assert.equal(env.files.store.get(`avatars/${ids.admin}`)!.value.length, 301);

  await relogin();
  const file = await gunzipJson(await download(backup.id));
  assert.ok(!('avatar' in file.tables.users[0]) && !('image' in file.tables.products[0]), 'la copia no lleva imágenes');
  assert.equal((await admin.get(`/api/products/${p.id}`)).json.archived, false);
  assert.deepEqual((await list()).map((b) => b.kind), ['pre-restore', 'manual']);
});

test('subir un .json.gz descargado; incompatible_backup e invalid_backup', async () => {
  const backup: BackupInfo = (await admin.post('/api/admin/backups')).json;
  const data = await download(backup.id);
  await admin.post('/api/admin/users', { username: 'despues' });
  assert.equal((await upload(admin, data)).status, 204);
  assert.deepEqual((await env.db.prepare('SELECT username FROM users ORDER BY id').all<{ username: string }>()).results.map((u) => u.username), ['root', 'ana']);
  await relogin();

  const file = await gunzipJson(data);
  for (const [patch, code] of [
    [{ version: 2 }, 'incompatible_backup'],
    [{ migration: '0002' }, 'incompatible_backup'],
    [{ format: 'otra' }, 'incompatible_backup'],
    [{ tables: { ...file.tables, extra: [] } }, 'incompatible_backup'],
    [{ tables: { ...file.tables, groups: [] } }, 'incompatible_backup'],
    [{ tables: { ...file.tables, users: [{ id: 1 }] } }, 'invalid_backup'],
    [{ tables: { ...file.tables, users: [{ ...file.tables.users[0], access_key_enc: '%%%' }] } }, 'invalid_backup'],
  ] as const) {
    const r = await upload(admin, await gzip(JSON.stringify({ ...file, ...patch })));
    assert.equal(r.status, 400, JSON.stringify(patch));
    assert.equal(r.json.error.code, code, JSON.stringify(patch));
  }
  assert.equal((await upload(admin, new TextEncoder().encode('no es gzip'))).json.error.code, 'invalid_backup');

  // Una copia de 0003–0005 (sin product_prices ni product_pauses) se restaura: cada producto recibe su tramo inicial.
  // La cola de avisos de pagos se vacía al restaurar.
  await ana.post('/api/auth/key', { key: anaKey });
  const p = (await admin.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [{ userId: ids.ana, kind: 'fixed', value: 400 }],
  })).json;
  assert.equal((await admin.post(`/api/charges/${p.shares[0].unpaid[0].id}/pay`)).status, 200);
  const queued = () => env.db.prepare('SELECT count(*) AS n FROM payment_events').first<{ n: number }>().then((r) => r!.n);
  assert.equal(await queued(), 1);
  const { product_prices: _pp, product_pauses: _pz, vpn_configs: _vpn, ...legacyTables } = file.tables;
  // Los grupos (retirados en 0009) se ignoran.
  const legacy = { ...legacyTables, groups: [{ id: 3, owner_id: ids.ana, name: 'Piso', created_at: 'x' }],
    group_members: [{ group_id: 3, user_id: ids.ana, added_at: 'x' }],
    products: [{ id: 7, owner_id: ids.ana, name: 'Viejo', monthly_cost_cents: 900, start_period: '2026-05',
      archived_at: null, created_at: '2026-05-01T00:00:00.000Z', billing_day: 1, group_id: 3 }] };
  assert.equal((await upload(admin, await gzip(JSON.stringify({ ...file, migration: '0003', tables: { ...file.tables, products: [] } })))).json.error.code,
    'incompatible_backup', 'una copia antigua no puede traer tablas de 0006');
  assert.equal((await upload(admin, await gzip(JSON.stringify({ ...file, migration: '0003', tables: legacy })))).status, 204);
  assert.equal(await queued(), 0);
  assert.deepEqual({ ...(await env.db.prepare('SELECT * FROM product_prices').first()) }, { product_id: 7, from_period: '2026-05', monthly_cost_cents: 900 });
  await relogin();
  // Content-Type distinto → 415 (CSRF).
  assert.equal((await admin.req('POST', '/api/admin/backups/restore-upload', data, { 'content-type': 'application/json' })).status, 415);
  // Nada ha cambiado y la sesión sigue (los fallos no llegan a restaurar).
  assert.equal((await admin.get('/api/me')).status, 200);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM users').first<{ n: number }>())!.n, 2);
});

test('copias 0003–0008 con grupos: se restauran sin las tablas, la columna ni los avisos de grupo', async () => {
  const p = (await ana.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [{ userId: ids.admin, kind: 'fixed', value: 400 }],
  })).json;
  const before = await snapshot();
  const file = await gunzipJson(await download(((await admin.post('/api/admin/backups')).json as BackupInfo).id));
  assert.ok(!('groups' in file.tables) && !('group_members' in file.tables) && !('group_id' in file.tables.products[0]), 'la copia 0009 no lleva grupos');
  const notice = (id: number, kind: string, url: string) =>
    ({ id, user_id: ids.admin, kind, title: 't', body: 'b', url, created_at: '2026-12-01T00:00:00.000Z', read_at: null, pushed_at: null });
  const groupNotices = [notice(900, 'group_added', '/group?id=3'), notice(901, 'group_removed', '/groups'), notice(902, 'share_added', '/group?id=3')];
  const { vpn_configs: _vpn, ...noVpn } = file.tables;
  const withGroups = (migration: string) => ({
    ...file,
    migration,
    tables: {
      ...(migration < '0008' ? noVpn : file.tables),
      groups: [{ id: 3, owner_id: ids.ana, name: 'Piso', created_at: '2026-11-01T00:00:00.000Z' }],
      group_members: [{ group_id: 3, user_id: ids.ana, added_at: 'x' }, { group_id: 3, user_id: ids.admin, added_at: 'x' }],
      products: file.tables.products.map((r: Record<string, unknown>) => ({ ...r, group_id: 3 })),
      notifications: [...file.tables.notifications, ...groupNotices],
    },
  });
  for (const migration of ['0008', '0007', '0006']) {
    const r = await upload(admin, await gzip(JSON.stringify(withGroups(migration))));
    assert.equal(r.status, 204, `${migration}: ${JSON.stringify(r.json)}`);
    await relogin();
    const after = await snapshot();
    // 0006–0007 no traen VPN; aquí no hay, así que todo queda igual que antes de la copia.
    assert.deepEqual(after, before, migration);
    assert.equal((await admin.get(`/api/products/${p.id}`)).json.name, 'Netflix');
  }
  // Y en 0009 una copia con grupos es incompatible.
  assert.equal((await upload(admin, await gzip(JSON.stringify(withGroups(SCHEMA_MIGRATION))))).json.error.code, 'incompatible_backup');
});

test('regla 31: lo pagado y el saldo a favor van en la copia; las copias 0003–0009 quedan con pagado = importe y saldo 0', async () => {
  // ana es propietaria; root (admin) participa con 4 €, debe noviembre (atrasado), paga diciembre y adelanta por importe.
  const p = (await ana.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [{ userId: ids.admin, kind: 'fixed', value: 400 }],
  })).json;
  const share = p.shares[0].id;
  await ana.post(`/api/shares/${share}/charges`, { from: '2026-11', to: '2026-11', amountCents: 400 });
  await admin.post(`/api/shares/${share}/pay-all`);
  assert.equal((await admin.post(`/api/shares/${share}/advance`, { amountCents: 900 })).json.creditCents, 100);
  const before = await snapshot();
  const file = await gunzipJson(await download(((await admin.post('/api/admin/backups')).json as BackupInfo).id));
  assert.equal(file.migration, SCHEMA_MIGRATION);
  assert.deepEqual(file.tables.shares.map((r: { credit_cents: number }) => r.credit_cents), [100]);

  // Ida y vuelta: igual.
  assert.equal((await upload(admin, await gzip(JSON.stringify(file)))).status, 204);
  await relogin();
  assert.deepEqual(await snapshot(), before);

  // 0009 (sin las columnas nuevas): pagados con paid_cents = amount_cents, nada desde el saldo, saldo 0.
  const strip = (r: Record<string, unknown>, ...cols: string[]) => Object.fromEntries(Object.entries(r).filter(([k]) => !cols.includes(k)));
  const legacy = {
    ...file, migration: '0009',
    tables: {
      ...file.tables,
      shares: file.tables.shares.map((r: Record<string, unknown>) => strip(r, 'credit_cents')),
      charges: file.tables.charges.map((r: Record<string, unknown>) => strip(r, 'paid_cents', 'from_credit_cents')),
    },
  };
  const r = await upload(admin, await gzip(JSON.stringify(legacy)));
  assert.equal(r.status, 204, JSON.stringify(r.json));
  await relogin();
  const after = await snapshot();
  assert.deepEqual(after.shares!.map((x) => (x as { credit_cents: number }).credit_cents), [0]);
  assert.deepEqual(
    after.charges!.map((x) => { const c = x as { period: string; amount_cents: number; paid_at: string | null; paid_cents: number; from_credit_cents: number }; return [c.period, c.paid_cents, c.from_credit_cents]; }),
    (before.charges as { period: string; amount_cents: number; paid_at: string | null }[]).map((c) => [c.period, c.paid_at ? c.amount_cents : 0, 0]),
  );
  const detail = (await admin.get(`/api/products/${p.id}`)).json;
  assert.deepEqual([detail.shares[0].creditCents, detail.shares[0].unpaidCents], [0, 0]);
});

test('retención por tipo', async () => {
  for (let i = 0; i < RETENTION.manual + 2; i++) {
    env.clock.now = new Date(Date.parse('2026-12-15T12:00:00Z') + i * 60_000);
    assert.equal((await admin.post('/api/admin/backups')).status, 201);
  }
  const manual = await list();
  assert.equal(manual.length, RETENTION.manual);
  assert.equal(manual.at(-1)!.createdAt, '2026-12-15T12:02:00.000Z', 'se borran las más antiguas');
  const keep = manual[0]!;
  for (let i = 0; i < RETENTION['pre-restore'] + 1; i++) {
    await relogin();
    assert.equal((await admin.post(`/api/admin/backups/${keep.id}/restore`)).status, 204);
  }
  await relogin();
  const all = await list();
  assert.equal(all.filter((b) => b.kind === 'pre-restore').length, RETENTION['pre-restore']);
  assert.equal(all.filter((b) => b.kind === 'manual').length, RETENTION.manual, 'otros tipos no cuentan');
});

test('cron: copia auto solo a las 03:00 de Madrid, una por día, y conserva 14', async () => {
  env.clock.now = new Date('2026-12-16T01:30:00Z'); // 02:30 en Madrid
  await env.cron();
  assert.deepEqual(await list(), []);
  env.clock.now = new Date('2026-12-16T02:00:00Z'); // 03:00
  await env.cron();
  env.clock.now = new Date('2026-12-16T02:45:00Z'); // 03:45: ya hay una de hoy
  await env.cron();
  env.clock.now = new Date('2026-12-16T03:00:00Z'); // 04:00
  await env.cron();
  assert.deepEqual((await list()).map((b) => [b.kind, b.createdAt]), [['auto', '2026-12-16T02:00:00.000Z']]);

  for (let d = 1; d <= 15; d++) {
    env.clock.now = new Date(Date.parse('2026-12-16T02:05:00Z') + d * 86_400_000);
    await env.cron();
  }
  const autos = await list();
  assert.equal(autos.length, RETENTION.auto);
  assert.equal(autos[0]!.createdAt, '2026-12-31T02:05:00.000Z');
  // Verano (UTC+2): las 03:00 de Madrid son la 01:00 UTC.
  env.clock.now = new Date('2027-07-01T01:10:00Z');
  await env.cron();
  await relogin(); // más de 180 días sin usar la sesión: caduca (auditoría H5)
  assert.equal((await list())[0]!.createdAt, '2027-07-01T01:10:00.000Z');
});

test('sin binding BACKUPS: 503', async () => {
  delete env.env.BACKUPS;
  const r = await admin.get('/api/admin/backups');
  assert.equal(r.status, 503);
  assert.equal(r.json.error.code, 'backups_unavailable');
  await env.cron();
});

test('historial de precios y PIN van en la copia; el estado del bloqueo del PIN no (y se conserva al restaurar)', async () => {
  const p = (await ana.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [{ userId: ids.admin, kind: 'fixed', value: 400 }],
  })).json;
  await ana.saveProduct('PATCH', `/api/products/${p.id}`, {
    name: 'Netflix', monthlyCostCents: 1500, priceFrom: '2027-03', billingDay: 15, shares: [{ userId: ids.admin, kind: 'fixed', value: 400 }],
  });
  for (let i = 0; i < 3; i++) await env.client().post('/api/auth/register', { username: 'intruso', pin: '0000' });
  const locked = (await admin.get('/api/admin/settings')).json.registrationLockedUntil;
  assert.ok(locked);
  const backup: BackupInfo = (await admin.post('/api/admin/backups')).json;
  const file = await gunzipJson(await download(backup.id));
  assert.deepEqual(file.tables.product_prices, [
    { product_id: p.id, from_period: '2026-12', monthly_cost_cents: 1200 }, { product_id: p.id, from_period: '2027-03', monthly_cost_cents: 1500 }]);
  assert.deepEqual(file.tables.settings.map((r: { key: string }) => r.key).sort(), ['open_registration', 'registration_pin']);

  await admin.patch('/api/admin/settings', { registrationPin: '9999' });
  assert.equal((await admin.post(`/api/admin/backups/${backup.id}/restore`)).status, 204);
  await relogin();
  assert.equal((await admin.get('/api/admin/settings')).json.registrationLockedUntil, locked, 'el bloqueo no se pierde al restaurar');
  assert.deepEqual((await admin.get(`/api/products/${p.id}`)).json.prices.map((x: { from: string }) => x.from), ['2026-12', '2027-03']);
  // El PIN restaurado es el de la copia (TEST_PIN), no el 9999.
  await admin.patch('/api/admin/settings', { unlockRegistration: true });
  assert.equal((await env.client().post('/api/auth/register', { username: 'nueva', pin: '9999' })).json.error.code, 'invalid_pin');
  assert.equal((await env.client().post('/api/auth/register', { username: 'nueva' })).status, 201);
});

test('0006 crea el tramo inicial de cada producto existente', () => {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  const db = new DatabaseSync(':memory:');
  for (const f of files.filter((f) => f < '0006')) db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  db.exec(`INSERT INTO users (id, username, access_key_lookup, access_key_enc, created_at) VALUES (1, 'x', 'l', x'00', 'now');
           INSERT INTO products (id, owner_id, name, monthly_cost_cents, start_period, created_at) VALUES (5, 1, 'P', 999, '2025-03', 'now');`);
  for (const f of files.filter((f) => f >= '0006')) db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  assert.deepEqual(db.prepare('SELECT * FROM product_prices').all().map((r) => ({ ...r })), [{ product_id: 5, from_period: '2025-03', monthly_cost_cents: 999 }]);
  db.close();
});
