import type { KeyLoginResponse } from '@cartinos/shared';
import { $, api, HttpError } from '../lib/ui.ts';

async function login(): Promise<void> {
  const key = new URLSearchParams(location.hash.slice(1)).get('k');
  // La clave no debe quedarse en el historial ni en la barra de direcciones.
  history.replaceState(null, '', location.pathname);
  $('#status').hidden = false;
  $('#failed').hidden = true;
  try {
    if (!key) throw new HttpError(401, null);
    await api<KeyLoginResponse>('POST', '/auth/key', { key });
    location.replace('/');
  } catch (err) {
    $('#status').hidden = true;
    $('#failed').hidden = false;
    const title = $('#failed .headline');
    const detail = $('#failed .body-medium');
    title.textContent = err instanceof HttpError && err.code === 'account_disabled' ? 'Cuenta desactivada' : 'Enlace no válido';
    if (err instanceof HttpError && err.code === 'account_disabled') detail.textContent = 'Esta cuenta está desactivada. Habla con el administrador.';
    else if (!(err instanceof HttpError)) detail.textContent = 'No se pudo conectar. Inténtalo de nuevo con el mismo enlace.';
    else if (err.status === 429) detail.textContent = 'Demasiados intentos. Espera un minuto y vuelve a abrir el enlace.';
    else detail.textContent = 'Puede que lo hayas regenerado o que esté incompleto.';
  }
}

// Abrir otro enlace estando ya en /acceso solo cambia el fragmento: no recarga la página.
addEventListener('hashchange', () => void login());
void login();
