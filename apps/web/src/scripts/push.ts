import { disablePush, enablePush, fetchPublicKey, isIos, isStandalone, pushSupported, registration, toInput } from '../lib/push.ts';
import { $, api, handleError, HttpError, toast } from '../lib/ui.ts';

export { disablePush };

const row = $('#push-row');
const toggle = $<HTMLInputElement>('#push-toggle');
const status = $('#push-status');

function setStatus(text: string | null): void {
  status.textContent = text ?? '';
  status.hidden = !text;
}

const DENIED = 'Bloqueaches os avisos para Cartiños. Para activalos, permite as notificacións deste sitio nos axustes do navegador e recarga a páxina.';

export async function initPush(): Promise<void> {
  if (isIos() && !isStandalone()) {
    $('#push-ios').hidden = false;
    return;
  }
  row.hidden = false;
  if (!pushSupported()) return setStatus('Este navegador non admite avisos.');

  try {
    if ((await fetchPublicKey()) === null) return setStatus('Avisos non configurados no servidor.');
    const sub = await (await registration()).pushManager.getSubscription();
    toggle.checked = sub !== null && Notification.permission === 'granted';
    // Reenvía la suscripción existente por si el servidor la perdió (alta idempotente por endpoint).
    if (toggle.checked && sub) {
      api<void>('POST', '/push/subscriptions', toInput(sub)).catch(async (err: unknown) => {
        // Sin red no se toca nada; si el servidor la rechaza, el interruptor no puede quedar activado sin avisos reales.
        if (!(err instanceof HttpError) || err.status >= 500) return;
        await sub.unsubscribe().catch(() => {});
        toggle.checked = false;
        setStatus(`Os avisos desactiváronse: o servidor rexeitou este dispositivo (${err.message}). Volve activalos.`);
      });
    }
  } catch (err) {
    setStatus('Non se puideron preparar os avisos neste navegador.');
    return handleError(err);
  }
  if (Notification.permission === 'denied') setStatus(DENIED);
  toggle.disabled = Notification.permission === 'denied' && !toggle.checked;
}

async function enable(): Promise<void> {
  const result = await enablePush();
  if (result === 'enabled') {
    setStatus(null);
    return toast('Avisos activados neste dispositivo');
  }
  toggle.checked = false;
  if (result === 'denied') {
    setStatus(DENIED);
    toggle.disabled = true;
  } else if (result === 'unconfigured') setStatus('Avisos non configurados no servidor.');
  else setStatus('Non se activaron os avisos: fai falta darlles permiso.');
}

toggle.addEventListener('change', async () => {
  const on = toggle.checked;
  toggle.disabled = true;
  try {
    if (on) await enable();
    else {
      await disablePush();
      toast('Avisos desactivados neste dispositivo');
    }
  } catch (err) {
    toggle.checked = !on;
    handleError(err);
  } finally {
    if (Notification.permission !== 'denied' || toggle.checked) toggle.disabled = false;
  }
});
