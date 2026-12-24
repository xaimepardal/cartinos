// Graba los GIF del README (docs/gifs/*.gif) contra `npm run dev` con la BD local vacía.
//   rm -rf apps/api/.wrangler && npm run dev
//   npm i --no-save playwright && npx playwright install chromium   # una vez
//   node scripts/gifs.mjs [escena…]                                 # requiere ffmpeg
// Playwright no es dependencia del repo: solo hace falta para regenerar los GIF.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { TERMS_VERSION } from '../packages/shared/src/core/moderation.ts';

const BASE = process.env.BASE_URL ?? 'http://localhost:4321';
const OUT = 'docs/gifs';
const SIZE = { width: 390, height: 760 };
const only = process.argv.slice(2);

// Cursor visible con onda al pulsar, sin la barra de Astro dev y sin el modal de avisos push.
const INIT = () => {
  localStorage.setItem('colegas.pushPrompt', String(Date.now()));
  navigator.share ??= async () => {}; // Chromium en Linux no lo tiene; en el móvil sí.
  addEventListener('DOMContentLoaded', () => {
    const css = document.createElement('style');
    css.textContent = `astro-dev-toolbar{display:none!important}
      #gif-cursor{position:fixed;z-index:2147483647;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;
        background:rgba(0,0,0,.35);border:2px solid #fff;pointer-events:none;transition:transform .15s;left:-50px;top:-50px}
      #gif-cursor.down{transform:scale(.7);background:rgba(0,0,0,.55)}`;
    document.head.append(css);
    const c = document.createElement('div');
    c.id = 'gif-cursor';
    document.body.append(c);
    const pos = sessionStorage.getItem('gif-cursor');
    if (pos) [c.style.left, c.style.top] = JSON.parse(pos);
    addEventListener('mousemove', (e) => {
      c.style.left = `${e.clientX}px`;
      c.style.top = `${e.clientY}px`;
      sessionStorage.setItem('gif-cursor', JSON.stringify([c.style.left, c.style.top]));
    }, true);
    addEventListener('mousedown', () => c.classList.add('down'), true);
    addEventListener('mouseup', () => c.classList.remove('down'), true);
  });
};

const browser = await chromium.launch();
const tmp = mkdtempSync(join(tmpdir(), 'colegas-gifs-'));
mkdirSync(OUT, { recursive: true });

const sessions = {};

async function api(ctx, method, path, body) {
  const res = await ctx.request.fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', origin: BASE },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok()) throw new Error(`${method} ${path} → ${res.status()} ${await res.text()}`);
  return res.status() === 204 ? null : res.json();
}

/** Aceptan todas as súas invitacións pendentes (regra 35). */
async function acceptAll(...users) {
  for (const u of users) {
    const ctx = await browser.newContext({ storageState: sessions[u] });
    for (const i of (await api(ctx, 'GET', '/api/invitations')).invitations) await api(ctx, 'POST', `/api/invitations/${i.id}/accept`);
    await ctx.close();
  }
}

/** Código del último email que recibió `to` (servidor de correo de scripts/dev-mail.ts). */
const mailCode = async (to) => /\d{6}/.exec((await (await fetch(`http://127.0.0.1:8788/?to=${to}`)).json()).text)[0];

/** Entra (o verifica el email) fuera de cámara. */
async function verify(ctx, email) {
  const { challenge } = await api(ctx, 'POST', '/api/auth/email/start', { email });
  return api(ctx, 'POST', '/api/auth/email/verify', { challenge, code: await mailCode(email) });
}

async function scene(name, user, fn) {
  if (only.length && !only.includes(name)) return;
  const dir = join(tmp, name);
  const ctx = await browser.newContext({
    viewport: SIZE, locale: 'gl-ES', timezoneId: 'Europe/Madrid', colorScheme: 'light',
    storageState: user ? sessions[user] : undefined,
    recordVideo: { dir, size: SIZE },
  });
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const t0 = Date.now();
  let start = 0;
  page.ready = async (path) => {
    await page.goto(BASE + path);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(300);
    start = (Date.now() - t0) / 1000;
    await page.waitForTimeout(700);
  };
  await fn(page);
  await page.waitForTimeout(1500);
  const video = await page.video().path();
  await ctx.close();
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(start), '-i', video, '-vf',
    'fps=12,scale=360:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    join(OUT, `${name}.gif`)]);
  console.log(`${OUT}/${name}.gif`);
}

