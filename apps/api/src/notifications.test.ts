import { afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCents, type AppNotification, type NotificationListResponse, type ProductDetail, type PushPayload } from '@cartinos/shared';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';
import { decryptAsUa, RFC8291 } from './test-push.ts';
import { generateVapidKeys } from './webpush.ts';

let vapid: { publicKey: string; privateKey: string };
let env: TestEnv;
let xaime: Client, andrea: Client, juan: Client;
let ids: { xaime: number; andrea: number; juan: number };
/** Respuestas del servicio push simulado por endpoint (por defecto 201) y peticiones recibidas. */
let pushStatus: Map<string, number>;
let sent: Request[];

before(async () => {
  vapid = await generateVapidKeys();
});

async function setup(start: string) {
  pushStatus = new Map();
  sent = [];
  env = startTestApp(start, 1000, {
    vapid,
    pushFetch: async (req) => {
      sent.push(req);
      return new Response(null, { status: pushStatus.get(req.url) ?? 201 });
    },
  });
  [xaime, andrea, juan] = [env.client(), env.client(), env.client()];
  ids = {
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
  };
}
afterEach(() => env.close());

const ANDREA_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/andrea';
const subscribe = (c: Client, endpoint: string) =>
  c.post('/api/push/subscriptions', { endpoint, keys: { p256dh: RFC8291.uaPublic, auth: RFC8291.auth } });

