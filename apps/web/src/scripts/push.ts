import type { PushPublicKeyResponse, PushSubscriptionInput } from '@cartinos/shared';
import { $, api, handleError, HttpError, toast } from '../lib/ui.ts';

const row = $('#push-row');
const toggle = $<HTMLInputElement>('#push-toggle');
const status = $('#push-status');

function setStatus(text: string | null): void {
  status.textContent = text ?? '';
  status.hidden = !text;
}

function isIos(): boolean {
  // iPadOS se presenta como Mac: se distingue por la pantalla táctil.
  return /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
}

function supported(): boolean {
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
function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
}

function toInput(sub: PushSubscription): PushSubscriptionInput {
  const json = sub.toJSON();
  const p256dh = json.keys?.['p256dh'];
  const auth = json.keys?.['auth'];
  if (!json.endpoint || !p256dh || !auth) throw new Error('El navegador devolvió una suscripción incompleta.');
  return { endpoint: json.endpoint, keys: { p256dh, auth } };
}

const DENIED = 'Has bloqueado los avisos para Cartiños. Para activarlos, permite las notificaciones de este sitio en los ajustes del navegador y recarga la página.';

let publicKey: string | null = null;

/** null si el servidor no tiene VAPID configurado (503). */
async function fetchPublicKey(): Promise<string | null> {
  try {
    return (await api<PushPublicKeyResponse>('GET', '/push/public-key')).publicKey;
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) return null;
    throw err;
  }
}

export async function initPush(): Promise<void> {
  if (isIos() && !isStandalone()) {
    $('#push-ios').hidden = false;
    return;
  }
  row.hidden = false;
  if (!supported()) return setStatus('Este navegador no admite avisos.');

  try {
    publicKey = await fetchPublicKey();
    if (publicKey === null) return setStatus('Avisos no configurados en el servidor.');
    const sub = await (await registration()).pushManager.getSubscription();
    toggle.checked = sub !== null && Notification.permission === 'granted';
    // Reenvía la suscripción existente por si el servidor la perdió (alta idempotente por endpoint).
    if (toggle.checked && sub) api<void>('POST', '/push/subscriptions', toInput(sub)).catch(() => {});
  } catch (err) {
    setStatus('No se pudo preparar los avisos en este navegador.');
    return handleError(err);
  }
  if (Notification.permission === 'denied') setStatus(DENIED);
  toggle.disabled = Notification.permission === 'denied' && !toggle.checked;
}

async function enable(): Promise<void> {
  // requestPermission va primero, dentro del gesto del usuario (Safari lo exige).
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    toggle.checked = false;
    if (permission === 'denied') {
      setStatus(DENIED);
      toggle.disabled = true;
    } else setStatus('No se activaron los avisos: hace falta darles permiso.');
    return;
  }
  setStatus(null);
  publicKey ??= await fetchPublicKey();
  if (publicKey === null) {
    toggle.checked = false;
    return setStatus('Avisos no configurados en el servidor.');
  }
  await registration();
  const reg = await navigator.serviceWorker.ready; // subscribe() exige un SW activo
  // Una suscripción previa con otra clave VAPID haría fallar subscribe().
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
  try {
    await api<void>('POST', '/push/subscriptions', toInput(sub));
  } catch (err) {
    await sub.unsubscribe().catch(() => {});
    throw err;
  }
  toast('Avisos activados en este dispositivo');
}

/** Da de baja la suscripción de este dispositivo (local y en el servidor). */
export async function disablePush(): Promise<void> {
  if (!supported()) return;
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  const { endpoint } = sub;
  await sub.unsubscribe();
  await api<void>('DELETE', '/push/subscriptions', { endpoint });
}

toggle.addEventListener('change', async () => {
  const on = toggle.checked;
  toggle.disabled = true;
  try {
    if (on) await enable();
    else {
      await disablePush();
      toast('Avisos desactivados en este dispositivo');
    }
  } catch (err) {
    toggle.checked = !on;
    handleError(err);
  } finally {
    if (Notification.permission !== 'denied' || toggle.checked) toggle.disabled = false;
  }
});
