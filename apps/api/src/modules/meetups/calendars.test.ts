import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarDetail } from '@colegas/shared/meetups';
import { startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';

let env: TestEnv;
let root: Client, xaime: Client, andrea: Client, juan: Client;
let ids: { xaime: number; andrea: number; juan: number };

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  // O primeiro usuario é o admin da app, que ve calquera calendario.
  root = env.client();
  await root.register('root');
  [xaime, andrea, juan] = [env.client(), env.client(), env.client()];
  ids = {
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
  };
});
afterEach(() => env.close());

async function create(): Promise<CalendarDetail> {
  const r = await xaime.post('/api/calendars', { name: 'Cea de Nadal' });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  await xaime.addMembers(`/api/calendars/${r.json.id}`, ids.andrea);
  return (await xaime.get(`/api/calendars/${r.json.id}`)).json;
}

const notices = async (c: Client) => ((await c.get('/api/notifications')).json.notifications as { kind: string; url: string }[]).filter((n) => n.kind !== 'invitation_accepted');

test('crear: quen crea é admin, os demais membros', async () => {
  const cal = await create();
  assert.equal(cal.isAdmin, true);
  assert.deepEqual(cal.members.map((m) => [m.user.username, m.isAdmin]), [['xaime', true], ['andrea', false]]);
  const [summary] = (await andrea.get('/api/calendars')).json.calendars;
  assert.equal(summary.isAdmin, false);
  assert.deepEqual(summary.people.map((u: { id: number }) => u.id), [ids.xaime, ids.andrea]);
  // Quen non é membro non o ve.
  assert.equal((await juan.get(`/api/calendars/${cal.id}`)).status, 404);
  assert.equal((await juan.get('/api/calendars')).json.calendars.length, 0);
});

test('marcas: só as propias, dende hoxe; null borra', async () => {
  const { id } = await create();
  assert.equal((await andrea.put(`/api/calendars/${id}/marks`, { days: ['2026-12-20', '2026-12-21'], status: 'free' })).status, 204);
  assert.equal((await xaime.put(`/api/calendars/${id}/marks`, { days: ['2026-12-21'], status: 'busy' })).status, 204);
  assert.equal((await xaime.put(`/api/calendars/${id}/marks`, { days: ['2026-12-14'], status: 'busy' })).json.error.code, 'invalid_day');
  assert.equal((await xaime.put(`/api/calendars/${id}/marks`, { days: ['2026-02-30'], status: 'free' })).status, 400);
  assert.equal((await juan.put(`/api/calendars/${id}/marks`, { days: ['2026-12-20'], status: 'free' })).status, 404);
  await andrea.put(`/api/calendars/${id}/marks`, { days: ['2026-12-21'], status: null });
  const d: CalendarDetail = (await xaime.get(`/api/calendars/${id}?month=2026-12`)).json;
  assert.deepEqual(d.marks.sort((a, b) => a.day.localeCompare(b.day) || a.userId - b.userId), [
    { userId: ids.andrea, day: '2026-12-20', status: 'free' },
    { userId: ids.xaime, day: '2026-12-21', status: 'busy' },
  ]);
  // A grella de xaneiro 2027 empeza o luns 28/12: non inclúe o 20 nin o 21.
  assert.equal((await xaime.get(`/api/calendars/${id}?month=2027-01`)).json.marks.length, 0);
});

test('propoñer quedada: avisa aos demais membros, voto Si/Non e borrado', async () => {
  const { id } = await create();
  await xaime.addMembers(`/api/calendars/${id}`, ids.juan);
  const r = await andrea.post(`/api/calendars/${id}/meetups`, { day: '2026-12-24', title: 'Cea' });
  assert.equal(r.status, 201);
  assert.deepEqual([r.json.title, r.json.yes, r.json.no], ['Cea', [ids.andrea], []]);
  assert.deepEqual((await notices(xaime)).map((n) => [n.kind, n.url]), [['meetup_proposed', `/quedada?id=${id}`]]);
  assert.equal((await notices(juan))[0]!.kind, 'meetup_proposed');
  assert.equal((await notices(andrea)).some((n) => n.kind === 'meetup_proposed'), false);

  const v = await juan.put(`/api/calendars/${id}/meetups/${r.json.id}/vote`, { answer: 'no' });
  assert.deepEqual(v.json.no, [ids.juan]);
  assert.equal((await juan.put(`/api/calendars/${id}/meetups/${r.json.id}/vote`, { answer: 'maybe' })).status, 400);
  // Non admin nin autor: non pode borrar. O admin si.
  assert.equal((await juan.del(`/api/calendars/${id}/meetups/${r.json.id}`)).status, 403);
  assert.equal((await xaime.del(`/api/calendars/${id}/meetups/${r.json.id}`)).status, 204);
  assert.equal((await xaime.get(`/api/calendars/${id}`)).json.meetups.length, 0);
});