async function list(c: Client, query = ''): Promise<NotificationListResponse> {
  const r = await c.get(`/api/notifications${query}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}
const kinds = async (c: Client) => (await list(c)).notifications.map((n) => n.kind);
const latest = async (c: Client): Promise<AppNotification> => (await list(c)).notifications[0]!;
const eur = formatCents;

async function payload(req: Request): Promise<PushPayload> {
  return JSON.parse(await decryptAsUa(new Uint8Array(await req.arrayBuffer()), RFC8291.uaPublic, RFC8291.uaPrivate, RFC8291.auth));
}

async function createSpotify(billingDay = 1): Promise<ProductDetail> {
  const r = await xaime.post('/api/products', {
    name: 'Spotify', monthlyCostCents: 1000, billingDay, groupId: null,
    shares: [{ userId: ids.andrea, kind: 'fixed', value: 200 }, { userId: ids.juan, kind: 'fixed', value: 300 }],
  });
  assert.equal(r.status, 201);
  return r.json;
}

test('eventos de producto y pago: aviso correcto y nunca al actor; push tras la respuesta', async () => {
  await setup('2026-12-01T12:00:00Z');
  assert.equal((await subscribe(andrea, ANDREA_ENDPOINT)).status, 204);
  assert.equal((await subscribe(andrea, ANDREA_ENDPOINT)).status, 204, 'idempotente');

  const p = await createSpotify();
  const added = await latest(andrea);
  assert.deepEqual(
    { kind: added.kind, title: added.title, body: added.body, url: added.url, read: added.read },
    {
      kind: 'share_added', title: 'xaime te ha añadido a Spotify',
      body: `Tu parte es ${eur(200)} al mes y se paga el día 1. Primer cargo: diciembre 2026.`,
      url: `/product?id=${p.id}`, read: false,
    },
  );
  assert.deepEqual(await kinds(juan), ['share_added']);
  assert.deepEqual(await kinds(xaime), [], 'nunca al actor');
  assert.equal((await andrea.get('/api/me')).json.unreadNotifications, 1);

  // Push: solo Andrea tiene suscripción. Se envía con waitUntil tras responder.
  await env.flush();
  assert.equal(sent.length, 1);
  const req = sent[0]!;
  assert.equal(req.url, ANDREA_ENDPOINT);
  assert.match(req.headers.get('authorization')!, new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${vapid.publicKey}$`));
  assert.equal(req.headers.get('content-encoding'), 'aes128gcm');
  assert.equal(req.headers.get('ttl'), '86400');
  assert.equal(req.headers.get('urgency'), 'normal');
  assert.deepEqual(await payload(req), { title: added.title, body: added.body, url: added.url, tag: `share_added-${p.id}` });
  const unpushed = env.db.prepare('SELECT count(*) AS n FROM notifications WHERE pushed_at IS NULL');
  assert.equal(((await unpushed.first()) as { n: number }).n, 0, 'también las de Juan (sin suscripción)');

  // Pagos: sin aviso inmediato; el cron los agrupa y avisa cuando pasan 5 min (regla 16, payment-events.test.ts).
  const after = async (iso: string) => {
    env.clock.now = new Date(iso);
    await env.cron();
  };
  const charge = p.shares.find((s) => s.user.id === ids.andrea)!.unpaid[0]!;
  await andrea.post(`/api/charges/${charge.id}/pay`);
  await andrea.post(`/api/charges/${charge.id}/pay`);
  assert.deepEqual(await kinds(xaime), [], 'sin aviso inmediato');
  await after('2026-12-01T12:06:00Z');
  const marked = await latest(xaime);
  assert.deepEqual([marked.kind, marked.title, marked.body, marked.url],
    ['payment_marked', 'andrea ha pagado Spotify', `Ha marcado como pagado ${eur(200)} de diciembre 2026.`, `/product?id=${p.id}`]);
  assert.equal((await list(xaime)).notifications.length, 1, 'repetir el pago no avisa otra vez');

  await xaime.post(`/api/charges/${charge.id}/unpay`);
  await after('2026-12-01T12:12:00Z');
  const unmarked = await latest(andrea);
  assert.deepEqual([unmarked.kind, unmarked.title, unmarked.body],
    ['payment_unmarked', 'xaime ha desmarcado un pago de Spotify', `Diciembre 2026 (${eur(200)}) vuelve a estar pendiente.`]);
  await xaime.post(`/api/charges/${charge.id}/pay`);
  await after('2026-12-01T12:18:00Z');
  assert.deepEqual([(await latest(andrea)).kind, (await latest(andrea)).title], ['payment_marked', 'xaime ha confirmado tu pago de Spotify']);

  env.clock.now = new Date('2027-02-01T12:00:00Z');
  const juanShare = p.shares.find((s) => s.user.id === ids.juan)!;
  await juan.post(`/api/shares/${juanShare.id}/pay-all`);
  await after('2027-02-01T12:05:00Z');
  const all = await latest(xaime);
  assert.deepEqual([all.kind, all.title, all.body, all.url],
    ['payment_marked', 'juan ha marcado 3 pagos', `Total ${eur(900)}: Spotify (diciembre 2026, enero y febrero 2027).`, `/product?id=${p.id}`]);
  // Juan tuvo el aviso de día de pago de diciembre (el cron corrió antes de que pagara); nunca uno de sus pagos.
  assert.deepEqual(await kinds(juan), ['billing_due', 'share_added']);

  // Cambio de precio y de parte, y quitar a Juan.
  const r = await xaime.patch(`/api/products/${p.id}`, {
    name: 'Spotify', monthlyCostCents: 2000, billingDay: 1, groupId: null, shares: [{ userId: ids.andrea, kind: 'percent', value: 2500 }],
  });
  assert.equal(r.status, 200);
  // Sin priceFrom, el precio nuevo rige desde el próximo día de pago pendiente (marzo); la parte cambia ya.
  const [changed, share] = (await list(andrea)).notifications;
  assert.deepEqual([changed!.kind, changed!.title, changed!.body],
    ['price_changed', 'Spotify cambia de precio', `Desde marzo 2027 cuesta ${eur(2000)} al mes. Tu parte: ${eur(500)} (antes ${eur(250)}).`]);
  assert.deepEqual([share!.kind, share!.body], ['share_changed', `Ahora pagas ${eur(250)} al mes (antes ${eur(200)}).`]);
  const removed = await latest(juan);
  assert.deepEqual([removed.kind, removed.title, removed.body],
    ['share_removed', 'xaime te ha quitado de Spotify', 'Ya no se te cobrará a partir de febrero 2027.']);
  await xaime.patch(`/api/products/${p.id}`, {
    name: 'Spotify', monthlyCostCents: 2000, billingDay: 1, groupId: null, shares: [{ userId: ids.andrea, kind: 'fixed', value: 600 }],
  });
  assert.deepEqual([(await latest(andrea)).title, (await latest(andrea)).body],
    ['Tu parte de Spotify ha cambiado', `Ahora pagas ${eur(600)} al mes (antes ${eur(250)}).`]);
  const before = (await list(andrea)).notifications.length;
  await xaime.patch(`/api/products/${p.id}`, {
    name: 'Spotify Duo', monthlyCostCents: 2000, billingDay: 1, groupId: null, shares: [{ userId: ids.andrea, kind: 'fixed', value: 600 }],
  });
  assert.equal((await list(andrea)).notifications.length, before, 'sin cambios de importe no hay aviso');

  assert.equal((await xaime.del(`/api/products/${p.id}`)).status, 204);
  const archived = await latest(andrea);
  assert.deepEqual([archived.kind, archived.title], ['product_archived', 'xaime ha archivado Spotify Duo']);
  assert.notEqual((await latest(juan)).kind, 'product_archived', 'solo participantes activos');
  assert.deepEqual(await kinds(xaime), ['payment_marked', 'payment_marked']);
});

