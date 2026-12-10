// Regla 9: un participante solo ve sus propias deudas, nunca las de otros participantes.
// El propietario ve lo que le debe cada uno (es su cobro) y el admin lo ve todo (regla 19).
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  const g = (await x.c.post('/api/groups', { name: 'Piso', memberIds: [a.id, j.id] })).json;
  const p = (await x.c.post('/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, groupId: g.id,
    shares: [{ userId: a.id, kind: 'fixed', value: 400 }, { userId: j.id, kind: 'fixed', value: 400 }],
  })).json;

  for (const path of ['/api/products', `/api/products/${p.id}`, '/api/groups', `/api/groups/${g.id}`, '/api/me', '/api/me/summary', '/api/notifications']) {
    const r = await a.c.get(path);
    if (r.status === 404 && path === '/api/me/summary') continue; // aún no implementada en esta revisión
    assert.ok(r.status < 400, `${path} → ${r.status}`);
    assert.deepEqual(debtsOf(r.json, 'juan'), [], `andrea ve deudas de juan en ${path}`);
  }
  const detail = (await a.c.get(`/api/products/${p.id}`)).json;
  assert.deepEqual(detail.shares.map((s: { user: { username: string } }) => s.user.username), ['andrea']);
  assert.equal(detail.ownerPartCents, null);

  // El propietario sí ve a quién le deben (su cobro).
  const owner = (await x.c.get(`/api/products/${p.id}`)).json;
  assert.deepEqual(owner.shares.map((s: { user: { username: string } }) => s.user.username).sort(), ['andrea', 'juan']);
});
