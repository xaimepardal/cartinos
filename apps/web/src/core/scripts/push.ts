import { disablePush, enablePush, fetchPublicKey, isIos, isStandalone, pushSupported, registration, toInput } from '../lib/push.ts';
import { $, api, handleError, HttpError, toast } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

export { disablePush };

const row = $('#push-row');
const toggle = $<HTMLInputElement>('#push-toggle');
const status = $('#push-status');

function setStatus(text: string | null): void {
  status.textContent = text ?? '';
  status.hidden = !text;
}

const DENIED = tr('Bloqueaches os avisos para Colegas. Para activalos, permite as notificacións deste sitio nos axustes do navegador e recarga a páxina.');

export async function initPush(): Promise<void> {
  if (isIos() && !isStandalone()) {
    $('#push-ios').hidden = false;
    return;
  }
  row.hidden = false;
  if (!pushSupported()) return setStatus(tr('Este navegador non admite avisos.'));

  try {
    if ((await fetchPublicKey()) === null) return setStatus(tr('Avisos non configurados no servidor.'));
    const sub = await (await registration()).pushManager.getSubscription();
    toggle.checked = sub !== null && Notification.permission === 'granted';
    // Reenvía la suscripción existente por si el servidor la perdió (alta idempotente por endpoint).
    if (toggle.checked && sub) {
      api<void>('POST', '/push/subscriptions', toInput(sub)).catch(async (err: unknown) => {
        // Sin red no se toca nada; si el servidor la rechaza, el interruptor no puede quedar activado sin avisos reales.
        if (!(err instanceof HttpError) || err.status >= 500) return;
        await sub.unsubscribe().catch(() => {});
        toggle.checked = false;
        setStatus(tr('Os avisos desactiváronse: o servidor rexeitou este dispositivo ({message}). Volve activalos.', { message: err.message }));
      });
    }
  } catch (err) {
    setStatus(tr('Non se puideron preparar os avisos neste navegador.'));
    return handleError(err);
  }
  if (Notification.permission === 'denied') setStatus(DENIED);
  toggle.disabled = Notification.permission === 'denied' && !toggle.checked;
}

async function enable(): Promise<void> {
  const result = await enablePush();
  if (result === 'enabled') {
    setStatus(null);
    return toast(tr('Avisos activados neste dispositivo'));
  }
  toggle.checked = false;
  if (result === 'denied') {
    setStatus(DENIED);
    toggle.disabled = true;
  } else if (result === 'unconfigured') setStatus(tr('Avisos non configurados no servidor.'));
  else setStatus(tr('Non se activaron os avisos: fai falta darlles permiso.'));
}

toggle.addEventListener('change', async () => {
  const on = toggle.checked;
  toggle.disabled = true;
  try {
    if (on) await enable();
    else {
      await disablePush();
      toast(tr('Avisos desactivados neste dispositivo'));
    }
  } catch (err) {
    toggle.checked = !on;
    handleError(err);
  } finally {
    if (Notification.permission !== 'denied' || toggle.checked) toggle.disabled = false;
  }
});
