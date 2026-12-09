/// <reference lib="webworker" />
// Service Worker de Cartiños: solo avisos push. Sin caché offline (no intercepta fetch).
// Se compila a public/sw.js con scripts/build-sw.ts (quitando tipos): debe ser un script clásico,
// así que aquí solo caben imports de tipos.
import type { PushPayload } from '@cartinos/shared';

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', () => {
  void sw.skipWaiting();
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(sw.clients.claim());
});

/** Solo rutas internas de la app. */
function appUrl(url: unknown): string {
  const path = typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : '/';
  return new URL(path, sw.location.origin).href;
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
  event.waitUntil(sw.registration.showNotification(data.title || 'Cartiños', options));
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
