// Regla 9: un participante solo ve sus propias deudas, nunca las de otros participantes.
// El propietario ve lo que le debe cada uno (es su cobro) y el admin lo ve todo (regla 19).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCents } from '@colegas/shared';
import { startTestApp, type Client } from './test-helpers.ts';

/** Busca en una respuesta cualquier objeto con importes ligado a `username`. */
function debtsOf(body: unknown, username: string): string[] {
  const found: string[] = [];
  const walk = (o: unknown, path: string): void => {
    if (!o || typeof o !== 'object') return;
    const r = o as Record<string, unknown>;
    const user = r.user as { username?: string } | undefined;
    if (user?.username === username && ('cents' in r || 'unpaid' in r || 'unpaidCents' in r || 'paid' in r)) found.push(path);
    for (const [k, v] of Object.entries(r)) walk(v, `${path}.${k}`);
  };
  walk(body, '$');
  return found;
}

test('un participante no ve las deudas de otro participante en ninguna ruta', async () => {
  const env = startTestApp();
  const reg = async (u: string): Promise<{ c: Client; id: number }> => {
    const c = env.client();
    const r = await c.post('/api/auth/register', { username: u });
    return { c, id: r.json.user.id };
  };
  const x = await reg('xaime');
  const a = await reg('andrea');
  const j = await reg('juan');
  const p = (await x.c.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15,
    shares: [{ userId: a.id, kind: 'fixed', value: 400 }, { userId: j.id, kind: 'fixed', value: 400 }],
  })).json;
  // Deuda real de los dos (meses atrasados), para que haya algo que filtrar.
  for (const s of p.shares as { id: number }[]) {
    assert.equal((await x.c.post(`/api/shares/${s.id}/charges`, { from: '2026-01', to: '2026-02', amountCents: 400 })).status, 201);
  }

  for (const path of ['/api/products', `/api/products/${p.id}`, '/api/me', '/api/me/summary', '/api/notifications']) {
    const r = await a.c.get(path);
    assert.ok(r.status < 400, `${path} → ${r.status}`);
    assert.deepEqual(debtsOf(r.json, 'juan'), [], `andrea ve deudas de juan en ${path}`);
  }
  assert.notDeepEqual(debtsOf((await a.c.get(`/api/products/${p.id}`)).json, 'andrea'), [], 'andrea sí ve su propia deuda');
  assert.equal((await a.c.get('/api/me')).json.totals.owesCents, 1200, 'diciembre + 2 meses atrasados');
  const detail = (await a.c.get(`/api/products/${p.id}`)).json;
  assert.deepEqual(detail.shares.map((s: { user: { username: string } }) => s.user.username), ['andrea']);
  assert.equal(detail.ownerPartCents, null);

  // El propietario sí ve a quién le deben (su cobro).
  const owner = (await x.c.get(`/api/products/${p.id}`)).json;
  assert.deepEqual(owner.shares.map((s: { user: { username: string } }) => s.user.username).sort(), ['andrea', 'juan']);
});

test('los avisos de cargos atrasados, correcciones y precios solo llegan al propio deudor', async () => {
  const env = startTestApp('2026-12-20T12:00:00Z');
  const x = env.client(), a = env.client(), j = env.client();
  await x.register('xaime');
  const aid = (await a.register('andrea')).id, jid = (await j.register('juan')).id;
  const p = (await x.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15,
    shares: [{ userId: aid, kind: 'percent', value: 2500 }, { userId: jid, kind: 'percent', value: 2500 }],
  })).json;
  const share = p.shares.find((s: { user: { id: number } }) => s.user.id === aid);
  const added = (await x.post(`/api/shares/${share.id}/charges`, { from: '2026-09', to: '2026-10', amountCents: 300 })).json;
  await x.patch(`/api/charges/${added.created[0].id}`, { amountCents: 0 });
  await x.saveProduct('PATCH', `/api/products/${p.id}`, {
    name: 'Netflix', monthlyCostCents: 1600, billingDay: 15,
    shares: [{ userId: aid, kind: 'percent', value: 2500 }, { userId: jid, kind: 'percent', value: 2500 }],
  });
  const juan = (await j.get('/api/notifications')).json.notifications as { kind: string; title: string; body: string }[];
  assert.ok(!juan.some((n) => n.kind === 'charges_added' || n.kind === 'charge_changed'));
  assert.ok(!JSON.stringify(juan).includes('andrea'));
  // Su aviso de precio solo habla de su parte.
  assert.deepEqual(juan.filter((n) => n.kind === 'price_changed').map((n) => n.body), [`Dende xaneiro de 2027 custa ${formatCents(1600)} ao mes. A túa parte: ${formatCents(400)} (antes ${formatCents(300)}).`]);
  assert.deepEqual((await a.get('/api/notifications')).json.notifications.map((n: { kind: string }) => n.kind).slice(0, 3),
    ['price_changed', 'charge_changed', 'charges_added']);
  assert.equal((await j.get(`/api/shares/${share.id}/charges`)).status, 405);
  assert.equal((await j.post(`/api/shares/${share.id}/charges`, { from: '2026-09', to: '2026-09', amountCents: 1 })).status, 404);
  assert.equal((await j.patch(`/api/charges/${added.created[1].id}`, { amountCents: 1 })).status, 404);
  env.close();
});