test('eventos de grupo', async () => {
  await setup('2026-12-01T12:00:00Z');
  const g = (await xaime.post('/api/groups', { name: 'Piso', memberIds: [ids.andrea] })).json;
  const added = await latest(andrea);
  assert.deepEqual([added.kind, added.title, added.body, added.url],
    ['group_added', 'xaime te ha añadido al grupo Piso', 'Miembros: xaime, andrea.', `/group?id=${g.id}`]);
  await xaime.put(`/api/groups/${g.id}/members`, { userIds: [ids.juan] });
  assert.deepEqual([(await latest(juan)).kind, (await latest(juan)).url], ['group_added', `/group?id=${g.id}`]);
  const removed = await latest(andrea);
  assert.deepEqual([removed.kind, removed.title], ['group_removed', 'xaime te ha quitado del grupo Piso']);
  await xaime.del(`/api/groups/${g.id}`);
  assert.deepEqual([(await latest(juan)).kind, (await latest(juan)).title], ['group_removed', 'xaime ha borrado el grupo Piso']);
  assert.deepEqual(await kinds(xaime), []);
});

test('billing_due: a las 8 de Madrid, con y sin deuda previa, sin duplicar', async () => {
  await setup('2026-12-10T12:00:00Z');
  const r = await xaime.post('/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, groupId: null, shares: [{ userId: ids.andrea, kind: 'fixed', value: 400 }],
  });
  const url = `/product?id=${r.json.id}`;
  const due = async () => (await list(andrea)).notifications.filter((n) => n.kind === 'billing_due');

  env.clock.now = new Date('2026-12-15T06:30:00Z'); // 07:30 en Madrid
  await env.cron();
  assert.deepEqual(await due(), [], 'antes de las 8 no avisa');
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 400, 'pero sí genera los cargos');

  env.clock.now = new Date('2026-12-15T07:00:00Z'); // 08:00 en Madrid
  await env.cron();
  await env.cron();
  const first = await due();
  assert.equal(first.length, 1, 'no se duplica');
  assert.deepEqual([first[0]!.title, first[0]!.body, first[0]!.url], ['Hoy se paga Netflix', `Envíale ${eur(400)} a xaime.`, url]);
  assert.deepEqual(await kinds(xaime), [], 'el propietario no recibe billing_due');

  // Enero: diciembre sigue sin pagar.
  env.clock.now = new Date('2027-01-15T09:00:00Z');
  await env.cron();
  const second = (await due())[0]!;
  assert.equal(second.body, `Envíale ${eur(400)} a xaime. Además debes ${eur(400)} de meses anteriores (total ${eur(800)}).`);

  // Febrero: el cron no corrió el día 15; avisa al día siguiente.
  env.clock.now = new Date('2027-02-16T10:00:00Z');
  await env.cron();
  assert.equal((await due()).length, 3);
  assert.match((await due())[0]!.body, /total 12,00/);
  env.clock.now = new Date('2027-02-17T10:00:00Z');
  await env.cron();
  assert.equal((await due()).length, 3);
});