// Acciones con el cursor moviéndose de verdad, para que el GIF se pueda seguir.
async function click(page, selector) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
  await page.waitForTimeout(250);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
  await page.waitForTimeout(600);
}
async function type(page, selector, text) {
  await click(page, selector);
  await page.locator(selector).first().pressSequentially(text, { delay: 70 });
  await page.waitForTimeout(400);
}
async function scroll(page, dy) {
  for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, dy / 10); await page.waitForTimeout(40); }
  await page.waitForTimeout(500);
}

// ---- Escenas ----

// 1. Primer acceso: el primer usuario es el administrador.
{
  const ctx = await browser.newContext();
  const res = await verify(ctx, 'ana@example.com');
  await ctx.close();
  if (!res.ticket) throw new Error('La BD local no está vacía: para `npm run dev`, rm -rf apps/api/.wrangler y vuelve a arrancar.');
}
await scene('primer-acceso', null, async (page) => {
  await page.ready('/gl');
  await click(page, '.landing-actions .btn--filled');
  await type(page, '#email', 'ana@example.com');
  await click(page, '#email-submit');
  await page.waitForSelector('#email-code:not([hidden])');
  await page.waitForTimeout(1200);
  await page.keyboard.type(await mailCode('ana@example.com'), { delay: 160 });
  await page.waitForSelector('#register:not([hidden])');
  await type(page, '#username', 'ana');
  await click(page, '#register-terms');
  await click(page, '#register-form button[type=submit]');
  await page.waitForSelector('#offer:not([hidden])');
  await page.waitForTimeout(1500);
  sessions.ana = await page.context().storageState();
  await click(page, '#offer-skip');
  await page.waitForTimeout(1200);
});
if (!sessions.ana) {
  const ctx = await browser.newContext();
  const { ticket } = await verify(ctx, 'ana@example.com');
  await api(ctx, 'POST', '/api/auth/register', { username: 'ana', ticket, terms: TERMS_VERSION });
  sessions.ana = await ctx.storageState();
  await ctx.close();
}

// 2. El admin crea las cuentas de los demás y les invita por email.
await scene('crear-usuarios', 'ana', async (page) => {
  await page.ready('/admin');
  for (const u of ['bruno', 'carla']) {
    await click(page, '#create-open');
    await type(page, '#create-username', u);
    await type(page, '#create-email', `${u}@example.com`);
    await click(page, '#create-submit');
    await page.waitForTimeout(1500);
    await click(page, '#create-close');
  }
  await click(page, '#user-list [aria-label$="bruno"]');
  await page.waitForTimeout(1000);
  await click(page, '#confirm-ok');
  await page.waitForTimeout(1500);
  await page.waitForTimeout(800);
});
{
  const ana = await browser.newContext({ storageState: sessions.ana });
  const { users } = await api(ana, 'GET', '/api/admin/users');
  for (const username of ['bruno', 'carla']) {
    const email = `${username}@example.com`;
    if (!users.some((u) => u.username === username)) await api(ana, 'POST', '/api/admin/users', { username, email });
    const ctx = await browser.newContext();
    await verify(ctx, email);
    await api(ctx, 'POST', '/api/me/terms', { version: TERMS_VERSION });
    sessions[username] = await ctx.storageState();
    await ctx.close();
  }
  await ana.close();
}

// Datos de partida (fuera de cámara): ana paga Disney+ con bruno y carla, y bruno paga Prime Video con ana.
const ids = {};
{
  const ana = await browser.newContext({ storageState: sessions.ana });
  const bruno = await browser.newContext({ storageState: sessions.bruno });
  const users = (await api(ana, 'GET', '/api/admin/users')).users;
  for (const u of users) ids[u.username] = u.id;
  let disney = await api(ana, 'POST', '/api/products', {
    name: 'Disney+', monthlyCostCents: 1799, billingDay: 5,
    shares: [{ userId: ids.bruno, username: 'bruno', kind: 'fixed', value: 450 }, { userId: ids.carla, username: 'carla', kind: 'fixed', value: 450 }],
  });
  await acceptAll('bruno', 'carla');
  disney = await api(ana, 'GET', `/api/products/${disney.id}`);
  ids.disney = disney.id;
  for (const s of disney.shares) {
    await api(ana, 'POST', `/api/shares/${s.id}/charges`, { from: '2026-08', to: '2026-11', amountCents: 450 });
  }
  let prime = await api(bruno, 'POST', '/api/products', {
    name: 'Prime Video', monthlyCostCents: 600, billingDay: 10,
    shares: [{ userId: ids.ana, username: 'ana', kind: 'percent', value: 5000 }],
  });
  await acceptAll('ana');
  prime = await api(bruno, 'GET', `/api/products/${prime.id}`);
  await api(bruno, 'POST', `/api/shares/${prime.shares[0].id}/charges`, { from: '2026-10', to: '2026-11', amountCents: 300 });
  await ana.close();
  await bruno.close();
}