test('admins: só eles xestionan membros; sempre queda un', async () => {
  const { id } = await create();
  assert.equal((await andrea.post(`/api/calendars/${id}/members`, { username: 'juan' })).status, 403);
  assert.equal((await xaime.post(`/api/calendars/${id}/members`, { username: 'andrea' })).json.error.code, 'already_member');
  assert.equal((await xaime.patch(`/api/calendars/${id}/members/${ids.xaime}`, { isAdmin: false })).json.error.code, 'last_admin');
  assert.equal((await xaime.del(`/api/calendars/${id}/members/${ids.xaime}`)).json.error.code, 'last_admin');
  assert.equal((await xaime.patch(`/api/calendars/${id}/members/${ids.andrea}`, { isAdmin: true })).status, 200);
  // Andrea xa é admin: pode quitar a xaime; as súas marcas e votos van con el.
  await xaime.put(`/api/calendars/${id}/marks`, { days: ['2026-12-20'], status: 'busy' });
  const m = await xaime.post(`/api/calendars/${id}/meetups`, { day: '2026-12-20' });
  assert.equal((await andrea.del(`/api/calendars/${id}/members/${ids.xaime}`)).status, 204);
  const d: CalendarDetail = (await andrea.get(`/api/calendars/${id}`)).json;
  assert.deepEqual([d.members.length, d.marks.length, d.meetups[0]!.yes], [1, 0, []]);
  assert.equal(m.json.title, 'Quedada');
  assert.equal((await xaime.get(`/api/calendars/${id}`)).status, 404);
  // Sae a última: o calendario desaparece.
  assert.equal((await andrea.del(`/api/calendars/${id}/members/${ids.andrea}`)).status, 204);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM calendars').first<{ n: number }>())!.n, 0);
});

test('borrar o calendario (admin) leva todo', async () => {
  const { id } = await create();
  await andrea.post(`/api/calendars/${id}/meetups`, { day: '2026-12-24' });
  assert.equal((await andrea.del(`/api/calendars/${id}`)).status, 403);
  assert.equal((await xaime.del(`/api/calendars/${id}`)).status, 204);
  for (const t of ['calendar_members', 'meetups', 'meetup_votes']) {
    assert.equal((await env.db.prepare(`SELECT count(*) AS n FROM ${t}`).first<{ n: number }>())!.n, 0, t);
  }
  assert.equal((await notices(xaime)).length, 0);
});

test('copia de seguridade: as quedadas van e volven', async () => {
  const { id } = await create();
  await andrea.put(`/api/calendars/${id}/marks`, { days: ['2026-12-20'], status: 'free' });
  await andrea.post(`/api/calendars/${id}/meetups`, { day: '2026-12-20', title: 'Cea' });
  const backup = (await root.post('/api/admin/backups')).json;
  const counts = async () => Promise.all(['calendars', 'calendar_members', 'calendar_marks', 'meetups', 'meetup_votes']
    .map(async (t) => (await env.db.prepare(`SELECT count(*) AS n FROM ${t}`).first<{ n: number }>())!.n));
  const before = await counts();
  assert.deepEqual(before, [1, 2, 1, 1, 1]);
  await env.db.prepare('DELETE FROM calendars').run();
  assert.equal((await root.post(`/api/admin/backups/${backup.id}/restore`)).status, 204);
  assert.deepEqual(await counts(), before);
});

test('o admin da app ve e corrixe calquera calendario, tamén as marcas e votos doutros', async () => {
  const { id } = await create();
  const m = (await xaime.post(`/api/calendars/${id}/meetups`, { day: '2026-12-24' })).json;
  const url = `/api/calendars/${id}`;
  const seen: CalendarDetail = (await root.get(url)).json;
  assert.deepEqual([seen.isAdmin, seen.members.length], [true, 2]);
  assert.equal((await root.get('/api/calendars')).json.calendars.length, 0, 'non sae na súa lista');

  assert.equal((await root.put(`${url}/marks`, { days: ['2026-12-20'], status: 'busy', userId: ids.andrea })).status, 204);
  assert.deepEqual((await root.put(`${url}/meetups/${m.id}/vote`, { answer: 'no', userId: ids.andrea })).json.no, [ids.andrea]);
  assert.deepEqual((await andrea.get(url)).json.marks, [{ userId: ids.andrea, day: '2026-12-20', status: 'busy' }]);
  // Só a membros; sen userId serían as súas, e non é membro.
  assert.equal((await root.put(`${url}/marks`, { days: ['2026-12-20'], status: 'busy', userId: ids.juan })).status, 404);
  assert.equal((await root.put(`${url}/marks`, { days: ['2026-12-20'], status: 'busy' })).status, 404);
  assert.equal((await root.post(`${url}/meetups`, { day: '2026-12-24' })).status, 404);
  // O admin do calendario non toca os doutros.
  assert.equal((await xaime.put(`${url}/marks`, { days: ['2026-12-20'], status: null, userId: ids.andrea })).status, 403);
  assert.equal((await xaime.put(`${url}/meetups/${m.id}/vote`, { answer: 'yes', userId: ids.andrea })).status, 403);

  assert.equal((await root.patch(url, { name: 'Outra' })).json.name, 'Outra');
  assert.equal((await root.del(`${url}/meetups/${m.id}`)).status, 204);
  assert.equal((await root.del(`${url}/members/${ids.andrea}`)).status, 204);
  assert.equal((await root.del(url)).status, 204);
});
