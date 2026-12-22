// Registra el Service Worker (solo avisos push, sin caché) en todas las páginas.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((err: unknown) => console.warn('Service Worker no registrado', err));
}
