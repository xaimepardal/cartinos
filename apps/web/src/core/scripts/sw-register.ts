// Registra el Service Worker (avisos push y pantalla sin conexión) en todas las páginas.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((err: unknown) => console.warn('Service Worker no registrado', err));
}
