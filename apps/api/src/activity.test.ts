// Regla 42: avisos de actividad agrupados y tipos de aviso que cada uno desactiva.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppNotification } from '@colegas/shared';
import { eur, startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let root: Client, xaime: Client, andrea: Client, juan: Client;
let ids: { root: number; xaime: number; andrea: number; juan: number };

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [root, xaime, andrea, juan] = [env.client(), env.client(), env.client(), env.client()];
  ids = {
    root: (await root.register('root')).id,
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
  };
});
afterEach(() => env.close());

const pass = async (minutes: number) => {
  env.clock.now = new Date(env.clock.now.getTime() + minutes * 60_000);
  await env.cron();
};
/** Título y cuerpo de los avisos, sin invitaciones, y los olvida. */
async function read(c: Client): Promise<[title: string, body: string][]> {
  const list = (await c.get('/api/notifications')).json.notifications as AppNotification[];
  const mine = list.filter((n) => !n.kind.startsWith('invitation')).map((n): [string, string] => [n.title, n.body]);
  await env.db.prepare('DELETE FROM notifications WHERE user_id = (SELECT id FROM users WHERE username = ?)').bind((await c.get('/api/me')).json.user.username).run();
  return mine;
}
const queued = async () => (await env.db.prepare('SELECT count(*) AS n FROM activity_events').first<{ n: number }>())!.n;

async function calendar(): Promise<string> {
  const url = `/api/calendars/${(await xaime.post('/api/calendars', { name: 'Verán' })).json.id}`;
  await xaime.addMembers(url, ids.andrea, ids.juan);
  await pass(11);
  for (const c of [xaime, andrea, juan]) await read(c);
  return url;
}
async function pot(visibility: 'private' | 'public'): Promise<string> {
  const url = `/api/pots/${(await xaime.post('/api/pots', { name: 'Viaxe', visibility })).json.id}`;
  await xaime.addMembers(url, ids.andrea, ids.juan);
  await pass(11);
  for (const c of [xaime, andrea, juan]) await read(c);
  return url;
}
const expense = async (c: Client, url: string, title: string, amountCents: number, userIds: number[], paidBy: number) =>
  (await c.post(`${url}/expenses`, { title, day: '2026-12-14', amountCents, paidBy, split: { mode: 'equal', userIds } })).json.id as number;

test('días: varios cambios seguidos, un aviso con el resultado; lo que vuelve a su sitio no cuenta', async () => {
  const url = await calendar();
  const mark = (days: string[], status: string | null) => andrea.put(`${url}/marks`, { days, status });
  await mark(['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-27'], 'free');
  await pass(5);
  await mark(['2026-12-27', '2026-12-31'], 'busy');
  await mark(['2027-01-05'], 'busy');
  await mark(['2027-01-05'], null);
  await pass(8);
  assert.deepEqual(await read(xaime), [], 'aún no pasaron 10 min desde el último');
  await pass(3);
  const expected = [['andrea marcou 3 días libres e 2 ocupados no calendario «Verán»', 'Libre: 20/12/2026–22/12/2026. Ocupado: 27/12/2026 e 31/12/2026.']];
  assert.deepEqual(await read(xaime), expected);
  assert.deepEqual(await read(juan), expected);
  assert.deepEqual(await read(andrea), [], 'nunca a quien lo hace');
  assert.equal(await queued(), 0);

  // Repetir lo que ya estaba no es un cambio.
  await mark(['2026-12-20'], 'free');
  assert.equal(await queued(), 0);
});

test('con actividad continua, sale a los 30 min; dos crons a la vez avisan una vez', async () => {
  const url = await calendar();
  for (let i = 0; i < 7; i++) {
    await andrea.put(`${url}/marks`, { days: [`2026-12-2${i}`], status: 'free' });
    env.clock.now = new Date(env.clock.now.getTime() + 5 * 60_000);
  }
  await Promise.all([env.cron(), env.cron()]);
  assert.deepEqual((await read(xaime)).map(([t]) => t), ['andrea marcou 7 días libres no calendario «Verán»']);
});

test('votos: uno con su nombre, varios juntos, y nada si se deshace o se borra la quedada', async () => {
  const url = await calendar();
  const propose = async (day: string, title: string) => (await xaime.post(`${url}/meetups`, { day, title })).json.id as number;
  const [cea, praia] = [await propose('2026-12-24', 'Cea'), await propose('2026-12-26', 'Praia')];
  await read(andrea);
  await read(juan);
  const vote = (c: Client, id: number, answer: string | null) => c.put(`${url}/meetups/${id}/vote`, { answer });

  await vote(andrea, cea, 'no');
  await vote(andrea, cea, 'yes');
  await vote(juan, cea, 'yes');
  await vote(juan, cea, null);
  await pass(11);
  assert.deepEqual(await read(xaime), [['andrea vai a «Cea»', 'Verán · 24/12/2026']]);
  await read(juan);

  await vote(andrea, cea, 'no');
  await vote(andrea, praia, 'yes');
  await pass(11);
  assert.deepEqual(await read(xaime), [['andrea votou en 2 quedadas de «Verán»', 'Vai: «Praia» (26/12/2026). Non vai: «Cea» (24/12/2026).']]);
  await read(juan);

  await vote(xaime, praia, 'no');
  await xaime.del(`${url}/meetups/${praia}`);
  await pass(11);
  assert.deepEqual(await read(juan), [['Cambios en «Verán»', 'xaime borrou a quedada «Praia» (26/12/2026).']]);
});

