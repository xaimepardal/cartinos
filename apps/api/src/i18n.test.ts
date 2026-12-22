import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { Texts } from '@colegas/shared';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

const inLang = (c: Client, method: string, path: string, lang: string, body?: unknown) => c.req(method, path, body, { 'accept-language': lang });
const titles = async (t: TestEnv, userId: number) =>
  (await t.db.prepare('SELECT title FROM notifications WHERE user_id = ? ORDER BY id').bind(userId).all<{ title: string }>()).results.map((r) => r.title);

test('todos los diccionarios tienen los mismos datos en los tres idiomas', async () => {
  const root = new URL('../../../', import.meta.url);
  const files = ['packages/shared/src', 'apps/api/src', 'apps/web/src'].flatMap((dir) =>
    (readdirSync(new URL(dir, root), { recursive: true }) as string[]).filter((f) => /(^|\/)(i18n|texts)\.ts$/.test(f)).map((f) => `${dir}/${f}`));
  assert.ok(files.length >= 7);
  const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const file of files) {
    const { texts } = await import(new URL(file, root).href) as { texts?: Texts };
    for (const [gl, [es, en]] of Object.entries(texts ?? {})) {
      assert.ok(es && en, `${file}: ${gl}`);
      assert.deepEqual([names(es), names(en)], [names(gl), names(gl)], `${file}: ${gl}`);
    }
  }
});

test('los errores van en el idioma elegido o, si no hay, en el de la petición', async () => {
  const t = startTestApp();
  const anon = t.client();
  assert.equal((await inLang(anon, 'GET', '/api/me', 'es-ES,es;q=0.9')).json.error.message, 'Inicia sesión.');
  assert.equal((await inLang(anon, 'GET', '/api/me', 'de-DE')).json.error.message, 'Sign in.');

  const ana = t.client();
  await ana.register('ana');
  const missing = async (lang: string) => (await inLang(ana, 'GET', '/api/pots/99', lang)).json.error.message;
  assert.equal(await missing('es'), 'Bote no encontrado.');
  assert.equal((await ana.patch('/api/me', { locale: 'en' })).status, 200);
  assert.equal((await ana.get('/api/me')).json.locale, 'en');
  assert.equal(await missing('es'), 'Pot not found.');
  assert.equal((await ana.patch('/api/me', { locale: null })).status, 200);
  assert.equal(await missing('es'), 'Bote no encontrado.');
  assert.equal((await ana.patch('/api/me', { locale: 'fr' })).status, 400);
  t.close();
});

test('cada aviso va en el idioma de quien lo recibe: el elegido, el último de su dispositivo o gallego', async () => {
  const t = startTestApp();
  const [root, ana, brais, clara] = [t.client(), t.client(), t.client(), t.client()];
  await root.register('root');
  const [a, b, c] = [await ana.register('ana'), await brais.register('brais'), await clara.register('clara')];
  await inLang(ana, 'GET', '/api/me', 'es');
  await inLang(brais, 'GET', '/api/me', 'es');
  await brais.patch('/api/me', { locale: 'en' });
  const calendar = (await root.post('/api/calendars', { name: 'Ruta' })).json;
  for (const username of ['ana', 'brais', 'clara']) assert.equal((await root.post(`/api/calendars/${calendar.id}/members`, { username })).status, 201);
  assert.deepEqual([await titles(t, a.id), await titles(t, b.id), await titles(t, c.id)], [
    ['root te invita al calendario «Ruta»'], ['root invites you to the calendar “Ruta”'], ['root invítate ao calendario «Ruta»'],
  ]);
  t.close();
});

test('el email de acceso va en el idioma de la cuenta o, si es nueva, en el de la petición', async () => {
  const t = startTestApp();
  const start = async (email: string, lang: string) => {
    assert.equal((await inLang(t.client(), 'POST', '/api/auth/email/start', lang, { email })).status, 200);
    return t.mails.at(-1)!;
  };
  const fresh = await start('nova@example.com', 'es');
  assert.match(fresh.subject, /es tu código de Colegas$/);
  assert.match(fresh.html, /<html lang="es"/);
  assert.match(fresh.html, /src="https?:\/\/[^"/]+\/icons\/mail-hand\.png"/);
  const ana = t.client();
  const { email } = await ana.register('ana');
  await ana.patch('/api/me', { locale: 'en' });
  assert.match((await start(email, 'es')).subject, /is your Colegas code$/);
  t.close();
});