// 3. Crear un producto y repartirlo.
await scene('crear-producto', 'ana', async (page) => {
  await page.ready('/');
  await click(page, 'a[href="/product/new"]');
  await page.waitForTimeout(800);
  await type(page, '#name', 'Netflix');
  await type(page, '#price', '17,99');
  await page.locator('#billing-day').fill('');
  await type(page, '#billing-day', '15');
  for (const u of ['bruno', 'carla']) {
    await type(page, '#search', u);
    await page.waitForTimeout(600);
    await click(page, `#search-results li:has-text("${u}") >> nth=0`);
  }
  // Cada persoa engadida recalcula o reparto a partes iguais; despois, axuste manual e volta a iguais.
  await page.waitForTimeout(800);
  await click(page, '#participants > li >> nth=1 >> input[value=percent] >> xpath=..');
  await page.waitForTimeout(800);
  await page.locator('#participants > li >> nth=0 >> input[inputmode=decimal]').fill('');
  await type(page, '#participants > li >> nth=0 >> input[inputmode=decimal]', '8');
  await page.waitForTimeout(800);
  await click(page, '#equal-split');
  await page.waitForTimeout(1000);
  await click(page, '#save');
  await page.waitForTimeout(2000);
});

// 3b. bruno acepta a invitación a Netflix (créase aquí se non se gravou a escena anterior).
{
  const bruno = await browser.newContext({ storageState: sessions.bruno });
  if (!(await api(bruno, 'GET', '/api/invitations')).invitations.length) {
    const ana = await browser.newContext({ storageState: sessions.ana });
    await api(ana, 'POST', '/api/products', {
      name: 'Netflix', monthlyCostCents: 1799, billingDay: 15, shares: [{ userId: ids.bruno, username: 'bruno', kind: 'fixed', value: 599 }],
    });
    await ana.close();
  }
  await bruno.close();
}
await scene('invitaciones', 'bruno', async (page) => {
  await page.ready('/');
  await click(page, '#appbar-notifications');
  await page.waitForTimeout(1500);
  await click(page, '#invitation-list button:text-is("Aceptar")');
  await page.waitForTimeout(1800);
  await click(page, '#appbar-avatar');
  await page.waitForTimeout(800);
  await click(page, 'label:has(#hidden-toggle)');
  await page.waitForTimeout(1000);
});
{
  const bruno = await browser.newContext({ storageState: sessions.bruno });
  await api(bruno, 'PATCH', '/api/me', { hidden: false });
  await bruno.close();
}
await acceptAll('bruno', 'carla');

// 3c. ana invita ao bote cunha ligazón e dora, que aínda non ten conta, rexístrase con ela. O bote bórrase para non saír noutras escenas.
if (!only.length || only.includes('enlace')) {
  const ana = await browser.newContext({ storageState: sessions.ana });
  const pot = await api(ana, 'POST', '/api/pots', { name: 'Cea de Nadal', visibility: 'public' });
  await scene('enlace', 'ana', async (page) => {
    await page.ready('/botes');
    await click(page, '#add-member');
    await click(page, '#invite-link');
    await page.waitForTimeout(1800);
    const { link } = await api(ana, 'GET', `/api/invite-links?type=pot&id=${pot.id}`);
    await page.context().clearCookies();
    await page.goto(`${BASE}/convite#${link.token}`);
    await page.waitForTimeout(1800);
    await click(page, '#invite-login a');
    await type(page, '#email', 'dora@example.com');
    await click(page, '#email-submit');
    await page.waitForSelector('#email-code:not([hidden])');
    await page.keyboard.type(await mailCode('dora@example.com'), { delay: 120 });
    await page.waitForSelector('#register:not([hidden])');
    await type(page, '#username', 'dora');
    await click(page, '#register-terms');
    await click(page, '#register-form button[type=submit]');
    await click(page, '#offer-skip');
    await page.waitForSelector('#invite-answer:not([hidden])');
    await page.waitForTimeout(1200);
    await click(page, '#invite-accept');
    await page.waitForTimeout(1200);
    await api(page.context(), 'POST', '/api/me/delete', { username: 'dora' });
  });
  await api(ana, 'DELETE', `/api/pots/${pot.id}`);
  await ana.close();
}