test('el admin de la app cambia lo de otro: se dice de quién es', async () => {
  const url = await calendar();
  await root.put(`${url}/marks`, { days: ['2026-12-20'], status: 'busy', userId: ids.andrea });
  await pass(11);
  assert.deepEqual(await read(andrea), [['root cambiou os días de andrea no calendario «Verán»', 'Ocupado: 20/12/2026.']]);
});

test('bloqueos: quien bloqueó a alguien no recibe su actividad en los calendarios', async () => {
  const url = await calendar();
  await juan.post('/api/blocks', { username: 'andrea' });
  await andrea.put(`${url}/marks`, { days: ['2026-12-20'], status: 'free' });
  await pass(11);
  assert.deepEqual(await read(juan), []);
  assert.equal((await read(xaime)).length, 1);
});

test('miembros, nombre y borrado del grupo', async () => {
  const url = await calendar();
  await xaime.patch(url, { name: 'Verán 27' });
  await xaime.patch(`${url}/members/${ids.andrea}`, { isAdmin: true });
  await xaime.del(`${url}/members/${ids.juan}`);
  assert.deepEqual(await read(juan), [['Verán', 'xaime quitoute.']].map(([t, b]) => [`${t} 27`, b]), 'al momento: ya no es miembro');
  await pass(11);
  assert.deepEqual(await read(andrea), [['Cambios en «Verán 27»', 'xaime quitou a juan. xaime nomeou administrador a andrea. xaime cambiou o nome: antes era «Verán».']]);
  assert.deepEqual(await read(juan), []);

  await andrea.put(`${url}/marks`, { days: ['2026-12-20'], status: 'free' });
  await xaime.del(url);
  assert.deepEqual(await read(andrea), [['Verán 27', 'xaime borrouno.']]);
  assert.equal(await queued(), 0, 'la cola se va con el grupo: el id se reutiliza');
});

test('al aceptar, se entera el resto; quien invitó, solo por la respuesta', async () => {
  const url = await calendar();
  await xaime.addMembers(url, ids.root);
  await pass(11);
  assert.deepEqual(await read(andrea), [['Cambios en «Verán»', 'root entrou.']]);
  assert.deepEqual(await read(xaime), []);
});

test('al eliminar la cuenta se avisa a los demás del grupo', async () => {
  await calendar();
  assert.equal((await juan.post('/api/me/delete', { username: 'juan' })).status, 204);
  assert.deepEqual(await read(andrea), [['Cambios en «Verán»', 'juan eliminou a súa conta.']]);
});

test('bote público: gastos agrupados para todos, cada uno con su parte; crear y borrar se anulan', async () => {
  const url = await pot('public');
  await expense(xaime, url, 'Cea', 3000, [ids.xaime, ids.andrea], ids.xaime);
  await expense(xaime, url, 'Taxi', 1000, [ids.xaime, ids.andrea], ids.xaime);
  await xaime.del(`${url}/expenses/${await expense(xaime, url, 'Erro', 500, [ids.andrea], ids.xaime)}`);
  await pass(11);
  const total = `Total ${eur(4000)}: «Cea» (${eur(3000)}) e «Taxi» (${eur(1000)}).`;
  assert.deepEqual(await read(andrea), [['xaime apuntou 2 gastos en «Viaxe»', `${total} A túa parte: ${eur(2000)}.`]]);
  assert.deepEqual(await read(juan), [['xaime apuntou 2 gastos en «Viaxe»', total]]);
});

test('pagos del bote: a todos en uno público, a las dos partes en uno privado; pagar y desmarcar se anulan', async () => {
  for (const visibility of ['public', 'private'] as const) {
    const url = await pot(visibility);
    await expense(xaime, url, 'Cea', 3000, [ids.andrea], ids.xaime);
    await pass(11);
    for (const c of [xaime, andrea, juan]) await read(c);
    const settle = () => andrea.post(`${url}/settle`, { from: ids.andrea, to: ids.xaime, amountCents: 3000 });
    const s = await settle();
    await andrea.del(`${url}/expenses/${s.json.id}`);
    await pass(11);
    assert.deepEqual(await read(xaime), []);
    await settle();
    await pass(11);
    const notice = [['Pagamento en «Viaxe»', `andrea pagou ${eur(3000)} a xaime.`]];
    assert.deepEqual(await read(xaime), notice);
    assert.deepEqual(await read(juan), visibility === 'public' ? notice : [], visibility);
  }
});

