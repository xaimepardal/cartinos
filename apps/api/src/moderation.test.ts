// Regla 37: condicións de uso, bloqueos e denuncias.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_REPORTS_PER_DAY, TERMS_VERSION, type AdminReport, type AppNotification } from '@colegas/shared';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let root: Client, ana: Client, bob: Client, eva: Client;
const [ANA, BOB, EVA] = [2, 3, 4];

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [root, ana, bob, eva] = [env.client(), env.client(), env.client(), env.client()];
  for (const [c, name] of [[root, 'root'], [ana, 'ana'], [bob, 'bob'], [eva, 'eva']] as const) await c.register(name);
});
afterEach(() => env.close());

const code = (r: { json: any }) => r.json.error?.code;
const notices = async (c: Client): Promise<AppNotification[]> => (await c.get('/api/notifications')).json.notifications;
const kinds = async (c: Client) => (await notices(c)).map((n) => n.kind);
const report = (c: Client, type: string, id: number, extra: object = {}) => c.post('/api/reports', { type, id, reason: 'hate', details: '', ...extra });
const reports = async (): Promise<AdminReport[]> => (await root.get('/api/admin/reports')).json.reports;
const resolve = (id: number, outcome: string) => root.post(`/api/admin/reports/${id}/resolve`, { outcome });

/** Bote de ana con bob e un gasto con ticket apuntado por ana. */
async function potWithExpense(visibility = 'public') {
  const pot = (await ana.post('/api/pots', { name: 'Viaxe', visibility })).json;
  await ana.addMembers(`/api/pots/${pot.id}`, BOB);
  const e = await ana.post(`/api/pots/${pot.id}/expenses`, {
    title: 'Cea', day: '2026-12-10', amountCents: 1000, paidBy: ANA, split: { mode: 'equal', userIds: visibility === 'public' ? [ANA, BOB] : [ANA] },
  });
  const pdf = new TextEncoder().encode('%PDF-1.4');
  assert.ok((await ana.req('PUT', `/api/pots/${pot.id}/expenses/${e.json.id}/ticket`, pdf, { 'content-type': 'application/pdf' })).status < 300);
  return { pot: pot.id as number, expense: e.json.id as number };
}

test('condicións: obrigatorias ao rexistrarse e, nas contas creadas polo admin, antes de cambiar nada', async () => {
  const c = env.client();
  const { ticket } = (await c.verifyEmail('novo@example.com')).json;
  assert.equal(code(await c.post('/api/auth/register', { username: 'novo', ticket })), 'terms_required');
  assert.equal(code(await c.post('/api/auth/register', { username: 'novo', ticket, terms: '2020-01-01' })), 'terms_required');
  assert.equal((await c.post('/api/auth/register', { username: 'novo', ticket, terms: TERMS_VERSION })).status, 201);
  assert.equal((await c.get('/api/me')).json.termsAccepted, true);

  await root.post('/api/admin/users', { username: 'carla', email: 'carla@example.com' });
  const carla = env.client();
  await carla.verifyEmail('carla@example.com', false);
  assert.equal((await carla.get('/api/me')).json.termsAccepted, false);
  assert.equal(code(await carla.post('/api/pots', { name: 'B', visibility: 'public' })), 'terms_required');
  assert.equal(code(await carla.put('/api/me/avatar', new Uint8Array(20))), 'terms_required');
  assert.equal(code(await carla.post('/api/me/terms', { version: 'x' })), 'terms_outdated');
  assert.equal((await carla.post('/api/me/terms', { version: TERMS_VERSION })).status, 204);
  assert.equal((await carla.post('/api/pots', { name: 'B', visibility: 'public' })).status, 201);

  // Ao cambiar as condicións vólvense pedir; sen aceptalas pódese saír e eliminar a conta.
  await env.db.prepare("UPDATE users SET terms_version = '2020-01-01'").run();
  assert.equal(code(await ana.patch('/api/me', { username: 'ana2' })), 'terms_required');
  assert.equal((await ana.post('/api/me/delete', { username: 'ana' })).status, 204);
  assert.equal((await bob.post('/api/auth/logout')).status, 204);
});

test('bloquear: ningún dos dous atopa nin invita ao outro, e bórranse as invitacións entre eles', async () => {
  const pot = (await ana.post('/api/pots', { name: 'B', visibility: 'public' })).json;
  await ana.post(`/api/pots/${pot.id}/members`, { username: 'bob' });
  assert.equal((await bob.post('/api/blocks', { username: 'Ana' })).json.username, 'ana');
  assert.equal((await bob.post('/api/blocks', { username: 'ana' })).status, 201, 'idempotente');
  assert.deepEqual((await bob.get('/api/invitations')).json.invitations, []);
  assert.deepEqual((await bob.get('/api/blocks')).json.users.map((u: any) => u.username), ['ana']);
  assert.deepEqual((await ana.get('/api/blocks')).json.users, [], 'a bloqueada non se entera');

  for (const [c, other, id] of [[ana, 'bob', BOB], [bob, 'ana', ANA]] as const) {
    assert.deepEqual((await c.get(`/api/users?q=${other}`)).json.users, []);
    const r = await c.post('/api/products', { name: 'P', monthlyCostCents: 100, billingDay: 1, shares: [{ userId: id, username: other, kind: 'fixed', value: 1 }] });
    assert.equal(code(r), 'unknown_user');
  }
  assert.equal(code(await ana.post(`/api/pots/${pot.id}/members`, { username: 'bob' })), 'unknown_user');
  assert.equal((await eva.get('/api/users?q=bob')).json.users.length, 1);

  await bob.del(`/api/blocks/${ANA}`);
  assert.equal((await ana.post(`/api/pots/${pot.id}/members`, { username: 'bob' })).status, 201);
});

