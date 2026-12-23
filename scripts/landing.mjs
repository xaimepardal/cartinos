// Genera las imágenes de la portada (apps/web/public/landing/): captura de un bote y vista previa al compartir, en los tres idiomas.
//   rm -rf apps/api/.wrangler && npm run dev
//   node scripts/landing.mjs      # Playwright como en gifs.mjs; sharp viene con Astro
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { TERMS_VERSION } from '../packages/shared/src/core/moderation.ts';

const sharp = createRequire(import.meta.url)('sharp');
const BASE = process.env.BASE_URL ?? 'http://localhost:4321';
const OUT = 'apps/web/public/landing';

// Todo inventado.
const LANGS = {
  gl: { locale: 'gl-ES', users: ['antia', 'brais', 'uxia'], pot: 'Fin de semana na praia', fuel: 'Gasolina', dinner: 'Cea no porto', house: 'Casa' },
  es: { locale: 'es-ES', users: ['ana', 'bruno', 'carla'], pot: 'Fin de semana en la playa', fuel: 'Gasolina', dinner: 'Cena en el puerto', house: 'Casa' },
  en: { locale: 'en-GB', users: ['emma', 'jack', 'lucy'], pot: 'Weekend at the beach', fuel: 'Petrol', dinner: 'Dinner by the harbour', house: 'House' },
};

const browser = await chromium.launch();
mkdirSync(OUT, { recursive: true });

async function api(ctx, method, path, body) {
  const res = await ctx.request.fetch(BASE + path, {
    method, headers: { 'content-type': 'application/json', origin: BASE }, data: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok()) throw new Error(`${method} ${path} → ${res.status()} ${await res.text()}`);
  return res.status() === 204 ? null : res.json();
}

async function register(username, locale = 'es-ES') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, locale, timezoneId: 'Europe/Madrid', colorScheme: 'light' });
  await ctx.addInitScript(() => localStorage.setItem('colegas.pushPrompt', String(Date.now())));
  const email = `${username}@example.com`;
  const { challenge } = await api(ctx, 'POST', '/api/auth/email/start', { email });
  const { text } = await (await fetch(`http://127.0.0.1:8788/?to=${email}`)).json();
  const { ticket } = await api(ctx, 'POST', '/api/auth/email/verify', { challenge, code: /\d{6}/.exec(text)[0] });
  if (!ticket) throw new Error('La BD local no está vacía: para `npm run dev`, rm -rf apps/api/.wrangler y vuelve a arrancar.');
  await api(ctx, 'POST', '/api/auth/register', { username, ticket, terms: TERMS_VERSION });
  return ctx;
}

const accept = async (ctx) => {
  for (const i of (await api(ctx, 'GET', '/api/invitations')).invitations) await api(ctx, 'POST', `/api/invitations/${i.id}/accept`);
};

// El primer usuario es el administrador, que ve también lo ajeno: no sale en las capturas.
await (await register('admin')).close();

for (const [lang, t] of Object.entries(LANGS)) {
  const ctxs = [];
  for (const u of t.users) ctxs.push(await register(u, t.locale));
  const [me, second, third] = ctxs;
  const ids = [];
  for (const ctx of ctxs) ids.push((await api(ctx, 'GET', '/api/me')).user.id);
  const pot = await api(me, 'POST', '/api/pots', { name: t.pot, visibility: 'public' });
  for (const username of t.users.slice(1)) await api(me, 'POST', `/api/pots/${pot.id}/members`, { username });
  for (const ctx of ctxs) await accept(ctx);

  const split = { mode: 'equal', userIds: ids };
  const date = new Date().toISOString().slice(0, 10);
  await api(second, 'POST', `/api/pots/${pot.id}/expenses`, { title: t.fuel, day: date, amountCents: 4500, paidBy: ids[1], split });
  await api(third, 'POST', `/api/pots/${pot.id}/expenses`, { title: t.house, day: date, amountCents: 18000, paidBy: ids[2], split });
  await api(me, 'POST', `/api/pots/${pot.id}/expenses`, { title: t.dinner, day: date, amountCents: 9600, paidBy: ids[0], split });

  const page = await me.newPage();
  // Sin avisos pendientes en la barra.
  for (const path of ['/notificaciones', '/botes']) {
    await page.goto(BASE + path);
    await page.waitForLoadState('networkidle');
  }
  await page.addStyleTag({ content: 'astro-dev-toolbar{display:none!important}' });
  await page.waitForTimeout(500);
  await sharp(await page.screenshot()).webp({ quality: 82 }).toFile(`${OUT}/${lang}.webp`);
  for (const ctx of ctxs) await ctx.close();
}

// Vista previa al compartir: el principio de la portada, sin botones.
for (const lang of Object.keys(LANGS)) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(`${BASE}/${lang}`);
  await page.addStyleTag({ content: 'astro-dev-toolbar,.landing-bar .btn,.landing-actions{display:none!important}' });
  await page.waitForLoadState('networkidle');
  await sharp(await page.screenshot()).jpeg({ quality: 85 }).toFile(`${OUT}/og-${lang}.jpg`);
  await page.close();
}
await browser.close();
