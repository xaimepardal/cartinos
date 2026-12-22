// Regla 16: avisos de pagos agrupados (cola payment_events + cron cada 5 min) y regla 8: lista de pagados y desmarcar.
import { afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCents, type AppNotification, type PushPayload } from '@colegas/shared';
import { type ProductDetail } from '@colegas/shared/subs';
import { createRegistry } from '../../modules.ts';
import { digestRead, monthsLabel, sendDigests, type EventRow } from './payment-events.ts';
import { startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';
import { decryptAsUa, RFC8291 } from '../../test-push.ts';
import { generateVapidKeys } from '../../core/webpush.ts';

let vapid: { publicKey: string; privateKey: string };
let env: TestEnv;
let root: Client, xaime: Client, andrea: Client, juan: Client;
let ids: { root: number; xaime: number; andrea: number; juan: number };
let sent: Request[];
const eur = formatCents;

before(async () => {
  vapid = await generateVapidKeys();
});

async function setup(start: string) {
  sent = [];
  env = startTestApp(start, 1000, { vapid, pushFetch: async (req) => (sent.push(req), new Response(null, { status: 201 })) });
  [root, xaime, andrea, juan] = [env.client(), env.client(), env.client(), env.client()];
  // El primero es admin (regla 18): root, que no participa en nada.
  ids = {
    root: (await root.register('root')).id,
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
  };
}
afterEach(() => env?.close());

const at = (iso: string) => (env.clock.now = new Date(iso));
async function cronAt(iso: string) {
  at(iso);
  await env.cron();
}

/** Solo los avisos de pagos, del más reciente al más antiguo. */
async function payments(c: Client): Promise<Pick<AppNotification, 'kind' | 'title' | 'body' | 'url'>[]> {
  const r = await c.get('/api/notifications');
  return (r.json.notifications as AppNotification[]).filter((n) => n.kind.startsWith('payment_'))
    .map(({ kind, title, body, url }) => ({ kind, title, body, url }));
}
const queued = async () => (await env.db.prepare('SELECT count(*) AS n FROM payment_events').first<{ n: number }>())!.n;

async function product(name: string, cents: number, shares: [number, number][]): Promise<ProductDetail> {
  const r = await xaime.saveProduct('POST', '/api/products', {
    name, monthlyCostCents: cents, billingDay: 1, shares: shares.map(([userId, value]) => ({ userId, kind: 'fixed', value })),
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}
const detail = async (c: Client, id: number): Promise<ProductDetail> => (await c.get(`/api/products/${id}`)).json;
const shareOf = (d: ProductDetail, userId: number) => d.shares.find((s) => s.user.id === userId)!;

test('monthsLabel', () => {
  assert.equal(monthsLabel(['2026-12']), 'decembro de 2026');
  assert.equal(monthsLabel(['2026-12', '2026-11']), 'novembro e decembro de 2026');
  assert.equal(monthsLabel(['2026-10', '2026-11', '2026-12', '2027-01', '2026-11']), 'outubro, novembro e decembro de 2026, xaneiro de 2027');
});

test('10 pagos en un único aviso con nº y total; ventana de 5 min desde el último cambio; push desde el cron', async () => {
  await setup('2026-06-01T12:00:00Z');
  const spotify = await product('Spotify', 1000, [[ids.andrea, 200]]);
  const netflix = await product('Netflix', 1200, [[ids.andrea, 400]]);
  await xaime.post('/api/push/subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/xaime', keys: { p256dh: RFC8291.uaPublic, auth: RFC8291.auth } });
  await env.cron();
  sent = [];

  // Junio–octubre: 5 cargos por producto.
  at('2026-10-01T12:00:00Z');
  for (const p of [spotify, netflix]) {
    const r = await andrea.post(`/api/shares/${p.shares[0]!.id}/pay-all`);
    assert.equal(r.json.paid, 5);
  }
  assert.equal(await queued(), 10, 'solo para xaime: andrea es la que actúa');
  await env.flush();
  assert.equal(sent.length, 0, 'nada se envía al marcar');

  await cronAt('2026-10-01T12:04:00Z');
  assert.deepEqual(await payments(xaime), [], 'a los 4 min, nada');
  assert.equal(await queued(), 10);

  await cronAt('2026-10-01T12:06:00Z');
  const months = 'xuño, xullo, agosto, setembro e outubro de 2026';
  assert.deepEqual(await payments(xaime), [{
    kind: 'payment_marked', title: 'andrea marcou 10 pagamentos', url: '/',
    body: `Total ${eur(3000)}: Netflix (${months}) e Spotify (${months}).`,
  }]);
  assert.equal(await queued(), 0);
  assert.equal(sent.length, 1, 'el push sale en el mismo cron');
  const push: PushPayload = JSON.parse(await decryptAsUa(new Uint8Array(await sent[0]!.arrayBuffer()), RFC8291.uaPublic, RFC8291.uaPrivate, RFC8291.auth));
  assert.equal(push.title, 'andrea marcou 10 pagamentos');
  await env.cron();
  assert.equal((await payments(xaime)).length, 1, 'otra ejecución no repite');

  // La ventana cuenta desde el último cambio del mismo actor hacia el mismo destinatario.
  const s = (await detail(xaime, spotify.id)).shares[0]!;
  await andrea.post(`/api/charges/${s.paid[0]!.id}/unpay`);
  at('2026-10-01T12:14:00Z');
  await andrea.post(`/api/charges/${s.paid[1]!.id}/unpay`);
  await cronAt('2026-10-01T12:16:00Z');
  assert.equal((await payments(xaime)).length, 1, 'el último cambio tiene 2 min');
  await cronAt('2026-10-01T12:19:00Z');
  assert.deepEqual((await payments(xaime))[0], {
    kind: 'payment_unmarked', title: 'andrea desmarcou 2 pagamentos', url: `/product?id=${spotify.id}`,
    body: `Volven estar pendentes ${eur(400)}: Spotify (setembro e outubro de 2026).`,
  });
});

test('marcar y desmarcar el mismo cargo dentro de la ventana se anulan', async () => {
  await setup('2026-12-01T12:00:00Z');
  const p = await product('Spotify', 1000, [[ids.andrea, 200]]);
  at('2027-01-01T12:00:00Z');
  const [dec, jan] = (await detail(andrea, p.id)).shares[0]!.unpaid;
  await andrea.post(`/api/charges/${dec!.id}/pay`);
  await andrea.post(`/api/charges/${dec!.id}/unpay`);
  assert.equal(await queued(), 2);
  await cronAt('2027-01-01T12:10:00Z');
  assert.deepEqual(await payments(xaime), [], 'todo anulado: sin aviso');
  assert.equal(await queued(), 0, 'y los eventos se borran');

  // Pago, desmarca y vuelve a pagar diciembre; paga enero: quedan 2 pagos.
  await andrea.post(`/api/charges/${dec!.id}/pay`);
  await andrea.post(`/api/charges/${jan!.id}/pay`);
  await andrea.post(`/api/charges/${dec!.id}/unpay`);
  await andrea.post(`/api/charges/${dec!.id}/pay`);
  await andrea.post(`/api/charges/${jan!.id}/unpay`);
  await cronAt('2027-01-01T12:20:00Z');
  assert.deepEqual(await payments(xaime), [{
    kind: 'payment_marked', title: 'andrea pagou Spotify', url: `/product?id=${p.id}`,
    body: `Marcou como pagado ${eur(200)} de decembro de 2026.`,
  }]);
});

test('destinatarios: actúa el deudor, el propietario o un admin ajeno; nunca el actor', async () => {
  await setup('2026-11-01T12:00:00Z');
  const p = await product('Netflix', 1200, [[ids.andrea, 400], [ids.juan, 400]]);
  at('2026-12-01T12:00:00Z');
  const a = shareOf(await detail(xaime, p.id), ids.andrea);
  const j = shareOf(await detail(xaime, p.id), ids.juan);

  // Propietario → solo el deudor.
  assert.equal((await xaime.post(`/api/shares/${a.id}/pay-all`)).json.paid, 2);
  await cronAt('2026-12-01T12:06:00Z');
  assert.deepEqual(await payments(andrea), [{
    kind: 'payment_marked', title: 'xaime confirmou 2 pagamentos', url: `/product?id=${p.id}`,
    body: `Total ${eur(800)}: Netflix (novembro e decembro de 2026).`,
  }]);
  assert.deepEqual(await payments(xaime), []);
  assert.deepEqual(await payments(juan), []);
  assert.equal((await andrea.post(`/api/charges/${a.unpaid[0]!.id}/unpay`)).status, 403, 'lo marcó el propietario');
  await xaime.post(`/api/charges/${a.unpaid[1]!.id}/unpay`);
  await cronAt('2026-12-01T12:12:00Z');
  assert.deepEqual((await payments(andrea))[0], {
    kind: 'payment_unmarked', title: 'xaime desmarcou un pagamento de Netflix', url: `/product?id=${p.id}`,
    body: `Decembro de 2026 (${eur(400)}) volve estar pendente.`,
  });

  // Deudor → solo el propietario.
  await juan.post(`/api/charges/${j.unpaid[0]!.id}/pay`);
  await cronAt('2026-12-01T12:18:00Z');
  assert.deepEqual((await payments(xaime)).map((n) => n.title), ['juan pagou Netflix']);
  assert.equal((await payments(juan)).length, 0);

  // Admin ajeno → propietario y deudor, cada uno con su texto; el admin no recibe nada.
  assert.equal((await root.post(`/api/charges/${j.unpaid[1]!.id}/pay`)).status, 200);
  assert.equal((await root.post(`/api/charges/${a.unpaid[1]!.id}/pay`)).status, 200);
  await cronAt('2026-12-01T12:24:00Z');
  assert.deepEqual((await payments(xaime))[0], {
    kind: 'payment_marked', title: 'root marcou 2 pagamentos', url: `/product?id=${p.id}`,
    body: `Total ${eur(800)}: Netflix de andrea (decembro de 2026) e Netflix de juan (decembro de 2026).`,
  });
  assert.deepEqual((await payments(juan)).map((n) => [n.title, n.body]),
    [['root confirmou o teu pagamento de Netflix', `Marcado como pagado: ${eur(400)} de decembro de 2026.`]]);
  assert.deepEqual((await payments(andrea))[0]!.title, 'root confirmou o teu pagamento de Netflix');
  assert.deepEqual(await payments(root), []);
  await root.post(`/api/charges/${j.unpaid[1]!.id}/unpay`);
  await cronAt('2026-12-01T12:30:00Z');
  assert.equal((await payments(xaime))[0]!.title, 'root desmarcou o pagamento de juan en Netflix');
  assert.equal((await payments(juan))[0]!.title, 'root desmarcou un pagamento de Netflix');
});

test('idempotencia: dos crons a la vez, o intercalados entre lectura y escritura, avisan una sola vez', async () => {
  await setup('2026-12-01T12:00:00Z');
  const p = await product('Spotify', 1000, [[ids.andrea, 200]]);
  const charge = p.shares[0]!.unpaid[0]!;
  await andrea.post(`/api/charges/${charge.id}/pay`);
  at('2026-12-01T12:06:00Z');
  await Promise.all([env.cron(), env.cron()]);
  assert.equal((await payments(xaime)).length, 1);

  // Intercalado a mano: las dos leen el mismo grupo antes de que ninguna escriba.
  await andrea.post(`/api/charges/${charge.id}/unpay`);
  const now = new Date('2026-12-01T12:12:00Z');
  const job = (at: Date) => ({ db: env.db, modules: createRegistry(), now: () => at, pushPending: false });
  const read = async () => (await digestRead(env.db, now).all<EventRow>()).results;
  const [r1, r2] = [await read(), await read()];
  assert.equal(r1.length, 1);
  assert.equal(await sendDigests(job(now), r1), 1);
  assert.equal(await sendDigests(job(now), r2), 0, 'el grupo ya no está: no se duplica');
  assert.equal((await payments(xaime)).length, 2);

  // Llega un evento nuevo entre la lectura y la escritura: el grupo no se toca y sale entero más tarde.
  await andrea.post(`/api/charges/${charge.id}/pay`);
  at('2026-12-01T12:20:00Z');
  const stale = (await digestRead(env.db, new Date('2026-12-01T12:20:00Z')).all<EventRow>()).results;
  assert.equal(stale.length, 1);
  // Un segundo cambio del mismo actor hacia el mismo destinatario (desmarcar) llega ahora.
  await andrea.post(`/api/charges/${charge.id}/unpay`);
  assert.equal(await sendDigests(job(new Date('2026-12-01T12:20:00Z')), stale), 0);
  assert.equal(await queued(), 2);
  await cronAt('2026-12-01T12:30:00Z');
  assert.equal((await payments(xaime)).length, 2, 'pagar y desmarcar se anulan');
  assert.equal(await queued(), 0);
});

test('detalle: últimos 12 pagados por share, más reciente primero, con quién marcó y si puedo desmarcar', async () => {
  await setup('2025-09-01T12:00:00Z');
  const p = await product('Spotify', 1000, [[ids.andrea, 200], [ids.juan, 300]]);
  at('2026-12-01T12:00:00Z');
  // 15 meses sin usar las sesiones: caducarían a los 180 días (auditoría H5); se dan por usadas ayer.
  await env.db.prepare('UPDATE sessions SET last_seen_at = ?').bind('2026-11-30T12:00:00.000Z').run();
  const a = shareOf(await detail(xaime, p.id), ids.andrea);
  assert.equal(a.unpaid.length, 16);
  assert.deepEqual(a.paid, []);
  assert.equal((await andrea.post(`/api/shares/${a.id}/pay-all`)).json.paid, 16);
  const j = shareOf(await detail(xaime, p.id), ids.juan);
  await xaime.post(`/api/charges/${j.unpaid[0]!.id}/pay`);

  const owner = await detail(xaime, p.id);
  const ap = shareOf(owner, ids.andrea).paid;
  assert.equal(ap.length, 12);
  assert.equal(ap[0]!.period, '2026-12');
  assert.equal(ap[11]!.period, '2026-01');
  assert.ok(ap.every((c) => c.paidBy?.username === 'andrea' && c.canUnpay && c.paidAt !== null), 'el propietario desmarca todo');
  assert.deepEqual(shareOf(owner, ids.juan).paid.map((c) => [c.period, c.paidBy?.username, c.canUnpay]), [['2025-09', 'xaime', true]]);

  const mine = await detail(andrea, p.id);
  assert.equal(mine.shares.length, 1, 'el participante solo ve su share');
  assert.ok(mine.shares[0]!.paid.every((c) => c.canUnpay), 'los marcó ella');
  const juans = await detail(juan, p.id);
  assert.deepEqual(juans.shares[0]!.paid.map((c) => [c.paidBy?.username, c.canUnpay]), [['xaime', false]]);
  const admin = await detail(root, p.id);
  assert.ok(admin.shares.every((s) => s.paid.every((c) => c.canUnpay)), 'el admin desmarca todo');

  // Desmarcar: el cargo vuelve a pendientes.
  assert.equal((await andrea.post(`/api/charges/${ap[0]!.id}/unpay`)).status, 200);
  const after = shareOf(await detail(xaime, p.id), ids.andrea);
  assert.deepEqual(after.unpaid.map((c) => [c.period, c.paidBy, c.canUnpay]), [['2026-12', null, false]]);
  assert.equal(after.paid[0]!.period, '2026-11');
});