test('bloquear: a si mesmo, inexistentes e ocultos sen relación', async () => {
  assert.equal(code(await ana.post('/api/blocks', { username: 'ana' })), 'self');
  assert.equal(code(await ana.post('/api/blocks', { username: 'ninguen' })), 'unknown_user');
  await bob.patch('/api/me', { hidden: true });
  assert.equal(code(await ana.post('/api/blocks', { username: 'bob' })), 'unknown_user');
  const cal = (await bob.post('/api/calendars', { name: 'C' })).json;
  await bob.addMembers(`/api/calendars/${cal.id}`, ANA);
  assert.equal((await ana.post('/api/blocks', { username: 'bob' })).status, 201);
  // Segue no calendario, pero as propostas de quen bloqueou non lle avisan.
  await bob.post(`/api/calendars/${cal.id}/meetups`, { day: '2026-12-20', title: 'X' });
  assert.ok(!(await kinds(ana)).includes('meetup_proposed'));
});

test('denunciar: só o que se ve, unha vez, e chega aos admins', async () => {
  const { pot, expense } = await potWithExpense();
  assert.equal((await report(eva, 'pot', pot)).status, 404);
  assert.equal((await report(eva, 'expense', expense)).status, 404);
  assert.equal((await report(eva, 'user', ANA)).status, 404, 'sen relación');
  assert.equal(code(await report(ana, 'expense', expense)), 'own_content');
  assert.equal(code(await report(bob, 'nada', 1)), 'invalid_target');
  assert.equal(code(await report(bob, 'pot', pot, { reason: 'toString' })), 'invalid_reason');
  assert.equal(code(await report(bob, 'pot', pot, { details: 'x'.repeat(501) })), 'invalid_details');

  assert.equal((await report(bob, 'expense', expense, { details: ' mira ' })).status, 201);
  assert.equal(code(await report(bob, 'expense', expense)), 'already_reported');
  assert.equal((await report(bob, 'user', ANA)).status, 201);
  const [first, second] = await reports();
  assert.deepEqual([first!.type, first!.label, first!.details, first!.reporter.username, first!.author.username, first!.url],
    ['expense', 'Cea', 'mira', 'bob', 'ana', `/botes?id=${pot}`]);
  assert.deepEqual([second!.type, second!.label, second!.url], ['user', 'ana', null]);
  assert.deepEqual(await kinds(root), ['report_received', 'report_received']);
  assert.ok(!(await kinds(ana)).some((k) => k.startsWith('report')), 'a denunciada non se entera');
  assert.equal((await bob.get('/api/admin/reports')).status, 403);
  assert.equal((await bob.post(`/api/admin/reports/${first!.id}/resolve`, { outcome: 'dismissed' })).status, 403);

  // O convidado xa pode denunciar o que ve na invitación.
  await ana.post(`/api/pots/${pot}/members`, { username: 'eva' });
  assert.equal((await report(eva, 'pot', pot)).status, 201);
  assert.equal((await report(eva, 'user', ANA)).status, 201);
  assert.equal((await report(eva, 'expense', expense)).status, 404);
});

test('denunciar: produtos, calendarios e quedadas; nun bote privado, só os gastos propios', async () => {
  const p = (await ana.saveProduct('POST', '/api/products', { name: 'P', monthlyCostCents: 100, billingDay: 1, shares: [{ userId: BOB, kind: 'fixed', value: 1 }, { userId: EVA, kind: 'fixed', value: 1 }] })).json;
  const cal = (await ana.post('/api/calendars', { name: 'C' })).json;
  await ana.addMembers(`/api/calendars/${cal.id}`, BOB);
  const meetup = (await ana.post(`/api/calendars/${cal.id}/meetups`, { day: '2026-12-20', title: 'Q' })).json;
  const { expense } = await potWithExpense('private');
  assert.equal((await report(bob, 'expense', expense)).status, 404);
  assert.equal((await report(eva, 'meetup', meetup.id)).status, 404);
  assert.equal((await report(eva, 'user', BOB)).status, 404, 'os participantes dun produto non se ven entre eles');
  await ana.patch(`/api/products/${p.id}/members/${EVA}`, { isAdmin: true });
  assert.equal((await report(eva, 'user', BOB)).status, 201, 'quen administra o produto si os ve');
  for (const [type, id] of [['product', p.id], ['calendar', cal.id], ['meetup', meetup.id]] as const) {
    assert.equal((await report(bob, type, id)).status, 201, type);
  }
  const urls = (await reports()).filter((r) => r.type === 'calendar' || r.type === 'meetup').map((r) => r.url);
  assert.deepEqual(urls, [`/quedada?id=${cal.id}`, `/quedada?id=${cal.id}`]);
  for (const r of (await reports()).filter((r) => r.type !== 'user')) assert.equal((await resolve(r.id, 'removed')).status, 204, r.type);
  assert.equal((await ana.get(`/api/products/${p.id}`)).json.name, 'Contido retirado');
  const after = (await ana.get(`/api/calendars/${cal.id}`)).json;
  assert.deepEqual([after.name, after.meetups[0].title], ['Contido retirado', 'Contido retirado']);
});

