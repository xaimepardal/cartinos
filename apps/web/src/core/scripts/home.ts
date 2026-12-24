import {
  normalizeUsername,
  TERMS_VERSION,
  validateUsername,
  type AcceptTermsRequest,
  type EmailVerifyResponse,
  type MeResponse,
  type PublicSettings,
  type RegisterRequest,
  type RegisterResponse,
} from '@colegas/shared';
import { initEmailCode } from '../lib/email-code.ts';
import {
  createPasskey, dismissPasskeyOffer, loginWithPasskey, offerPasskeyNext, passkeyErrorText, passkeysSupported, saveTicket, shouldOfferPasskey, takeTicket,
} from '../lib/passkey.ts';
import { takeInvite } from '../lib/invite-link-pending.ts';
import { maybeAskPush } from './push-prompt.ts';
import { showRelease } from './release-prompt.ts';
import { $, api, handleError, HttpError, setAppBarMe, setFieldError, toast } from '../lib/ui.ts';
import { lang } from '../lib/lang.ts';
import { tr } from '../i18n.ts';

const loading = $('#loading');

/** `show`: el contenido del inicio, ya con sesión y condiciones aceptadas. */
export async function initHome(show: () => Promise<void>): Promise<void> {
  let me: MeResponse;
  try {
    me = await api<MeResponse>('GET', '/me');
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) await showLogin();
    else handleError(err);
    loading.hidden = true;
    return;
  }
  setAppBarMe(me);
  if (!me.termsAccepted) await askTerms();
  if (shouldOfferPasskey()) await offerPasskey(me);
  const invite = takeInvite();
  if (invite) return location.replace(`/convite#${invite}`);
  $('#add-email').hidden = me.hasEmail;
  try {
    await show();
    $('#home').hidden = false;
  } catch (err) {
    handleError(err);
  }
  loading.hidden = true;
  // Un modal por visita.
  void (me.newRelease ? showRelease() : maybeAskPush());
}

/** Se resuelve al aceptar las condiciones (regla 37). */
function askTerms(): Promise<void> {
  loading.hidden = true;
  $('#terms').hidden = false;
  const check = $<HTMLInputElement>('#terms-check');
  const accept = $<HTMLButtonElement>('#terms-accept');
  check.addEventListener('change', () => (accept.disabled = !check.checked));
  return new Promise((resolve) => {
    accept.addEventListener('click', async () => {
      accept.disabled = true;
      try {
        await api<void>('POST', '/me/terms', { version: TERMS_VERSION } satisfies AcceptTermsRequest);
        $('#terms').hidden = true;
        resolve();
      } catch (err) {
        accept.disabled = false;
        handleError(err);
      }
    });
  });
}

// ---- Entrar y registrarse (regla 27) ----

async function showLogin(): Promise<void> {
  const ticket = takeTicket();
  if (ticket) return showRegister(ticket);
  // En el navegador, primero la portada, que enlaza aquí con ?entrar. La app instalada (PWA, TWA) entra directa.
  if (!new URLSearchParams(location.search).has('entrar') && matchMedia('(display-mode: browser)').matches) return location.replace(`/${lang}`);
  // Si falla, se muestra el formulario igualmente: el servidor decide.
  const settings = await api<PublicSettings>('GET', '/settings/public').catch(() => null);
  const closed = $('#login-closed');
  if (settings?.usersFull) closed.textContent = tr('Colegas chegou ao máximo de usuarios: de momento só poden entrar as contas que xa existen.');
  closed.hidden = settings?.openRegistration !== false;
  $('#login').hidden = false;

  const email = initEmailCode<EmailVerifyResponse>({
    base: '/auth/email',
    hint: tr('Escríbeo aquí ou abre a ligazón do email.'),
    onDone: (res) => {
      if ('ticket' in res) {
        $('#login').hidden = true;
        showRegister(res.ticket);
      } else {
        offerPasskeyNext();
        location.reload();
      }
    },
  });
  const passkey = $<HTMLButtonElement>('#login-passkey');
  passkey.hidden = !passkeysSupported();
  passkey.addEventListener('click', async () => {
    passkey.disabled = true;
    try {
      if (await loginWithPasskey()) return location.reload();
    } catch (err) {
      toast(passkeyErrorText(err));
    }
    passkey.disabled = false;
  });
  email.focus();
}

function showRegister(ticket: string): void {
  const form = $<HTMLFormElement>('#register-form');
  const input = $<HTMLInputElement>('#username');
  const submit = $<HTMLButtonElement>('button[type=submit]', form);
  const terms = $<HTMLInputElement>('#register-terms');
  const ready = () => validateUsername(input.value) === null && terms.checked;
  // Recargar la página no debe obligar a pedir otro código.
  saveTicket(ticket);
  $('#register').hidden = false;
  input.focus();

  input.addEventListener('input', () => {
    const err = validateUsername(input.value);
    submit.disabled = !ready();
    setFieldError(input, input.value && err ? err.message : null);
  });
  terms.addEventListener('change', () => (submit.disabled = !ready()));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!ready()) return;
    submit.disabled = true;
    try {
      await api<RegisterResponse>('POST', '/auth/register', { username: normalizeUsername(input.value), ticket, terms: TERMS_VERSION } satisfies RegisterRequest);
      takeTicket();
      offerPasskeyNext();
      location.reload();
    } catch (err) {
      submit.disabled = false;
      if (err instanceof HttpError && err.field === 'username') {
        setFieldError(input, err.status === 409 ? tr('Ese nome xa existe. Proba con outro.') : err.message);
        return input.focus();
      }
      if (err instanceof HttpError && ['ticket_expired', 'email_taken', 'registration_closed', 'users_full'].includes(err.code)) {
        takeTicket();
        $('#register').hidden = true;
        toast(err.message);
        return void showLogin();
      }
      handleError(err);
    }
  });
}

/** Se resuelve al crear la passkey o al descartarla. */
function offerPasskey(me: MeResponse): Promise<void> {
  loading.hidden = true;
  $('#offer').hidden = false;
  const create = $<HTMLButtonElement>('#offer-create');
  return new Promise((resolve) => {
    const done = () => {
      $('#offer').hidden = true;
      resolve();
    };
    create.addEventListener('click', async () => {
      create.disabled = true;
      try {
        if (await createPasskey(me.user)) {
          toast(tr('Passkey creada'));
          return done();
        }
      } catch (err) {
        toast(passkeyErrorText(err));
      }
      create.disabled = false;
    });
    $('#offer-skip').addEventListener('click', () => {
      dismissPasskeyOffer();
      done();
    });
  });
}
