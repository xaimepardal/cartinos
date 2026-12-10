import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AdminUser, AppNotification, MyVpnResponse } from '@cartinos/shared';
import { gzip } from './backup.ts';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let admin: Client, ana: Client, bob: Client;
let ids: { admin: number; ana: number; bob: number };

const randomKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const PRIV = randomKey();
const CONF = `[Interface]\r\nPrivateKey = ${PRIV}\r\nAddress = 10.8.0.2/32\r\nDNS = 10.8.0.1\r\n\r\n[Peer]\r\nPublicKey = ${randomKey()}\r\nEndpoint = vpn.example.com:51820\r\nAllowedIPs = 0.0.0.0/0, ::/0\r\n`;
const CONF_LF = CONF.replaceAll('\r\n', '\n');

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [admin, ana, bob] = [env.client(), env.client(), env.client()];
  ids = { admin: (await admin.register('root')).id, ana: (await ana.register('ana')).id, bob: (await bob.register('bob')).id };
});
afterEach(() => env.close());

const put = (c: Client, id: number, body: unknown = { fileName: 'casa.conf', config: CONF }) => c.put(`/api/admin/users/${id}/vpn`, body);
const notices = async (c: Client): Promise<AppNotification[]> => (await c.get('/api/notifications')).json.notifications;
const myVpn = async (c: Client): Promise<MyVpnResponse['vpn']> => (await c.get('/api/me/vpn')).json.vpn;

