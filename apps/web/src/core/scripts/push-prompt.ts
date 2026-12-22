import { enablePush, isIos, isStandalone, pushSupported, registration } from '../lib/push.ts';
import { $, handleError, toast } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

/** Tras «Agora non» no se vuelve a preguntar en este dispositivo hasta pasados estos días. */
const SNOOZE_DAYS = 30;
const KEY = 'colegas.pushPrompt';

function snoozed(): boolean {
  try {
    const at = Number(localStorage.getItem(KEY));
    return at > 0 && Date.now() - at < SNOOZE_DAYS * 86_400_000;
  } catch {
    return false;
  }
}

function snooze(): void {
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {
    // Sin almacenamiento se volverá a preguntar la próxima vez; no es grave.
  }
}

/** Ofrece activar los avisos al entrar si este dispositivo aún no los tiene (ni los bloqueó). */
export async function maybeAskPush(): Promise<void> {
  // En iOS solo hay push en la app instalada en la pantalla de inicio (Perfil explica cómo).
  if (!pushSupported() || (isIos() && !isStandalone()) || Notification.permission === 'denied' || snoozed()) return;
  try {
    if (Notification.permission === 'granted' && (await (await registration()).pushManager.getSubscription())) return;
  } catch {
    return; // Sin service worker no hay push: no tiene sentido preguntar.
  }

  const dialog = $<HTMLDialogElement>('#push-prompt');
  const ok = $<HTMLButtonElement>('#push-prompt-ok');
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'enabled') snooze();
  }, { once: true });
  // requestPermission tiene que ir directamente en el clic (Safari y Firefox exigen el gesto del usuario).
  ok.addEventListener('click', async () => {
    ok.disabled = true;
    try {
      const result = await enablePush();
      if (result === 'enabled') {
        dialog.close('enabled');
        toast(tr('Avisos activados neste dispositivo'));
        return;
      }
      dialog.close(result);
      if (result === 'denied') toast(tr('Bloqueaches os avisos. Podes activalos máis tarde no Perfil.'));
      else if (result === 'unconfigured') toast(tr('Os avisos non están configurados no servidor.'));
    } catch (err) {
      dialog.close('error');
      handleError(err);
    } finally {
      ok.disabled = false;
    }
  });
  dialog.showModal();
}
