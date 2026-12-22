import type { EmailCheckResponse, EmailVerifyResponse, MeResponse } from '@colegas/shared';
import { offerPasskeyNext, saveTicket } from '../lib/passkey.ts';
import { $, api, HttpError } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

function showFailure(err: unknown): void {
  $('#status').hidden = true;
  $('#confirm').hidden = true;
  $('#failed').hidden = false;
  const title = $('#failed .headline');
  const detail = $('#failed .body-medium');
  title.textContent = err instanceof HttpError && err.code === 'account_disabled' ? tr('Conta desactivada') : tr('Ligazón non válida');
  if (err instanceof HttpError && err.code === 'account_disabled') detail.textContent = tr('Esta conta está desactivada. Fala co administrador.');
  else if (!(err instanceof HttpError)) detail.textContent = tr('Non se puido conectar. Téntao de novo coa mesma ligazón.');
  else if (err.status === 429) detail.textContent = tr('Demasiados intentos. Agarda un minuto e volve abrir a ligazón.');
  else detail.textContent = err.code === 'link_expired' ? tr('Caduca aos 10 minutos e só serve unha vez. Pide outra dende o inicio.') : tr('Pide outra dende o inicio.');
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

function confirm(title: string, text: string, label: string, action: () => Promise<void>): void {
  $('#status').hidden = true;
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm').hidden = false;
  const ok = $<HTMLButtonElement>('#confirm-ok');
  ok.textContent = label;
  ok.disabled = false;
  ok.onclick = () => {
    ok.disabled = true;
    action().catch(showFailure);
  };
}

/** Enlace de un solo uso del email: se confirma siempre, para que no lo gaste un antivirus de correo al abrirlo. */
async function emailLink(token: string): Promise<void> {
  const { email, user } = await api<EmailCheckResponse>('POST', '/auth/email/check', { token });
  const me = await currentUser();
  const leaving = me && me.id !== user?.id ? ` ${tr('Pecharase a sesión de {user}.', { user: me.username })}` : '';
  confirm(user ? tr('Ola, {user}', { user: user.username }) : tr('Crear a túa conta'), `${email}.${leaving}`, user ? tr('Entrar') : tr('Continuar'), async () => {
    const res = await api<EmailVerifyResponse>('POST', '/auth/email/verify', { token });
    if ('ticket' in res) {
      // El inicio pide el nombre de usuario solo sin sesión.
      if (me) await api<void>('POST', '/auth/logout');
      saveTicket(res.ticket);
    } else offerPasskeyNext();
    location.replace('/');
  });
}

async function login(): Promise<void> {
  const hash = new URLSearchParams(location.hash.slice(1));
  const token = hash.get('t');
  // El token no debe quedarse en el historial ni en la barra de direcciones.
  history.replaceState(null, '', location.pathname);
  $('#status').hidden = false;
  $('#failed').hidden = true;
  $('#confirm').hidden = true;
  try {
    if (token) await emailLink(token);
    else throw new HttpError(401, null);
  } catch (err) {
    showFailure(err);
  }
}

// Abrir otro enlace estando ya en /acceso solo cambia el fragmento: no recarga la página.
addEventListener('hashchange', () => void login());
void login();