// 4. Propietario: ver quién debe qué y marcar pagos.
await scene('pagos', 'ana', async (page) => {
  await page.ready('/');
  await click(page, '.product-grid li:has-text("Disney+") a');
  await page.waitForTimeout(1200);
  await scroll(page, 250);
  await click(page, '[aria-label^="Marcar"][aria-label*="agosto"] >> nth=0');
  await page.waitForTimeout(1000);
  await click(page, 'button:has-text("Marcar todo") >> nth=1');
  await page.waitForTimeout(1500);
  await scroll(page, 500);
});

// 4b. Editar: ana sube o prezo de Netflix, mira o historial, arquívao e desarquívao.
await scene('editar-producto', 'ana', async (page) => {
  await page.ready('/');
  await click(page, '.product-grid li:has-text("Netflix") a');
  await page.waitForTimeout(800);
  await click(page, '#edit-link');
  await page.waitForTimeout(800);
  await page.locator('#price').fill('');
  await type(page, '#price', '19,99');
  await page.locator('#price-from-field').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  await click(page, '#save');
  await page.waitForTimeout(1200);
  await page.locator('#prices-section').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await click(page, '#archive-btn');
  await page.waitForTimeout(600);
  await click(page, '#archive-dialog button[value=confirm]');
  await page.waitForTimeout(1500);
  // Arquivado e sen débedas xa non está na lista: ábrese dende o resumo.
  await click(page, '#appbar-avatar');
  await click(page, 'a[href="/resumen"]');
  await click(page, '#summary-list a:has-text("Netflix")');
  await click(page, '#unarchive-btn');
  await page.waitForTimeout(800);
  await click(page, '#unarchive-dialog button[value=confirm]');
  await page.waitForTimeout(1000);
});

// 5. Participante: paga por adelantado.
await scene('participante', 'bruno', async (page) => {
  await page.ready('/');
  await page.waitForTimeout(800);
  await click(page, '.product-grid li:has-text("Disney+") a');
  await page.waitForTimeout(1000);
  await click(page, 'button:has-text("Pagar por adiantado")');
  await click(page, '#advance-months label:has-text("3")');
  await page.waitForTimeout(1200);
  await click(page, '#advance-ok');
  await page.waitForTimeout(1500);
  await scroll(page, 400);
});

// 6. Meses anteriores y corrección de un importe (0 = condonar).
await scene('meses-anteriores', 'bruno', async (page) => {
  await page.ready('/');
  await click(page, '.product-grid li:has-text("Prime Video") a');
  await page.waitForTimeout(1000);
  await click(page, 'button:has-text("Engadir meses anteriores")');
  await page.selectOption('#from-month', { index: 6 });
  await page.waitForTimeout(400);
  await page.selectOption('#to-month', { index: 8 });
  await page.waitForTimeout(1200);
  await click(page, '#add-charges-ok');
  await page.waitForTimeout(1200);
  await click(page, '[aria-label^="Editar o importe"] >> nth=0');
  await page.locator('#edit-amount').fill('');
  await type(page, '#edit-amount', '0');
  await click(page, '#edit-charge-ok');
  await page.waitForTimeout(1500);
});

// 7. Resumen personal.
await scene('resumen', 'ana', async (page) => {
  await page.ready('/perfil');
  await click(page, 'a[href="/resumen"]');
  await page.waitForTimeout(1500);
  await scroll(page, 600);
});

