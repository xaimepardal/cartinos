import type { KeyLoginResponse, MeResponse } from '@cartinos/shared';
import { $, api, HttpError } from '../lib/ui.ts';

function showFailure(err: unknown): void {
  $('#status').hidden = true;
  $('#confirm').hidden = true;
  $('#failed').hidden = false;
  const title = $('#failed .headline');
  const detail = $('#failed .body-medium');
  title.textContent = err instanceof HttpError && err.code === 'account_disabled' ? 'Cuenta desactivada' : 'Enlace no válido';
  if (err instanceof HttpError && err.code === 'account_disabled') detail.textContent = 'Esta cuenta está desactivada. Habla con el administrador.';
  else if (!(err instanceof HttpError)) detail.textContent = 'No se pudo conectar. Inténtalo de nuevo con el mismo enlace.';
  else if (err.status === 429) detail.textContent = 'Demasiados intentos. Espera un minuto y vuelve a abrir el enlace.';
  else detail.textContent = 'Puede que lo hayas regenerado o que esté incompleto.';
}

/** Usuario con sesión en este navegador, o null si no hay sesión. */
async function currentUser(): Promise<MeResponse['user'] | null> {
  try {
    return (await api<MeResponse>('GET', '/me')).user;
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) return null;
    throw err;
  }
}

async function redeem(key: string): Promise<void> {
  await api<KeyLoginResponse>('POST', '/auth/key', { key });
  location.replace('/');
}

async function login(): Promise<void> {
  const key = new URLSearchParams(location.hash.slice(1)).get('k');
  // La clave no debe quedarse en el historial ni en la barra de direcciones.
  history.replaceState(null, '', location.pathname);
  $('#status').hidden = false;
  $('#failed').hidden = true;
  $('#confirm').hidden = true;
  try {
    if (!key) throw new HttpError(401, null);
    const me = await currentUser();
    if (!me) return await redeem(key);
    // Ya hay sesión: no se cambia de cuenta sin preguntar (un enlace ajeno no debe meterte en otra cuenta sin avisar).
    const owner = (await api<KeyLoginResponse>('POST', '/auth/key/check', { key })).user;
    if (owner.id === me.id) return location.replace('/');
    $('#status').hidden = true;
    $('#confirm-text').textContent = `Vas a entrar como ${owner.username}; se cerrará la sesión de ${me.username}.`;
    $('#confirm').hidden = false;
    const ok = $<HTMLButtonElement>('#confirm-ok');
    ok.textContent = `Entrar como ${owner.username}`;
    ok.onclick = () => {
      ok.disabled = true;
      redeem(key).catch((err: unknown) => {
        ok.disabled = false;
        showFailure(err);
      });
    };
  } catch (err) {
    showFailure(err);
  }
}

// Abrir otro enlace estando ya en /acceso solo cambia el fragmento: no recarga la página.
addEventListener('hashchange', () => void login());
void login();