test('billing_due: no avisa si ya está pagado', async () => {
  await setup('2026-12-15T06:00:00Z');
  const p: ProductDetail = (await xaime.post('/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, groupId: null, shares: [{ userId: ids.andrea, kind: 'fixed', value: 400 }],
  })).json;
  await andrea.post(`/api/charges/${p.shares[0]!.unpaid[0]!.id}/pay`);
  env.clock.now = new Date('2026-12-15T09:00:00Z');
  await env.cron();
  assert.deepEqual(await kinds(andrea), ['share_added']);
});

test('push: 410 borra la suscripción; error transitorio se reintenta en el cron', async () => {
  await setup('2026-12-01T12:00:00Z');
  const gone = 'https://fcm.googleapis.com/fcm/send/gone';
  const flaky = 'https://fcm.googleapis.com/fcm/send/flaky';
  await subscribe(andrea, gone);
  await subscribe(juan, flaky);
  pushStatus.set(gone, 410);
  pushStatus.set(flaky, 503);
  await createSpotify(20); // sin cargo hoy: el cron no añade avisos de día de pago
  await env.flush();
  assert.deepEqual(sent.map((r) => r.url).sort(), [flaky, gone]);
  const subs = await env.db.prepare('SELECT endpoint FROM push_subscriptions ORDER BY endpoint').all();
  assert.deepEqual(subs.results.map((r) => r.endpoint), [flaky]);
  const pending = () => env.db.prepare('SELECT user_id FROM notifications WHERE pushed_at IS NULL').all().then((r) => r.results.map((x) => x.user_id));
  assert.deepEqual(await pending(), [ids.juan], 'el de Andrea se da por entregado (410); el de Juan queda pendiente');

  pushStatus.set(flaky, 201);
  env.clock.now = new Date('2026-12-01T13:00:00Z');
  sent = [];
  await env.cron();
  assert.deepEqual(sent.map((r) => r.url), [flaky]);
  assert.deepEqual(await pending(), []);
  sent = [];
  await env.cron();
  assert.deepEqual(sent, [], 'no se reenvía');
});

test('push: avisos de más de 48 h ya no se envían; presupuesto de envíos', async () => {
  await setup('2026-12-01T12:00:00Z');
  await subscribe(andrea, ANDREA_ENDPOINT);
  const ins = env.db.prepare("INSERT INTO notifications (user_id, kind, title, body, url, created_at) VALUES (?, 'share_added', 't', 'b', '/', ?)");
  await ins.bind(ids.andrea, '2026-11-28T12:00:00.000Z').run(); // > 48 h
  await env.db.batch(Array.from({ length: 45 }, () => ins.bind(ids.andrea, '2026-12-01T11:00:00.000Z')));
  await env.cron();
  assert.equal(sent.length, 40, 'presupuesto por invocación');
  await env.cron();
  assert.equal(sent.length, 45);
  const left = await env.db.prepare('SELECT count(*) AS n FROM notifications WHERE pushed_at IS NULL').first<{ n: number }>();
  assert.equal(left!.n, 0);
});