// 8. Avisos y perfil (email, passkeys, sesión, configurar notificaciones, tema).
await scene('avisos-perfil', 'ana', async (page) => {
  await page.ready('/');
  await click(page, '#appbar-notifications');
  await page.waitForTimeout(1500);
  await click(page, '#appbar-avatar');
  await page.waitForTimeout(1200);
  await scroll(page, 450);
  await scroll(page, 2000);
  await page.waitForTimeout(800);
  await scroll(page, -2450);
  await click(page, 'a[href="/perfil/avisos"]');
  await page.waitForTimeout(1200);
  await click(page, '[data-topic=vpn]');
  await click(page, '[data-topic=meetup_votes]');
  await scroll(page, 600);
  await page.waitForTimeout(800);
  await click(page, '#theme-toggle');
  await page.waitForTimeout(1200);
});

// 8b. Idioma: ana elige inglés y vuelve al automático.
await scene('idiomas', 'ana', async (page) => {
  const choose = async (value) => {
    await click(page, '#locale');
    await page.keyboard.press('Escape');
    await page.selectOption('#locale', value);
    await page.waitForTimeout(1800);
  };
  await page.ready('/perfil');
  await scroll(page, 350);
  await choose('en');
  await click(page, '.top-app-bar__brand');
  await page.waitForTimeout(1500);
  await click(page, '.product-grid li:has-text("Disney+") a');
  await page.waitForTimeout(1500);
  await page.goto(`${BASE}/perfil`);
  await page.waitForTimeout(800);
  await scroll(page, 350);
  await choose('');
});

// 8c. Sin conexión: barra y aviso con la app abierta, y pantalla propia al abrir otra página.
await scene('sen-conexion', 'ana', async (page) => {
  await page.ready('/perfil');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.context().setOffline(true);
  await page.waitForTimeout(1200);
  await click(page, '#hidden-toggle');
  await page.waitForTimeout(1800);
  await click(page, '.top-app-bar__brand');
  await page.waitForTimeout(1800);
  await page.context().setOffline(false);
  await page.waitForTimeout(1500);
});

// 9. Almacenamiento: ana ve lo que ocupa y lo libera quitando un ticket. El bote se borra para no salir en otras escenas.
{
  const ana = await browser.newContext({ storageState: sessions.ana });
  const pot = await api(ana, 'POST', '/api/pots', { name: 'Obra da cociña', visibility: 'private' });
  const pdf = (mb) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(mb * 1024 * 1024 - 9)]);
  for (const [title, mb] of [['Azulexos', 9], ['Fontaneiro', 8], ['Electricista', 9], ['Pintura', 7], ['Mobles', 10], ['Electrodomésticos', 10]]) {
    const e = await api(ana, 'POST', `/api/pots/${pot.id}/expenses`, {
      title, day: new Date().toISOString().slice(0, 10), amountCents: 25000, paidBy: ids.ana, split: { mode: 'equal', userIds: [ids.ana] },
    });
    const res = await ana.request.fetch(`${BASE}/api/pots/${pot.id}/expenses/${e.id}/ticket`, {
      method: 'PUT', headers: { 'content-type': 'application/pdf', origin: BASE }, data: pdf(mb),
    });
    if (!res.ok()) throw new Error(`ticket: ${res.status()} ${await res.text()}`);
  }
  const showBar = async (page) => {
    await page.waitForSelector('#profile:not([hidden])');
    await page.waitForTimeout(500);
    await scroll(page, 250);
    await page.waitForTimeout(1500);
  };
  await scene('almacenamento', 'ana', async (page) => {
    await page.ready('/perfil');
    await showBar(page);
    await page.goto(`${BASE}/botes`);
    await page.waitForTimeout(1000);
    await click(page, '[aria-label="Editar Electrodomésticos"]');
    await page.waitForTimeout(600);
    await click(page, '#e-ticket-remove-row');
    await page.waitForTimeout(600);
    await click(page, '#expense-dialog button[value=confirm]');
    await page.waitForTimeout(1200);
    await click(page, '#appbar-avatar');
    await showBar(page);
  });
  await api(ana, 'DELETE', `/api/pots/${pot.id}`);
  await ana.close();
}