test('bote privado: nadie se entera de gastos que no ve', async () => {
  const url = await pot('private');
  const edit = (id: number, title: string, userIds: number[]) =>
    xaime.patch(`${url}/expenses/${id}`, { title, day: '2026-12-14', amountCents: 2000, paidBy: ids.xaime, split: { mode: 'equal', userIds } });
  const id = await expense(xaime, url, 'Agasallo', 2000, [ids.andrea], ids.xaime);
  await pass(11);
  assert.deepEqual(await read(juan), []);
  assert.equal((await read(andrea)).length, 1);

  // Andrea sale: no llega a ver el título nuevo. Juan entra.
  await edit(id, 'Segredo', [ids.juan]);
  await pass(11);
  assert.deepEqual(await read(andrea), [['Gasto cambiado en «Viaxe»', 'xaime quitoute de «Agasallo».']]);
  assert.deepEqual(await read(juan), [['Gasto cambiado en «Viaxe»', `xaime cambiou «Segredo» (${eur(2000)}). A túa parte: ${eur(2000)}.`]]);

  // Público al crearlo y privado al avisar: manda lo de ahora.
  await xaime.patch(url, { visibility: 'public' });
  await read(andrea);
  await expense(xaime, url, 'Outro', 1000, [ids.juan], ids.xaime);
  await xaime.patch(url, { visibility: 'private' });
  await read(andrea);
  await pass(11);
  assert.deepEqual(await read(andrea), []);
});

test('subscripciones: los administradores nombrados reciben los pagos, los demás participantes no', async () => {
  const p = (await xaime.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 1,
    shares: [{ userId: ids.andrea, kind: 'fixed', value: 400 }, { userId: ids.juan, kind: 'fixed', value: 300 }],
  })).json;
  await xaime.patch(`/api/products/${p.id}/members/${ids.andrea}`, { isAdmin: true });
  assert.deepEqual(await read(andrea), [['xaime nomeoute administrador de Netflix', 'Podes editala e ver o que debe cada un.']]);
  await read(xaime);
  const share = (id: number) => p.shares.find((s: { user: { id: number } }) => s.user.id === id).id;
  await juan.post(`/api/shares/${share(ids.juan)}/advance`, { months: 1 });
  await pass(11);
  assert.deepEqual((await read(andrea)).map(([t]) => t), ['juan pagou por adiantado de Netflix']);
  assert.deepEqual((await read(xaime)).map(([t]) => t), ['juan pagou por adiantado de Netflix']);
  await xaime.post(`/api/shares/${share(ids.juan)}/advance`, { amountCents: 100 });
  await pass(11);
  assert.deepEqual((await read(andrea)).map(([t]) => t), ['xaime rexistrou un pagamento por adiantado de juan']);
  await read(juan);
  await andrea.post(`/api/shares/${share(ids.andrea)}/advance`, { months: 1 });
  await pass(11);
  assert.deepEqual(await read(juan), []);
});

test('configurar: lo desactivado queda en el historial, leído y sin push; el admin también lo cambia', async () => {
  const url = await calendar();
  const settings = '/api/me/notification-settings';
  const before = (await juan.get(settings)).json.topics;
  assert.ok(Object.keys(before).length >= 12 && Object.values(before).every((on) => on === true));
  assert.equal((await juan.put(settings, { topic: 'calendar_days', enabled: false })).status, 204);
  assert.equal((await juan.put(settings, { topic: 'calendar_days', enabled: false })).status, 204);
  assert.equal((await juan.put(settings, { topic: 'admin_message', enabled: false })).json.error.code, 'invalid_topic');
  assert.equal((await juan.put(settings, { topic: 'vpn', enabled: 'no' })).json.error.code, 'invalid_enabled');
  assert.equal((await juan.get(settings)).json.topics.calendar_days, false);
  assert.equal((await xaime.get(settings)).json.topics.calendar_days, true);

  await andrea.put(`${url}/marks`, { days: ['2026-12-20'], status: 'free' });
  await pass(11);
  assert.equal((await juan.get('/api/me')).json.unreadNotifications, 0);
  assert.equal((await xaime.get('/api/me')).json.unreadNotifications, 1);
  assert.equal((await read(juan)).length, 1);

  const admin = `/api/admin/users/${ids.juan}/notification-settings`;
  assert.equal((await andrea.get(admin)).status, 403);
  assert.equal((await andrea.put(admin, { topic: 'calendar_days', enabled: true })).status, 403);
  assert.equal((await root.get(admin)).json.topics.calendar_days, false);
  assert.equal((await root.put(admin, { topic: 'calendar_days', enabled: true })).status, 204);
  assert.equal((await juan.get(settings)).json.topics.calendar_days, true);
});
