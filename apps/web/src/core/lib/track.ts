// Regla 41: lo que solo sabe el navegador. Se junta en memoria y se envía en lotes; no guarda nada en el dispositivo.
import type { UsageRequest } from '@colegas/shared';

const BATCH_MS = 2000;
let timer: ReturnType<typeof setTimeout> | undefined;
let queue: [name: string, at: number][] = [];
/** Página actual, sin parámetros. */
const page = location.pathname.replace(/(?<=.)\/$/, '');

/** El servidor descarta los nombres que no conoce (core/usage.ts). */
export function track(name: string): void {
  queue.push([name, Date.now()]);
  // Sin esperar solo a que se cierre la página: entonces el envío puede perderse.
  timer ??= setTimeout(flush, BATCH_MS);
}
/** `kind:<página>` */
export const trackHere = (kind: string, detail = ''): void => track(`${kind}:${page}${detail}`);

export function flush(): void {
  clearTimeout(timer);
  timer = undefined;
  if (queue.length === 0 || !navigator.onLine) return;
  const now = Date.now();
  const body: UsageRequest = { events: queue.map(([name, at]) => [name, now - at]) };
  queue = [];
  navigator.sendBeacon('/api/usage', new Blob([JSON.stringify(body)], { type: 'application/json' }));
}