test('límite diario de denuncias', async () => {
  const cal = (await ana.post('/api/calendars', { name: 'C' })).json;
  await ana.addMembers(`/api/calendars/${cal.id}`, BOB);
  await env.db.prepare(`INSERT INTO reports (reporter_id, type, target_id, author_id, label, reason, details, created_at)
    SELECT ${BOB}, 'pot', value, ${ANA}, 'x', 'other', '', '2026-12-15T11:00:00.000Z' FROM json_each(?)`)
    .bind(JSON.stringify(Array.from({ length: MAX_REPORTS_PER_DAY }, (_, i) => i + 1000))).run();
  assert.equal(code(await report(bob, 'calendar', cal.id)), 'too_many_reports');
  assert.deepEqual(await kinds(root), []);
  env.clock.now = new Date('2026-12-16T12:00:00Z');
  assert.equal((await report(bob, 'calendar', cal.id)).status, 201);
});

test('retirar contido: quita texto e ticket, conserva as contas, resolve todas e avisa', async () => {
  const { pot, expense } = await potWithExpense();
  await ana.addMembers(`/api/pots/${pot}`, EVA);
  await report(bob, 'expense', expense);
  await report(eva, 'expense', expense);
  await report(bob, 'user', ANA);
  const [first, , user] = await reports();
  assert.equal(code(await resolve(user!.id, 'removed')), 'invalid_outcome');
  assert.equal((await resolve(first!.id, 'removed')).status, 204);
  assert.equal(code(await resolve(first!.id, 'dismissed')), 'already_resolved');

  const [e] = (await bob.get(`/api/pots/${pot}`)).json.expenses;
  assert.deepEqual([e.title, e.ticket, e.amountCents], ['Contido retirado', null, 1000]);
  assert.equal(env.files.store.has(`tickets/${expense}`), false);
  assert.deepEqual((await reports()).map((r) => r.outcome), [null, 'removed', 'removed']);
  for (const c of [bob, eva]) assert.equal((await notices(c))[0]!.kind, 'report_resolved');
  const removed = (await notices(ana))[0]!;
  assert.equal(removed.kind, 'content_removed');
  assert.ok(!/bob|eva/.test(removed.title + removed.body), 'non se di quen denunciou');

  await resolve(user!.id, 'dismissed');
  assert.equal((await kinds(ana)).filter((k) => k === 'content_removed').length, 1);
  assert.equal((await report(bob, 'user', ANA)).status, 201, 'xa resolta: pódese volver denunciar');
});

test('retención, eliminar a conta e copias', async () => {
  const { pot } = await potWithExpense();
  await report(bob, 'pot', pot);
  await report(bob, 'user', ANA);
  await bob.post('/api/blocks', { username: 'ana' });
  await resolve((await reports())[0]!.id, 'dismissed');
  const backup = (await root.post('/api/admin/backups')).json;

  env.clock.now = new Date('2027-06-12T12:00:00Z');
  await env.cron();
  assert.equal((await reports()).length, 2);
  env.clock.now = new Date('2027-06-14T12:00:00Z');
  await env.cron();
  assert.deepEqual((await reports()).map((r) => r.type), ['user'], 'as resoltas, 180 días');

  assert.equal((await root.post(`/api/admin/backups/${backup.id}/restore`)).status, 204);
  await root.verifyEmail('root@example.com');
  assert.equal((await reports()).length, 2);
  await bob.verifyEmail('bob@example.com');
  assert.equal((await bob.get('/api/blocks')).json.users.length, 1);

  await resolve((await reports())[0]!.id, 'dismissed');
  await report(bob, 'pot', pot);
  await ana.verifyEmail('ana@example.com');
  assert.equal((await ana.post('/api/me/delete', { username: 'ana' })).status, 204);
  assert.deepEqual((await reports()).map((r) => [r.type, r.author.username])[0], ['pot', 'Usuario eliminado 2'], 'o contido segue aí: hai que revisalo');
  assert.ok((await reports()).every((r) => r.type !== 'user'));
  assert.equal((await bob.post('/api/me/delete', { username: 'bob' })).status, 204);
  assert.deepEqual(await reports(), []);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM blocks').first<{ n: number }>())!.n, 0);
});