/** Todo el contenido de la BD (texto y BLOB como latin1) para buscar secretos en claro. */
async function wholeDb(): Promise<string> {
  const tables = (await env.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results;
  let out = '';
  for (const { name } of tables) {
    for (const row of (await env.db.prepare(`SELECT * FROM ${name}`).all()).results) {
      for (const v of Object.values(row)) out += Array.isArray(v) ? String.fromCharCode(...v) : String(v);
    }
  }
  return out;
}

test('el admin sube la VPN, el usuario la ve y la descarga; cifrada en reposo', async () => {
  assert.deepEqual((await ana.get('/api/me/vpn')).json, { vpn: null, notes: '', links: [] });
  assert.equal((await ana.get('/api/me/vpn/config')).status, 404);

  const r = await put(admin, ids.ana);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const size = new TextEncoder().encode(CONF_LF).length;
  assert.deepEqual(r.json, { vpn: { fileName: 'casa.conf', updatedAt: '2026-12-15T12:00:00.000Z', sizeBytes: size }, notes: '', links: [] });
  assert.equal(r.res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await myVpn(ana), r.json.vpn);

  const res = await ana.raw('GET', '/api/me/vpn/config');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="casa.conf"');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await res.text(), CONF_LF, 'CRLF normalizado');

  // En reposo: ni el texto ni la clave privada aparecen en ninguna tabla.
  const db = await wholeDb();
  assert.ok(!db.includes(PRIV), 'PrivateKey en claro');
  assert.ok(!db.includes('vpn.example.com'), 'texto en claro');
  const row = (await env.db.prepare('SELECT * FROM vpn_configs').first<Record<string, unknown>>())!;
  assert.equal((row.config_enc as number[]).length, 12 + 16 + size, 'iv | tag | ct');
  assert.equal(row.updated_by, ids.admin);

  // Sustituir: nuevo contenido y nombre saneado.
  env.clock.now = new Date('2026-12-16T09:00:00Z');
  const other = CONF.replace('10.8.0.2', '10.8.0.3');
  const r2 = await put(admin, ids.ana, { fileName: '../../etc/passwd', config: other });
  assert.equal(r2.json.vpn.fileName, 'cartinos.conf');
  assert.equal(r2.json.vpn.updatedAt, '2026-12-16T09:00:00.000Z');
  assert.equal(await (await ana.raw('GET', '/api/me/vpn/config')).text(), other.replaceAll('\r\n', '\n'));
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM vpn_configs').first<{ n: number }>())!.n, 1);
});

test('avisos al usuario (nunca al actor) y eliminar', async () => {
  await put(admin, ids.ana);
  let n = await notices(ana);
  assert.equal(n.length, 1);
  assert.deepEqual([n[0]!.kind, n[0]!.title, n[0]!.url], ['vpn_updated', 'Actualizouse a túa configuración VPN', '/perfil#vpn']);
  assert.match(n[0]!.body, /root subiu a túa configuración WireGuard \(casa\.conf\)/);
  assert.ok(!n[0]!.body.includes(PRIV));
  await put(admin, ids.ana);
  n = await notices(ana);
  assert.deepEqual([n[0]!.kind, n[0]!.title], ['vpn_updated', 'Actualizouse a túa configuración VPN']);
  assert.match(n[0]!.body, /root substituíu/);

  assert.equal((await admin.del(`/api/admin/users/${ids.ana}/vpn`)).status, 204);
  assert.deepEqual(await myVpn(ana), null);
  assert.equal((await ana.get('/api/me/vpn/config')).status, 404);
  n = await notices(ana);
  assert.deepEqual([n[0]!.kind, n[0]!.url], ['vpn_removed', '/perfil#vpn']);
  assert.equal(n.length, 3);
  // Sin VPN: 404 y sin aviso.
  assert.equal((await admin.del(`/api/admin/users/${ids.ana}/vpn`)).status, 404);
  assert.equal((await notices(ana)).length, 3);

  // El admin se sube la suya: sin aviso para él.
  assert.equal((await put(admin, ids.admin)).status, 200);
  assert.equal((await admin.del(`/api/admin/users/${ids.admin}/vpn`)).status, 204);
  assert.deepEqual(await notices(admin), []);
});

test('permisos: cada uno solo ve la suya, /admin exige admin y el admin no lee el contenido ajeno', async () => {
  await put(admin, ids.ana);
  assert.deepEqual(await myVpn(bob), null, 'bob no ve la de ana');
  assert.equal((await bob.get('/api/me/vpn/config')).status, 404);

  for (const [method, body] of [['GET', undefined], ['PUT', { fileName: 'x.conf', config: CONF }], ['DELETE', undefined]] as const) {
    const r = await bob.req(method, `/api/admin/users/${ids.ana}/vpn`, body);
    assert.equal(r.status, 403, method);
    assert.equal(r.json.error.code, 'not_admin');
    assert.equal((await env.client().req(method, `/api/admin/users/${ids.ana}/vpn`, body)).status, 401);
  }
  assert.equal((await env.client().get('/api/me/vpn')).status, 401);
  assert.equal((await env.client().get('/api/me/vpn/config')).status, 401);
  assert.ok(await myVpn(ana), 'nada ha cambiado');

  // El admin solo ve metadatos; no hay ruta con el contenido de otro usuario.
  const meta = await admin.get(`/api/admin/users/${ids.ana}/vpn`);
  assert.deepEqual(Object.keys(meta.json.vpn).sort(), ['fileName', 'sizeBytes', 'updatedAt']);
  assert.equal(meta.res.headers.get('cache-control'), 'no-store');
  for (const path of [`/api/admin/users/${ids.ana}/vpn/config`, `/api/users/${ids.ana}/vpn`, `/api/users/${ids.ana}/vpn/config`]) {
    const r = await admin.get(path);
    assert.equal(r.status, 404, path);
    assert.equal(r.json.error.code, 'not_found', path);
  }
  assert.ok(!JSON.stringify((await admin.get('/api/admin/users')).json).includes(PRIV));
  assert.equal((await admin.get('/api/me/vpn/config')).status, 404, 'el admin no tiene VPN propia');
  assert.deepEqual((await admin.get(`/api/admin/users/${ids.bob}/vpn`)).json, { vpn: null, notes: '', links: [] });
  assert.equal((await admin.get('/api/admin/users/999/vpn')).status, 404);
});

test('validación, 404, CSRF y hasVpn en la lista', async () => {
  const bad = await put(admin, ids.ana, { fileName: 'x.conf', config: CONF.replace(/PrivateKey.*\r\n/, '') });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json.error, { code: 'invalid_vpn_config', message: 'Falta PrivateKey en [Interface].', field: 'config' });
  assert.equal((await put(admin, ids.ana, { fileName: 'x.conf', config: 'a'.repeat(9000) })).json.error.code, 'invalid_vpn_config');
  assert.equal((await put(admin, ids.ana, { fileName: 'x.conf' })).json.error.message, 'Falta o contido do ficheiro .conf.');
  assert.equal((await put(admin, 999)).status, 404);
  assert.equal((await admin.req('PUT', `/api/admin/users/${ids.ana}/vpn`, CONF, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await admin.req('PUT', `/api/admin/users/${ids.ana}/vpn`, { fileName: 'x.conf', config: CONF }, { origin: 'https://evil.example' })).status, 403);
  assert.equal(await myVpn(ana), null, 'nada se ha guardado');
  assert.deepEqual(await notices(ana), []);

  await put(admin, ids.ana);
  const users: AdminUser[] = (await admin.get('/api/admin/users')).json.users;
  assert.deepEqual(users.map((u) => [u.username, u.hasVpn]), [['ana', true], ['bob', false], ['root', false]]);
  assert.equal((await admin.patch(`/api/admin/users/${ids.ana}`, { username: 'ana2' })).json.user.hasVpn, true);
});

test('notas y enlaces: cifrados, sin .conf, un aviso por cambio y se conservan al eliminar el .conf', async () => {
  const NOTE = 'Rede da casa: 192.168.1.0/24\n<script>alert(1)</script> é texto';
  const links = [{ label: 'Panel do router', url: 'https://router.example.com/admin' }, { label: 'Axuda', url: 'https://wiki.example.com' }];
  const patch = (c: Client, body: unknown, id = ids.ana) => c.patch(`/api/admin/users/${id}/vpn`, body);

  let r = await patch(admin, { notes: NOTE, links });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const expected = { vpn: null, notes: NOTE, links: [links[0], { label: 'Axuda', url: 'https://wiki.example.com/' }] };
  assert.deepEqual(r.json, expected);
  assert.equal(r.res.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await ana.get('/api/me/vpn')).json, expected, 'sin .conf, el usuario ve notas y enlaces');
  assert.equal((await ana.get('/api/me/vpn/config')).status, 404);
  assert.deepEqual((await admin.get(`/api/admin/users/${ids.ana}/vpn`)).json, expected);
  const db = await wholeDb();
  assert.ok(!db.includes('192.168.1.0') && !db.includes('router.example.com'), 'notas y enlaces cifrados');
  let n = await notices(ana);
  assert.deepEqual([n.length, n[0]!.kind, n[0]!.title, n[0]!.url], [1, 'vpn_updated', 'O administrador cambiou as notas e ligazóns da túa VPN', '/perfil#vpn']);
  const users: AdminUser[] = (await admin.get('/api/admin/users')).json.users;
  assert.equal(users.find((u) => u.id === ids.ana)!.hasVpn, false, 'hasVpn = tiene .conf');

  // Sin cambios: sin aviso. Solo enlaces: aviso concreto. Lo omitido no cambia.
  await patch(admin, { notes: NOTE });
  assert.equal((await notices(ana)).length, 1);
  r = await patch(admin, { links: [links[0]] });
  assert.equal(r.json.notes, NOTE);
  assert.equal((await notices(ana))[0]!.title, 'O administrador cambiou as ligazóns da túa VPN');

  // El .conf y las notas conviven; eliminar el .conf conserva las notas.
  await put(admin, ids.ana);
  assert.equal((await ana.get('/api/me/vpn')).json.notes, NOTE);
  assert.equal((await admin.del(`/api/admin/users/${ids.ana}/vpn`)).status, 204);
  assert.deepEqual((await ana.get('/api/me/vpn')).json, { vpn: null, notes: NOTE, links: [links[0]] });
  assert.equal((await admin.del(`/api/admin/users/${ids.ana}/vpn`)).status, 404, 'ya no hay .conf');

  // Vaciar todo borra la fila.
  await patch(admin, { notes: '', links: [] });
  assert.equal((await notices(ana))[0]!.title, 'O administrador cambiou as notas e ligazóns da túa VPN');
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM vpn_configs').first<{ n: number }>())!.n, 0);
  n = await notices(ana);
  assert.equal(n.length, 5, 'PATCH inicial + enlaces + PUT + DELETE + vaciar (el PATCH sin cambios no avisa)');

  // Validación y permisos.
  for (const [body, code] of [
    [{}, 'invalid_vpn_notes'],
    [{ notes: 'x'.repeat(2001) }, 'invalid_vpn_notes'],
    [{ links: [{ label: 'x', url: 'javascript:alert(1)' }] }, 'invalid_vpn_links'],
    [{ links: [{ label: 'x', url: 'http://a.example' }] }, 'invalid_vpn_links'],
    [{ links: [{ label: 'x', url: 'https://u:p@a.example' }] }, 'invalid_vpn_links'],
  ] as const) {
    const x = await patch(admin, body);
    assert.equal(x.status, 400, JSON.stringify(body));
    assert.equal(x.json.error.code, code);
  }
  assert.equal((await patch(bob, { notes: 'x' })).json.error.code, 'not_admin');
  assert.equal((await patch(admin, { notes: 'x' }, 999)).status, 404);
  assert.equal((await notices(ana)).length, 5);
});

