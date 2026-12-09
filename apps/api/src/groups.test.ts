import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { GroupDetail, GroupListResponse, ProductListResponse } from '@cartinos/shared';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let xaime: Client, andrea: Client, juan: Client, outsider: Client;
let ids: { xaime: number; andrea: number; juan: number; outsider: number };

beforeEach(async () => {
  env = startTestApp('2026-12-01T12:00:00Z');
  [xaime, andrea, juan, outsider] = [env.client(), env.client(), env.client(), env.client()];
  ids = {
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
    outsider: (await outsider.register('tercero')).id,
  };
});
afterEach(() => env.close());

async function createGroup(): Promise<GroupDetail> {
  const r = await xaime.post('/api/groups', { name: ' Piso ', memberIds: [ids.andrea, ids.juan, ids.xaime] });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

async function product(c: Client, name: string, groupId: number | null, shares: [number, number][]) {
  const r = await c.post('/api/products', {
    name, monthlyCostCents: 1000, billingDay: 1, groupId, shares: shares.map(([userId, value]) => ({ userId, kind: 'fixed', value })),
  });
  return r;
}

test('crear grupo, listar y permisos', async () => {
  const g = await createGroup();
  assert.equal(g.name, 'Piso');
  assert.equal(g.isAdmin, true);
  assert.equal(g.admin.id, ids.xaime);
  assert.deepEqual(g.members.map((m) => m.username), ['andrea', 'juan', 'xaime']);
  assert.deepEqual(g.products, []);
  assert.deepEqual(g.totals, { owesCents: 0, owedCents: 0 });

  const al: GroupListResponse = (await andrea.get('/api/groups')).json;
  assert.equal(al.groups.length, 1);
  assert.equal(al.groups[0]!.isAdmin, false);
  assert.equal(al.groups[0]!.members.length, 3);
  assert.deepEqual((await outsider.get('/api/groups')).json, { groups: [] });

  // No miembro → 404 en todo.
  assert.equal((await outsider.get(`/api/groups/${g.id}`)).status, 404);
  assert.equal((await outsider.patch(`/api/groups/${g.id}`, { name: 'x' })).status, 404);
  assert.equal((await outsider.put(`/api/groups/${g.id}/members`, { userIds: [] })).status, 404);
  assert.equal((await outsider.post(`/api/groups/${g.id}/leave`)).status, 404);
  assert.equal((await outsider.del(`/api/groups/${g.id}`)).status, 404);
  // Miembro no admin → 403.
  assert.equal((await andrea.patch(`/api/groups/${g.id}`, { name: 'x' })).status, 403);
  assert.equal((await andrea.put(`/api/groups/${g.id}/members`, { userIds: [] })).status, 403);
  assert.equal((await andrea.del(`/api/groups/${g.id}`)).status, 403);
  // El admin no puede salir.
  const leave = await xaime.post(`/api/groups/${g.id}/leave`);
  assert.equal(leave.status, 409);
  assert.equal(leave.json.error.code, 'admin_cannot_leave');

  const renamed = await xaime.patch(`/api/groups/${g.id}`, { name: 'Casa' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.name, 'Casa');
  assert.equal((await xaime.patch(`/api/groups/${g.id}`, { name: '' })).json.error.field, 'name');
  assert.equal((await xaime.post('/api/groups', { name: 'x', memberIds: [999] })).json.error.code, 'unknown_user');
  assert.equal((await xaime.post('/api/groups', { name: 'x'.repeat(41), memberIds: [] })).status, 400);
});

test('productos del grupo, saldos por grupo y validación de groupId', async () => {
  const g = await createGroup();
  assert.equal((await product(xaime, 'Spotify', g.id, [[ids.andrea, 200]])).status, 201);
  assert.equal((await product(xaime, 'Netflix', null, [[ids.andrea, 300]])).status, 201);
  assert.equal((await product(juan, 'Disney', g.id, [[ids.andrea, 500]])).status, 201);
  const bad = await product(outsider, 'X', g.id, [[ids.andrea, 100]]);
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json.error, { code: 'invalid_group', message: 'No eres miembro de ese grupo.', field: 'groupId' });

  const al: ProductListResponse = (await andrea.get('/api/products')).json;
  assert.deepEqual(al.products.map((p) => [p.name, p.group?.name ?? null]), [['Disney', 'Piso'], ['Netflix', null], ['Spotify', 'Piso']]);
  assert.deepEqual(al.totals, { owesCents: 1000, owedCents: 0 }, 'el total general no cambia');

  const ag: GroupDetail = (await andrea.get(`/api/groups/${g.id}`)).json;
  assert.deepEqual(ag.totals, { owesCents: 700, owedCents: 0 });
  assert.deepEqual(ag.products.map((p) => p.name), ['Disney', 'Spotify']);
  const xg: GroupDetail = (await xaime.get(`/api/groups/${g.id}`)).json;
  assert.deepEqual(xg.totals, { owesCents: 0, owedCents: 200 });
  assert.deepEqual(xg.products.map((p) => p.name), ['Spotify'], 'solo productos en los que es propietario o participante');
  const jl: GroupListResponse = (await juan.get('/api/groups')).json;
  assert.deepEqual(jl.groups[0]!.totals, { owesCents: 0, owedCents: 500 });

  // Quitar a Andrea del grupo no toca sus shares; deja de ver el grupo.
  const put = await xaime.put(`/api/groups/${g.id}/members`, { userIds: [ids.juan] });
  assert.equal(put.status, 200);
  assert.deepEqual((put.json as GroupDetail).members.map((m) => m.username), ['juan', 'xaime']);
  assert.equal((await andrea.get(`/api/groups/${g.id}`)).status, 404);
  const after: ProductListResponse = (await andrea.get('/api/products')).json;
  assert.deepEqual(after.totals, { owesCents: 1000, owedCents: 0 });
  assert.ok(after.products.every((p) => p.group === null), 'el grupo solo lo ven sus miembros');
  assert.equal((await xaime.get(`/api/groups/${g.id}`)).json.totals.owedCents, 200);

  // Juan sale: su producto queda sin grupo (regla 11).
  assert.equal((await juan.post(`/api/groups/${g.id}/leave`)).status, 204);
  assert.equal((await juan.get('/api/products')).json.products[0].group, null);

  // Borrar el grupo deja sus productos sin grupo.
  assert.equal((await xaime.del(`/api/groups/${g.id}`)).status, 204);
  assert.equal((await xaime.get(`/api/groups/${g.id}`)).status, 404);
  assert.ok((await xaime.get('/api/products')).json.products.every((p: { group: unknown }) => p.group === null));
});

test('PATCH de producto: asignar y quitar grupo', async () => {
  const g = await createGroup();
  const p = (await product(xaime, 'Spotify', null, [[ids.andrea, 200]])).json;
  const body = (groupId: number | null) => ({ name: 'Spotify', monthlyCostCents: 1000, billingDay: 1, groupId, shares: [{ userId: ids.andrea, kind: 'fixed', value: 200 }] });
  const r = await xaime.patch(`/api/products/${p.id}`, body(g.id));
  assert.deepEqual(r.json.group, { id: g.id, name: 'Piso' });
  assert.equal((await xaime.patch(`/api/products/${p.id}`, body(9999))).json.error.code, 'invalid_group');
  assert.equal((await xaime.patch(`/api/products/${p.id}`, body(null))).json.group, null);
});
