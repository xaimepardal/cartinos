import type { PushPublicKeyResponse, PushSubscriptionInput } from '@colegas/shared';
import { track } from './track.ts';
import { api, HttpError } from './ui.ts';
import { tr } from '../i18n.ts';

export function isIos(): boolean {
  // iPadOS se presenta como Mac: se distingue por la pantalla táctil.
  return /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
}

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** base64url → bytes (applicationServerKey). */
function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Registra (o recupera) el SW. Rechaza si falla, en vez de quedarse esperando a `ready`. */
export function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
}

export function toInput(sub: PushSubscription): PushSubscriptionInput {
  const json = sub.toJSON();
  const p256dh = json.keys?.['p256dh'];
  const auth = json.keys?.['auth'];
  if (!json.endpoint || !p256dh || !auth) throw new Error(tr('O navegador devolveu unha subscrición incompleta.'));
  return { endpoint: json.endpoint, keys: { p256dh, auth } };
}

let publicKey: string | null | undefined;

/** null si el servidor no tiene VAPID configurado (503). */
export async function fetchPublicKey(): Promise<string | null> {
  if (publicKey !== undefined) return publicKey;
  try {
    return (publicKey = (await api<PushPublicKeyResponse>('GET', '/push/public-key')).publicKey);
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) return (publicKey = null);
    throw err;
  }
}

export type EnableResult = 'enabled' | 'denied' | 'dismissed' | 'unconfigured';

async function subscribe(): Promise<EnableResult> {
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return 'denied';
  if (permission !== 'granted') return 'dismissed';
  const key = await fetchPublicKey();
  if (key === null) return 'unconfigured';
  await registration();
  const reg = await navigator.serviceWorker.ready; // subscribe() exige un SW activo
  // Una suscripción previa con otra clave VAPID haría fallar subscribe().
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(key) });
  try {
    await api<void>('POST', '/push/subscriptions', toInput(sub));
  } catch (err) {
    await sub.unsubscribe().catch(() => {});
    throw err;
  }
  return 'enabled';
}

/** Pide permiso y suscribe este dispositivo. Llamar dentro del gesto del usuario (Safari lo exige). */
export async function enablePush(): Promise<EnableResult> {
  const result = await subscribe();
  track(`push:${result}`);
  return result;
}

/** Da de baja la suscripción de este dispositivo (local y en el servidor). */
export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  const { endpoint } = sub;
  await sub.unsubscribe();
  await api<void>('DELETE', '/push/subscriptions', { endpoint });
}