// 10. Administradores y VPN: ana nombra a bruno y le sube un .conf, que él ve como QR en la suscripción.
let vpnProduct;
{
  const key = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  const conf = `[Interface]\nPrivateKey = ${key()}\nAddress = 10.8.0.2/32\nDNS = 1.1.1.1\n\n[Peer]\nPublicKey = ${key()}\nEndpoint = vpn.example.org:51820\nAllowedIPs = 0.0.0.0/0\n`;
  const ana = await browser.newContext({ storageState: sessions.ana });
  const p = await api(ana, 'POST', '/api/products', {
    name: 'Disney+ Premium', monthlyCostCents: 900, billingDay: 1,
    shares: ['bruno', 'carla'].map((username) => ({ userId: ids[username], username, kind: 'fixed', value: 300 })),
  });
  await acceptAll('bruno', 'carla');
  vpnProduct = `/product?id=${p.id}`;
  await scene('administradores', 'ana', async (page) => {
    await page.ready(vpnProduct);
    await scroll(page, 500);
    await click(page, '#members-toggle');
    await click(page, '#members li:nth-child(2) >> text=Facer admin');
    await page.waitForTimeout(1200);
    await click(page, '#members li:nth-child(2) >> text=VPN');
    await page.waitForTimeout(800);
    await page.locator('#mv-file').setInputFiles({ name: 'casa.conf', mimeType: 'text/plain', buffer: Buffer.from(conf) });
    await page.waitForTimeout(1800);
    await click(page, '#mv-close');
  });
  const vpnApi = `/api/products/${p.id}/members/${ids.bruno}/vpn`;
  await api(ana, 'PUT', vpnApi, { fileName: 'casa.conf', config: conf });
  await api(ana, 'PATCH', vpnApi, {
    notes: 'Instala WireGuard e escanea o QR.', links: [{ label: 'WireGuard', url: 'https://www.wireguard.com/install/' }],
  });
  await ana.close();
}
await scene('vpn', 'bruno', async (page) => {
  await page.ready(`${vpnProduct}#vpn`);
  await page.waitForTimeout(800);
  await click(page, '#vpn-qr-show');
  await page.waitForTimeout(1500);
  await scroll(page, 400);
});

// 11. Quedadas: bruno y carla ya marcaron sus días del mes que viene; ana marca los suyos, propone y vota.
{
  const [y, m] = new Date().toISOString().slice(0, 7).split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const days = (...ds) => ds.map((d) => `${next}-${String(d).padStart(2, '0')}`);
  const ana = await browser.newContext({ storageState: sessions.ana });
  const cal = await api(ana, 'POST', '/api/calendars', { name: 'Cea do grupo' });
  for (const username of ['bruno', 'carla']) await api(ana, 'POST', `/api/calendars/${cal.id}/members`, { username });
  const other = await api(ana, 'POST', '/api/calendars', { name: 'Baloncesto' });
  await api(ana, 'POST', `/api/calendars/${other.id}/members`, { username: 'bruno' });
  await api(ana, 'POST', `/api/calendars/${other.id}/meetups`, { day: days(9)[0], title: 'Adestramento' });
  await acceptAll('bruno', 'carla');
  await ana.close();
  for (const [user, free, busy] of [['bruno', [3, 4, 5, 10, 11, 12, 17, 18], [6, 13]], ['carla', [4, 5, 11, 12, 18, 19], [3, 10, 17]]]) {
    const ctx = await browser.newContext({ storageState: sessions[user] });
    await api(ctx, 'PUT', `/api/calendars/${cal.id}/marks`, { days: days(...free), status: 'free' });
    await api(ctx, 'PUT', `/api/calendars/${cal.id}/marks`, { days: days(...busy), status: 'busy' });
    await ctx.close();
  }
}
const day = (n) => `#grid button.cal-day:not(.cal-day--other):text-is("${n}")`;
await scene('quedadas', 'ana', async (page) => {
  await page.ready('/quedadas');
  await click(page, '.group-card:has-text("Cea do grupo") button');
  await page.waitForTimeout(800);
  await click(page, '#month-open');
  if (new Date().getMonth() === 11) await click(page, '#next-year');
  await click(page, `#month-grid button >> nth=${(new Date().getMonth() + 1) % 12}`);
  await click(page, 'label:has-text("Marcar os meus")');
  for (const n of [5, 18]) await click(page, day(n));
  await click(page, 'label:has-text("Todos")');
  await page.waitForTimeout(800);
  await click(page, day(12));
  await click(page, '#day-body button:text-is("Libre")');
  await type(page, '#meetup-title', 'Cea de Nadal');
  await click(page, '#propose-ok');
  await page.waitForTimeout(1200);
  await scroll(page, 500);
});

