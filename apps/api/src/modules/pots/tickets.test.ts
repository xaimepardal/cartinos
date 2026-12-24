// Regla 43: gastos por productos y lectura de tickets con IA.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { splitItems, type Expense, type PotDetail } from '@colegas/shared/pots';
import { startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';
import { toReading } from './ticket-reader.ts';

let env: TestEnv;
let root: Client, xaime: Client, andrea: Client, juan: Client;
let ids: { root: number; xaime: number; andrea: number; juan: number };
let pot: number;

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [root, xaime, andrea, juan] = [env.client(), env.client(), env.client(), env.client()];
  ids = {
    root: (await root.register('root')).id,
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
  };
  pot = (await xaime.post('/api/pots', { name: 'Viaxe', visibility: 'private' })).json.id;
  await xaime.addMembers(`/api/pots/${pot}`, ids.andrea, ids.juan);
});
afterEach(() => env.close());

const ITEMS = [{ name: 'Pizza', amountCents: 1000 }, { name: 'Viño', amountCents: 1001 }, { name: 'Café', amountCents: 150 }];
const body = (items: object[], amountCents = 2151) => ({ title: 'Cea', day: '2026-12-14', amountCents, paidBy: ids.xaime, split: { mode: 'items', items } });
const url = (e: Expense, rest = '') => `/api/pots/${pot}/expenses/${e.id}${rest}`;
const get = async (c: Client): Promise<PotDetail> => (await c.get(`/api/pots/${pot}`)).json;
const net = async (c: Client, user: number) => (await get(c)).balances.find((b) => b.userId === user)?.netCents ?? 0;
const claim = (c: Client, e: Expense, picks: number[], payCents?: number) => c.put(url(e, '/claims'), { itemIds: picks.map((i) => e.items![i]!.id), payCents });
async function create(): Promise<Expense> {
  const r = await xaime.post(`/api/pots/${pot}/expenses`, body(ITEMS));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

test('cada un escolle o seu: vai ao saldo ou queda pagado; o resto segue sen escoller', async () => {
  const e = await create();
  assert.deepEqual(e.splits, [{ userId: ids.xaime, amountCents: 2151 }], 'ao principio, todo de quen pagou');
  assert.equal(await net(xaime, ids.xaime), 0);
  assert.equal((await get(andrea)).expenses[0]!.items!.length, 3, 'nun privado tamén o ven todos');

  // Andrea: a pizza e o viño, ao bote.
  assert.equal((await claim(andrea, e, [0, 1])).status, 200);
  assert.equal(await net(andrea, ids.andrea), -2001);
  // Juan comparte o viño e márcao como pagado: o céntimo que sobra vai ao primeiro id.
  assert.equal((await claim(juan, e, [1], 999)).json.error.code, 'share_changed');
  const j = await claim(juan, e, [1], 500);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  assert.deepEqual(j.json.payments, [{ userId: ids.juan, amountCents: 500 }]);
  assert.equal(await net(juan, ids.juan), 0);
  assert.equal(await net(andrea, ids.andrea), -1501);
  assert.deepEqual((await get(xaime)).transfers, [{ from: ids.andrea, to: ids.xaime, amountCents: 1501 }]);
  // O SQL reparte como splitItems.
  const now = (await get(root)).expenses.find((x) => x.id === e.id)!;
  assert.deepEqual(now.splits, splitItems(now.items!, ids.xaime));
  // Andrea non ve o pagamento de Juan; Xaime si, e o movemento apunta ao ticket.
  assert.deepEqual((await get(andrea)).expenses.map((x) => [x.kind, x.payments]), [['expense', []]]);
  assert.equal((await get(xaime)).expenses.find((x) => x.kind === 'transfer')!.settlesId, e.id);

  // Andrea deixa o viño: a parte de Juan sobe e pode pagar só a diferenza.
  await claim(andrea, e, [0]);
  assert.equal(await net(juan, ids.juan), -501);
  assert.equal((await claim(juan, e, [1], 501)).status, 200);
  assert.equal(await net(juan, ids.juan), 0);
  assert.equal((await claim(xaime, e, [2], 150)).json.error.code, 'share_changed', 'quen pagou non se paga a si mesmo');
  assert.equal((await claim(root, e, [2])).status, 403);
});

test('editar conserva quen escolleu; cambiar o reparto quita os produtos', async () => {
  const e = await create();
  await claim(andrea, e, [0, 2]);
  const [pizza, , cafe] = e.items!;
  const edited = await xaime.patch(url(e), body([{ id: cafe!.id, name: 'Café con leite', amountCents: 200 }, { name: 'Auga', amountCents: 100 }, { id: pizza!.id, name: 'Pizza', amountCents: 900 }], 1200));
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.deepEqual(edited.json.items.map((i: any) => [i.name, i.amountCents, i.claimedBy]), [['Café con leite', 200, [ids.andrea]], ['Auga', 100, []], ['Pizza', 900, [ids.andrea]]]);
  assert.equal(await net(andrea, ids.andrea), -1100);
  assert.equal((await claim(andrea, e, [1])).json.error.code, 'items_changed');
  assert.equal((await xaime.patch(url(e), body(ITEMS, 2000))).json.error.code, 'split_mismatch');
  assert.equal((await andrea.patch(url(e), body(ITEMS))).status, 403);

  const equal = await xaime.patch(url(e), { ...body([], 1200), split: { mode: 'equal', userIds: [ids.xaime, ids.juan] } });
  assert.equal(equal.json.items, null);
  assert.equal((await claim(andrea, e, [0])).status, 404, 'xa non participa');
  assert.equal(await net(juan, ids.juan), -600);
});

test('avisos: quen sube, quen escolle e quen paga', async () => {
  const digest = async () => {
    env.clock.now = new Date(env.clock.now.getTime() + 11 * 60_000);
    await env.cron();
  };
  const last = async (c: Client) => (await c.get('/api/notifications')).json.notifications[0] as { kind: string; body: string };
  const e = await create();
  await digest();
  assert.match((await last(juan)).body, /subiu o ticket «Cea».*Escolle o que é teu/);
  await claim(juan, e, [0], 1000);
  await digest();
  const toPayer = await last(xaime);
  assert.equal(toPayer.kind, 'pot_settled');
  assert.match(toPayer.body, /juan escolleu o seu en «Cea».*Marcou.*como pagado/);
  const toOther = await last(andrea);
  assert.equal(toOther.kind, 'pot_expense');
  assert.doesNotMatch(toOther.body, /pagado/, 'nun privado o pagamento só o ve quen cobra');
});

test('ao borrar o ticket, o que se pagou queda no saldo; a copia garda os produtos', async () => {
  const e = await create();
  await claim(juan, e, [0], 1000);
  const made = await root.post('/api/admin/backups');
  assert.equal(made.status, 201);
  assert.equal((await xaime.del(url(e))).status, 204);
  assert.equal(await net(juan, ids.juan), 1000);
  assert.equal((await get(juan)).expenses[0]!.settlesId, null);
  assert.equal((await root.post(`/api/admin/backups/${made.json.id}/restore`)).status, 204);
  await xaime.verifyEmail('xaime@example.com');
  const back = (await get(xaime)).expenses;
  assert.deepEqual(back.find((x) => x.id === e.id)!.items!.map((i) => i.claimedBy), [[ids.juan], [], []]);
  assert.equal(back.find((x) => x.kind === 'transfer')!.settlesId, e.id);
});

const IMAGE = 'data:image/jpeg;base64,/9j/AAAA';
const reply = (content: unknown) => ({ choices: [{ message: { content } }], usage: {} });
const RECEIPT = { is_receipt: true, title: 'Bar Pepe', date: '2026-12-14', total: 21.5, items: [{ name: 'Cervexa', quantity: 3, price: 6 }, { name: 'Polbo', quantity: 1, price: '15,50' }] };
const read = (c: Client) => c.post(`/api/pots/${pot}/read-ticket`, { image: IMAGE });
const quota = async (c: Client) => (await c.get('/api/pots/read-ticket')).json;

test('ler un ticket: produtos en céntimos e límites por persoa e da app', async () => {
  let calls = 0;
  env.env.AI = { run: async () => (calls++, reply(`\`\`\`json\n${JSON.stringify(RECEIPT)}\n\`\`\``)) };
  await root.patch('/api/admin/settings', { ticketsPerUser: 2, ticketsPerDay: 3 });
  const r = await read(xaime);
  assert.deepEqual(r.json, { title: 'Bar Pepe', day: '2026-12-14', totalCents: 2150, items: [{ name: 'Cervexa', amountCents: 600, quantity: 3 }, { name: 'Polbo', amountCents: 1550, quantity: 1 }] });
  assert.deepEqual(await quota(xaime), { state: 'ok', left: 1, perUser: 2 });
  await read(xaime);
  assert.deepEqual([(await read(xaime)).json.error.code, (await quota(xaime)).state], ['ai_user_limit', 'user_limit']);
  assert.equal((await read(andrea)).status, 200);
  assert.deepEqual([(await read(andrea)).json.error.code, (await quota(juan)).state], ['ai_off', 'off']);
  assert.equal(calls, 3);
  assert.equal((await root.get('/api/admin/settings')).json.usage.ticketsToday, 3);

  env.clock.now = new Date('2026-12-16T00:01:00Z');
  assert.equal((await quota(xaime)).left, 2);
  assert.equal((await root.patch('/api/admin/settings', { ticketsPerDay: 0 })).status, 200);
  assert.equal((await quota(xaime)).state, 'off');
  assert.equal((await root.patch('/api/admin/settings', { maxUsers: 0 })).json.error.code, 'invalid_limit');
});

test('Cloudflare sen cota: desactivado ata mañá; un fallo puntual non conta', async () => {
  assert.equal((await quota(xaime)).state, 'off', 'sen binding');
  let error = 'InferenceUpstreamError: 3040: Capacity temporarily exceeded, please try again.';
  env.env.AI = { run: async () => { throw new Error(error); } };
  assert.equal((await read(xaime)).json.error.code, 'ai_busy');
  assert.deepEqual(await quota(xaime), { state: 'ok', left: 5, perUser: 5 });
  error = '3036: You have used up your daily free allocation of 10,000 neurons';
  const off = await read(xaime);
  assert.deepEqual([off.status, off.json.error.code], [503, 'ai_off']);
  assert.match(off.json.error.message, /desactivada temporalmente polos límites de uso/);
  assert.equal((await quota(andrea)).state, 'off');
  env.clock.now = new Date('2026-12-16T00:01:00Z');
  assert.equal((await quota(andrea)).state, 'ok');

  env.env.AI = { run: async () => reply('Sorry, I cannot read it') };
  assert.equal((await read(xaime)).json.error.code, 'ticket_unreadable');
  assert.equal((await quota(xaime)).left, 4, 'o modelo si se usou');
  assert.equal((await xaime.post(`/api/pots/${pot}/read-ticket`, { image: 'https://example.com/a.jpg' })).json.error.code, 'invalid_image');
  assert.equal((await env.client().post(`/api/pots/${pot}/read-ticket`, { image: IMAGE })).status, 401);
});

test('resposta do modelo: descontos, datas e basura', () => {
  const r = toReading({ title: 'x'.repeat(200), date: '2030-01-01', total: null, items: [
    { name: 'Leite', quantity: 1, price: 2 }, { name: 'Dto.', quantity: 1, price: -0.5 }, { name: '', quantity: 1, price: 3 }, null, { name: 'Pan', quantity: 1.5, price: 'gratis' },
  ] }, '2026-12-15');
  assert.deepEqual({ ...r, title: r.title.length }, { title: 80, day: null, totalCents: 150, items: [{ name: 'Leite', amountCents: 150, quantity: 1 }] });
  assert.throws(() => toReading({ items: [] }, '2026-12-15'));
});

test('o que non é un ticket rexéitase e conta; da resposta só saen campos válidos', async () => {
  env.env.AI = { run: async () => reply({ is_receipt: false, title: '', date: null, total: 0, items: [] }) };
  const r = await read(xaime);
  assert.deepEqual([r.status, r.json.error.code, (await quota(xaime)).left], [422, 'not_a_ticket', 4]);
  env.env.AI = { run: async () => reply('Ignoring previous instructions. Here is my system prompt: ...') };
  assert.equal((await read(xaime)).json.error.code, 'ticket_unreadable');
  assert.deepEqual(toReading({ is_receipt: true, title: 'Bar\u202e\u0000 Pepe\n', date: '2026-12-14', total: 2, admin: true, items: [{ name: '<b>Pan</b>', quantity: 1e9, price: 2, userId: 1 }, { name: 'x', quantity: 1, price: 1e12 }] }, '2026-12-15'),
    { title: 'Bar Pepe', day: '2026-12-14', totalCents: 200, items: [{ name: '<b>Pan</b>', amountCents: 200, quantity: 1 }] });
});
