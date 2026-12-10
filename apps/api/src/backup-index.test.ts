// El listado de copias no depende de kv.list, que en Cloudflare es eventualmente consistente (hasta ~60 s):
// una copia recién creada debe salir al momento y una borrada debe desaparecer al momento.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BackupInfo } from '@cartinos/shared';
import { startTestApp } from './test-helpers.ts';

async function setup() {
  const env = startTestApp();
  const admin = env.client();
  await admin.post('/api/auth/register', { username: 'root' });
  return { env, admin, list: async (): Promise<BackupInfo[]> => (await admin.get('/api/admin/backups')).json.backups };
}

test('con kv.list retrasado, la copia nueva sale al momento y la borrada desaparece al momento', async () => {
  const { env, admin, list } = await setup();
  await list(); // primera lectura: incorpora el índice (vacío)
  // kv.list congelado en el estado actual, como una réplica que aún no ha visto los cambios.
  const stale = await env.kv.list();
  env.kv.list = (async () => stale) as typeof env.kv.list;

  const created: BackupInfo = (await admin.post('/api/admin/backups')).json;
  assert.deepEqual((await list()).map((b) => b.id), [created.id]);

  assert.equal((await admin.del(`/api/admin/backups/${created.id}`)).status, 204);
  assert.deepEqual(await list(), []);
  assert.equal((await admin.del(`/api/admin/backups/${created.id}`)).status, 404);
});

test('las copias anteriores al índice (solo en KV) se incorporan una vez', async () => {
  const { env, list } = await setup();
  const meta = { kind: 'manual', createdAt: '2026-12-01T10:00:00.000Z', sizeBytes: 10, rows: 3 };
  await env.kv.put('backup:1796119200000', new Uint8Array([1, 2, 3]), { metadata: meta });
  assert.deepEqual((await list()).map((b) => b.id), ['1796119200000']);
  // Ya indexada: aunque desaparezca de kv.list, sigue en el índice; y no se vuelve a importar.
  env.kv.list = (async () => ({ keys: [], list_complete: true })) as unknown as typeof env.kv.list;
  assert.equal((await list()).length, 1);
});