// 12. Botes: bruno xa apuntou a gasolina; ana engade a cea a partes iguais e marca o pagamento que lle toca.
{
  const ana = await browser.newContext({ storageState: sessions.ana });
  const pot = await api(ana, 'POST', '/api/pots', { name: 'Fin de semana en Ons', visibility: 'public' });
  for (const username of ['bruno', 'carla']) await api(ana, 'POST', `/api/pots/${pot.id}/members`, { username });
  const flat = await api(ana, 'POST', '/api/pots', { name: 'Piso', visibility: 'public' });
  await api(ana, 'POST', `/api/pots/${flat.id}/members`, { username: 'bruno' });
  await acceptAll('bruno', 'carla');
  await api(ana, 'POST', `/api/pots/${flat.id}/expenses`, {
    title: 'Compra', day: new Date().toISOString().slice(0, 10), amountCents: 6240, paidBy: ids.ana,
    split: { mode: 'equal', userIds: [ids.ana, ids.bruno] },
  });
  await ana.close();
  const bruno = await browser.newContext({ storageState: sessions.bruno });
  await api(bruno, 'POST', `/api/pots/${pot.id}/expenses`, {
    title: 'Gasolina', day: new Date().toISOString().slice(0, 10), amountCents: 4500, paidBy: ids.bruno,
    split: { mode: 'equal', userIds: [ids.ana, ids.bruno, ids.carla] },
  });
  await bruno.close();
}
await scene('botes', 'ana', async (page) => {
  await page.ready('/botes');
  await page.waitForTimeout(800);
  for (const name of ['Piso', 'Fin de semana']) {
    await click(page, `.group-card:has-text("${name}") button`);
    await page.waitForTimeout(800);
  }
  await click(page, '#add-expense');
  await type(page, '#e-title', 'Cea no porto');
  await type(page, '#e-amount', '96');
  await click(page, '#expense-dialog button[value=confirm]');
  await page.waitForTimeout(1500);
  await click(page, '#transfer-list button');
  await click(page, '#confirm-dialog button[value=confirm]');
  await page.waitForTimeout(1200);
  await scroll(page, 500);
});

// Ticket por produtos: bruno sobe a foto, repasa o que leu a IA (a de mentira de dev-mail.ts) e ana escolle o seu.
const PHOTO = join(tmp, 'ticket.png');
{
  const page = await browser.newPage({ viewport: { width: 380, height: 560 } });
  await page.setContent(`<pre style="font: 18px monospace; padding: 24px">TABERNA DO PORTO\n\nPolbo á feira        16,50\nPementos de Padrón    8,00\nCroquetas             9,00\n3 Cervexa             7,50\nTarta de Santiago     6,00\n\nTOTAL                47,00</pre>`);
  await page.screenshot({ path: PHOTO });
  await page.close();
}
/** Dous usuarios nunha soa escena: o segundo entra cambiando as cookies. */
await scene('ticket', 'bruno', async (page) => {
  await page.ready('/botes');
  await click(page, '.group-card:has-text("Fin de semana") button');
  await click(page, '#add-expense');
  await page.locator('#e-ticket').setInputFiles(PHOTO);
  await page.waitForTimeout(900);
  await click(page, '#e-read');
  await page.waitForSelector('#e-items > li');
  await page.waitForTimeout(1200);
  await click(page, '.item-row__split');
  await page.locator('#e-items-sum').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  await click(page, '#expense-dialog button[value=confirm]');
  await page.waitForTimeout(1500);
  await page.context().clearCookies();
  await page.context().addCookies(sessions.ana.cookies);
  await page.goto(`${BASE}/botes`);
  await click(page, '.group-card:has-text("Fin de semana") button');
  await click(page, '.claims-row button');
  for (const i of [1, 4]) await click(page, `#claims-list li:nth-child(${i}) label`);
  await page.waitForTimeout(800);
  await click(page, '#claims-pay');
  await page.waitForTimeout(1500);
});

