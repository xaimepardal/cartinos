/// <reference lib="webworker" />
// Service Worker de Colegas: avisos push y pantalla «Necesitas internet» al abrir una página sin conexión. No guarda nada en caché.
// Se compila a public/sw.js con scripts/build-sw.ts (quitando tipos): debe ser un script clásico,
// así que aquí solo caben imports de tipos.
import type { PushPayload } from '@colegas/shared';

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', (event) => {
  void sw.skipWaiting();
  // /api va directo a la red. Pasando por aquí, Chrome pierde lo que una página envía con sendBeacon al cerrarse (regla 41).
  const { addRoutes } = event as { addRoutes?: (rule: object) => Promise<void> };
  if (addRoutes) event.waitUntil(addRoutes.call(event, { condition: { urlPattern: '/api/*' }, source: 'network' }).catch(() => {}));
});

sw.addEventListener('activate', (event) => {
  // La precarga evita que cada página espere a que arranque el SW.
  event.waitUntil(Promise.all([sw.clients.claim(), sw.registration.navigationPreload?.enable()]));
});

// Fuera de /api: son descargas, y guardarían esta página como si fuera el archivo.
sw.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate' || new URL(event.request.url).pathname.startsWith('/api/')) return;
  event.respondWith(
    (async () => {
      try {
        return ((await event.preloadResponse) as Response | undefined) ?? (await fetch(event.request));
      } catch {
        return offlinePage();
      }
    })(),
  );
});

/** Autocontenida: sin red no hay CSS ni JS que cargar. Idioma y tema, como public/lang.js y public/theme.js. */
function offlinePage(): Response {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Colegas</title>
<style nonce="${nonce}">
:root { color-scheme: light dark; }
[data-theme=light] { color-scheme: light; }
[data-theme=dark] { color-scheme: dark; }
body {
  margin: 0; min-height: 100dvh; box-sizing: border-box; padding: 24px;
  display: grid; place-content: center; justify-items: center; gap: 12px; text-align: center;
  font: 400 1rem/1.5 system-ui, sans-serif;
  background: light-dark(#f3f9f6, #0a100d); color: light-dark(#3f4b44, #b3c2b9);
}
svg { width: 56px; height: 56px; fill: light-dark(#006738, #85d9ad); }
h1 { margin: 0; font-size: 1.5rem; font-weight: 400; color: light-dark(#141a17, #dfe7e2); }
p { margin: 0 0 12px; max-width: 34ch; }
button {
  min-height: 48px; padding: 0 24px; border: 0; border-radius: 24px; cursor: pointer;
  font: 500 .875rem system-ui, sans-serif;
  background: light-dark(#006738, #85d9ad); color: light-dark(#fff, #002a11);
}
[data-lang] { display: none; }
:root[lang=gl] [data-lang=gl], :root[lang=es] [data-lang=es], :root[lang=en] [data-lang=en] { display: inline; }
</style>
</head>
<body>
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.35 10.04A7.49 7.49 0 0 0 12 4c-1.48 0-2.85.43-4.01 1.17l1.46 1.46A5.5 5.5 0 0 1 17.5 11.5v.5H19a3 3 0 0 1 1.79 5.4l1.42 1.42A5 5 0 0 0 19.35 10.04zM3 5.27l2.75 2.74A6 6 0 0 0 6 20h11.73l2 2L21 20.73 4.27 4 3 5.27zM7.73 10l8 8H6a4 4 0 0 1 0-8h1.73z"/></svg>
<h1><span data-lang="gl">Necesitas internet</span><span data-lang="es">Necesitas internet</span><span data-lang="en">You need internet</span></h1>
<p><span data-lang="gl">Colegas non funciona sen conexión. Comproba a wifi ou os datos móbiles e téntao de novo.</span><span data-lang="es">Colegas no funciona sin conexión. Comprueba la wifi o los datos móviles e inténtalo de nuevo.</span><span data-lang="en">Colegas doesn’t work offline. Check your Wi-Fi or mobile data and try again.</span></p>
<button type="button"><span data-lang="gl">Tentar de novo</span><span data-lang="es">Reintentar</span><span data-lang="en">Try again</span></button>
<script nonce="${nonce}">
const stored = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const root = document.documentElement;
root.lang = [stored('colegas-lang'), ...navigator.languages].map((t) => (t || '').slice(0, 2).toLowerCase()).find((t) => ['gl', 'es', 'en'].includes(t)) || 'en';
const theme = stored('colegas-theme');
if (theme) root.dataset.theme = theme;
document.querySelector('button').addEventListener('click', () => location.reload());
addEventListener('online', () => location.reload());
</script>
</body>
</html>`;
  // 200 y no 503: la app de Android (TWA) se cierra si la página de inicio devuelve un error.
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });
}

/**
 * Solo rutas internas de la app: "/…" sin "//" ni "/\" al principio y que, resuelta, siga en este origen
 * (el parser trata "\" como "/": "/\evil.example" sería https://evil.example).
 */
function appUrl(url: unknown): string {
  const origin = sw.location.origin;
  if (typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\')) {
    try {
      const u = new URL(url, origin);
      if (u.origin === origin) return u.href;
    } catch {}
  }
  return new URL('/', origin).href;
}

sw.addEventListener('push', (event) => {
  let data: Partial<PushPayload> = {};
  try {
    data = (event.data?.json() ?? {}) as Partial<PushPayload>;
  } catch {
    data = { body: event.data?.text() ?? '' };
  }
  const options: NotificationOptions = {
    body: data.body ?? '',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    data: { url: appUrl(data.url) },
  };
  if (data.tag) options.tag = data.tag;
  event.waitUntil(sw.registration.showNotification(data.title || 'Colegas', options));
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = appUrl((event.notification.data as { url?: unknown } | null)?.url);
  event.waitUntil(
    (async () => {
      const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const client = windows.find((c) => new URL(c.url).origin === sw.location.origin);
      if (client) {
        const focused = await client.focus();
        // navigate() solo funciona en pestañas controladas por este SW; si no, se abre otra.
        const navigated = await focused.navigate(url).catch(() => null);
        if (navigated) return;
      }
      await sw.clients.openWindow(url);
    })(),
  );
});
