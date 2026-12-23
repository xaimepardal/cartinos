import { isStandalone } from '../lib/push.ts';
import { flush, track, trackHere } from '../lib/track.ts';

function visit(): void {
  trackHere('view');
  // La app de Android (TWA) solo se identifica en la primera página que abre.
  track(`mode:${document.referrer.startsWith('android-app://') ? 'apk' : isStandalone() ? 'installed' : 'browser'}`);
  const theme = document.documentElement.dataset['theme'] ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  track(`theme:${theme}`);
}
visit();
window.addEventListener('pageshow', (e) => {
  if (e.persisted) visit();
});

// Los formularios que se abren: todos los diálogos, sin tocar cada módulo.
new MutationObserver((changes) => {
  for (const { target, oldValue } of changes) if (oldValue === null && (target as HTMLDialogElement).open) trackHere('open', `#${(target as Element).id}`);
}).observe(document.body, { subtree: true, attributeFilter: ['open'], attributeOldValue: true });

addEventListener('error', () => trackHere('js'));
addEventListener('unhandledrejection', () => trackHere('js'));
addEventListener('offline', () => track('offline'));

addEventListener('online', flush);
addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flush();
});