// 13. Ficha de usuario: ana, admin da app, ve todo o de carla e corrixe un cargo e un día das quedadas.
{
  const ana = await browser.newContext({ storageState: sessions.ana });
  const { shares } = await api(ana, 'GET', `/api/products/${vpnProduct.split('=')[1]}`);
  // A escena `pagos` deixa a carla sen débeda en Disney+.
  await api(ana, 'POST', `/api/shares/${shares.find((x) => x.user.id === ids.carla).id}/charges`, { from: '2026-11', to: '2026-11', amountCents: 300 });
  await ana.close();
}
await scene('ficha-usuario', 'ana', async (page) => {
  await page.ready('/admin');
  await click(page, `a[href="/usuario?id=${ids.carla}"]`);
  await page.waitForTimeout(1200);
  await click(page, '#tab-subscricions');
  await page.waitForTimeout(800);
  await click(page, '#tab-cargos');
  await page.waitForTimeout(800);
  await click(page, '#charge-list [aria-label^="Corrixir"]');
  await page.locator('#charge-amount').fill('');
  await type(page, '#charge-amount', '3');
  await click(page, '#charge-ok');
  await page.waitForTimeout(1500);
  await click(page, '#tab-grupos');
  await page.waitForTimeout(600);
  await click(page, '#calendar-list a');
  await page.waitForTimeout(1500);
});

// 14. carla denuncia o gasto de bruno e bloquéao.
await scene('denuncias', 'carla', async (page) => {
  await page.ready('/botes');
  await page.waitForTimeout(800);
  await click(page, '[aria-label="Denunciar Gasolina"]');
  await page.selectOption('#report-reason', { index: 1 });
  await page.waitForTimeout(800);
  await click(page, 'label:has(#report-block)');
  await click(page, '#report-send');
  await page.waitForTimeout(1500);
  await click(page, '#appbar-avatar');
  await page.waitForTimeout(800);
  await page.locator('#block-list').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1000);
});

// 15. Administración: revisar a denuncia, copias de seguridade e rexistro.
{
  const ana = await browser.newContext({ storageState: sessions.ana });
  const pending = (await api(ana, 'GET', '/api/admin/reports')).reports.some((r) => r.outcome === null);
  if (!pending) {
    const carla = await browser.newContext({ storageState: sessions.carla });
    const { pots } = await api(carla, 'GET', '/api/pots');
    const { expenses } = await api(carla, 'GET', `/api/pots/${pots[0].id}`);
    await api(carla, 'POST', '/api/reports', { type: 'expense', id: expenses.find((e) => e.title === 'Gasolina').id, reason: 'other', details: '' });
    await carla.close();
  }
  await ana.close();
}
await scene('limites', 'ana', async (page) => {
  await page.ready('/admin#axustes');
  await scroll(page, 250);
  for (const [input, value] of [['#max-users', '100'], ['#user-storage', '256'], ['#tickets-per-day', '50']]) {
    await click(page, input);
    await page.locator(input).selectText();
    await page.locator(input).pressSequentially(value, { delay: 70 });
    await page.waitForTimeout(400);
    await click(page, `.limits-form:has(${input}) button`);
    await page.waitForTimeout(900);
  }
});
await scene('admin', 'ana', async (page) => {
  await page.ready('/admin');
  await click(page, '#tab-denuncias');
  await page.waitForTimeout(1200);
  await click(page, '#report-list button:has-text("Sen medidas")');
  await page.waitForTimeout(800);
  await click(page, '#confirm-ok');
  await page.waitForTimeout(1200);
  await click(page, '#tab-copias');
  await click(page, '#backup-create');
  await page.waitForTimeout(2500);
  await click(page, '#tab-axustes');
  await page.waitForTimeout(800);
  await click(page, '#open-registration');
  await page.waitForTimeout(1500);
});

// 16. Uso da app: o que fixeron todos nas escenas anteriores.
await scene('uso', 'ana', async (page) => {
  await page.ready('/admin');
  await click(page, '#tab-uso');
  await page.waitForTimeout(1500);
  for (let i = 0; i < 5; i++) { await scroll(page, 420); await page.waitForTimeout(700); }
  await click(page, '#usage-people a:has-text("ana")');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1200);
  await page.locator('#usage-events').scrollIntoViewIfNeeded();
  await scroll(page, 500);
  await page.waitForTimeout(1200);
});

// 17. Novidades: ao final, porque o modal sairía no inicio das demais escenas.
await scene('novidades', 'ana', async (page) => {
  await page.ready('/admin');
  await click(page, '#announce-open');
  await page.waitForTimeout(1800);
  await click(page, '#announce-submit');
  await page.waitForTimeout(1500);
  await click(page, '.top-app-bar__brand');
  await page.locator('#release-dialog[open]').waitFor();
  await page.waitForTimeout(2500);
  await click(page, '#release-dialog button');
});

await browser.close();
rmSync(tmp, { recursive: true, force: true });