test('GET /notifications: paginación, unread y marcar como leídas', async () => {
  await setup('2026-12-01T12:00:00Z');
  const ins = env.db.prepare("INSERT INTO notifications (user_id, kind, title, body, url, created_at) VALUES (?, 'share_added', ?, 'b', '/', ?)");
  await env.db.batch(Array.from({ length: 35 }, (_, i) => ins.bind(ids.andrea, `n${i + 1}`, '2026-12-01T11:00:00.000Z')));
  await env.db.prepare("INSERT INTO notifications (user_id, kind, title, body, url, created_at) VALUES (?, 'share_added', 'otro', 'b', '/', 'x')").bind(ids.juan).run();

  const page1 = await list(andrea);
  assert.equal(page1.notifications.length, 30);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.unread, 35);
  assert.equal(page1.notifications[0]!.title, 'n35');
  assert.equal(page1.notifications[0]!.createdAt, '2026-12-01T11:00:00.000Z');
  const page2 = await list(andrea, `?before=${page1.notifications.at(-1)!.id}`);
  assert.deepEqual(page2.notifications.map((n) => n.title), ['n5', 'n4', 'n3', 'n2', 'n1']);
  assert.equal(page2.hasMore, false);
  assert.equal((await andrea.get('/api/notifications?before=abc')).status, 400);

  assert.equal((await andrea.post('/api/notifications/read')).status, 204);
  const read = await list(andrea);
  assert.equal(read.unread, 0);
  assert.ok(read.notifications.every((n) => n.read));
  assert.equal((await andrea.get('/api/me')).json.unreadNotifications, 0);
  assert.equal((await list(juan)).unread, 1, 'no toca las de otros');
});

test('suscripciones push: validación, baja y clave pública', async () => {
  await setup('2026-12-01T12:00:00Z');
  const key = await andrea.get('/api/push/public-key');
  assert.deepEqual(key.json, { publicKey: vapid.publicKey });
  const bad = (body: object) => andrea.post('/api/push/subscriptions', body);
  assert.equal((await bad({ endpoint: 'http://push.example.com/x', keys: { p256dh: RFC8291.uaPublic, auth: RFC8291.auth } })).json.error.field, 'endpoint');
  assert.equal((await bad({ endpoint: ANDREA_ENDPOINT, keys: { p256dh: 'abc', auth: RFC8291.auth } })).json.error.field, 'keys.p256dh');
  assert.equal((await bad({ endpoint: ANDREA_ENDPOINT, keys: { p256dh: RFC8291.uaPublic, auth: 'abc' } })).json.error.field, 'keys.auth');
  assert.equal((await env.client().post('/api/push/subscriptions', {})).status, 401);

  await subscribe(andrea, ANDREA_ENDPOINT);
  // Otro usuario en el mismo navegador se queda con la suscripción.
  await subscribe(juan, ANDREA_ENDPOINT);
  const owner = await env.db.prepare('SELECT user_id FROM push_subscriptions').all();
  assert.deepEqual(owner.results.map((r) => r.user_id), [ids.juan]);
  assert.equal((await andrea.req('DELETE', '/api/push/subscriptions', { endpoint: ANDREA_ENDPOINT })).status, 204);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM push_subscriptions').first<{ n: number }>())!.n, 1, 'solo borra las propias');
  assert.equal((await juan.req('DELETE', '/api/push/subscriptions', { endpoint: ANDREA_ENDPOINT })).status, 204);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM push_subscriptions').first<{ n: number }>())!.n, 0);
});

test('sin claves VAPID: 503 en la clave pública y la app funciona sin push', async () => {
  const plain = startTestApp('2026-12-01T12:00:00Z');
  try {
    const c = plain.client();
    await c.register('solo');
    const r = await c.get('/api/push/public-key');
    assert.equal(r.status, 503);
    assert.equal(r.json.error.code, 'push_unavailable');
    assert.equal((await c.post('/api/push/subscriptions', { endpoint: ANDREA_ENDPOINT, keys: { p256dh: RFC8291.uaPublic, auth: RFC8291.auth } })).status, 204);
    await plain.cron();
  } finally {
    plain.close();
  }
  await setup('2026-12-01T12:00:00Z'); // para afterEach
});