test('usuario desactivado: /me/vpn da 401; el admin puede sustituirla igualmente', async () => {
  await put(admin, ids.ana);
  await admin.patch(`/api/admin/users/${ids.ana}`, { disabled: true });
  assert.equal((await ana.get('/api/me/vpn')).status, 401);
  assert.equal((await ana.get('/api/me/vpn/config')).status, 401);
  assert.equal((await put(admin, ids.ana)).status, 200);
});

test('copias: la VPN va cifrada y se restaura; las copias anteriores a 0008 se restauran sin VPN', async () => {
  await put(admin, ids.ana);
  await admin.patch(`/api/admin/users/${ids.ana}/vpn`, { notes: 'Nota secreta 10.9.9.9', links: [{ label: 'Wiki', url: 'https://wiki.example.com/' }] });
  const backup = (await admin.post('/api/admin/backups')).json;
  const raw = new Uint8Array(await (await admin.raw('GET', `/api/admin/backups/${backup.id}/download`)).arrayBuffer());
  const text = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  assert.ok(!text.includes(PRIV) && !text.includes('vpn.example.com') && !text.includes('10.9.9.9') && !text.includes('wiki.example'), 'la copia no lleva nada en claro');
  const file = JSON.parse(text);
  assert.equal(file.tables.vpn_configs.length, 1);
  assert.match(file.tables.vpn_configs[0].extras_enc, /^[A-Za-z0-9+/]+=*$/);
  assert.match(file.tables.vpn_configs[0].config_enc, /^[A-Za-z0-9+/]+=*$/);

  await admin.del(`/api/admin/users/${ids.ana}/vpn`);
  const upload = (data: Uint8Array) => admin.req('POST', '/api/admin/backups/restore-upload', data, { 'content-type': 'application/gzip' });
  const relogin = async (c: Client, username: string) => {
    const link = (await admin.get(`/api/admin/users/${ids[username as keyof typeof ids]}/access-link`)).json.accessLink as string;
    assert.equal((await c.post('/api/auth/key', { key: new URL(link).hash.slice(3) })).status, 200);
  };
  const adminKey = new URL((await admin.get('/api/me/access-link')).json.accessLink).hash.slice(3);
  assert.equal((await admin.post(`/api/admin/backups/${backup.id}/restore`)).status, 204);
  assert.equal((await admin.post('/api/auth/key', { key: adminKey })).status, 200);
  await relogin(ana, 'ana');
  assert.equal((await myVpn(ana))?.fileName, 'casa.conf');
  assert.equal(await (await ana.raw('GET', '/api/me/vpn/config')).text(), CONF_LF, 'se descifra con el mismo secreto');
  assert.deepEqual((await ana.get('/api/me/vpn')).json.links, [{ label: 'Wiki', url: 'https://wiki.example.com/' }]);
  assert.equal((await ana.get('/api/me/vpn')).json.notes, 'Nota secreta 10.9.9.9');

  // Copia de 0007 (sin vpn_configs): se restaura y deja la tabla vacía. Con la tabla, es incompatible.
  const { vpn_configs: _v, ...old } = file.tables;
  const withVpn = await upload(await gzip(JSON.stringify({ ...file, migration: '0007' })));
  assert.equal(withVpn.json.error.code, 'incompatible_backup');
  assert.equal((await upload(await gzip(JSON.stringify({ ...file, migration: '0007', tables: old })))).status, 204);
  assert.equal((await admin.post('/api/auth/key', { key: adminKey })).status, 200);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM vpn_configs').first<{ n: number }>())!.n, 0);
});
