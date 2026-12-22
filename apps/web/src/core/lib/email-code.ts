import { normalizeEmail, validateEmail, type EmailStartResponse } from '@colegas/shared';
import { createCodeInput } from './code.ts';
import { $, api, handleError, HttpError, setFieldError, toast } from './ui.ts';
import { tr } from '../i18n.ts';

const RESEND_WAIT_MS = 30_000;

/** Maneja <EmailCode>. `base`: '/auth/email' (entrar) o '/me/email' (perfil). `hint` va tras "Enviamos un código a…". */
export function initEmailCode<T>(opts: { base: string; hint: string; onDone: (res: T) => void }): { reset(): void; focus(): void } {
  const form = $<HTMLFormElement>('#email-form');
  const input = $<HTMLInputElement>('#email');
  const submit = $<HTMLButtonElement>('#email-submit');
  const step = $('#email-code');
  const message = $('#email-code-message');
  const resend = $<HTMLButtonElement>('#email-resend');
  let challenge = '';
  let timer: ReturnType<typeof setTimeout> | undefined;

  const code = createCodeInput($('#email-code-boxes'), { onChange: () => (message.textContent = ''), onComplete: (v) => void verify(v) });

  /** Los 401 de aquí son del código, no de la sesión: handleError los mandaría al inicio. */
  const show = (err: unknown): void => {
    if (err instanceof HttpError) message.textContent = err.message;
    else handleError(err);
  };

  async function send(): Promise<void> {
    challenge = (await api<EmailStartResponse>('POST', `${opts.base}/start`, { email: normalizeEmail(input.value) })).challenge;
    code.clear();
    code.setDisabled(false);
    message.textContent = '';
    resend.disabled = true;
    clearTimeout(timer);
    timer = setTimeout(() => (resend.disabled = false), RESEND_WAIT_MS);
  }

  async function verify(value: string): Promise<void> {
    code.setDisabled(true);
    try {
      opts.onDone(await api<T>('POST', `${opts.base}/verify`, { challenge, code: value }));
    } catch (err) {
      code.setDisabled(false);
      code.clear();
      code.error();
      show(err);
      if (err instanceof HttpError && err.code === 'code_expired') resend.disabled = false;
      code.focus();
    }
  }

  function reset(): void {
    step.hidden = true;
    form.hidden = false;
    submit.disabled = validateEmail(input.value) !== null;
  }

  input.addEventListener('input', () => {
    submit.disabled = validateEmail(input.value) !== null;
    setFieldError(input, null);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const invalid = validateEmail(input.value);
    if (invalid) return setFieldError(input, invalid.message);
    submit.disabled = true;
    try {
      await send();
      $('#email-code-text').textContent = tr('Enviamos un código a {value}. {hint}', { value: normalizeEmail(input.value), hint: opts.hint });
      form.hidden = true;
      step.hidden = false;
      code.focus();
    } catch (err) {
      submit.disabled = false;
      if (err instanceof HttpError && err.status !== 401) setFieldError(input, err.message);
      else handleError(err);
    }
  });
  $('#email-change').addEventListener('click', () => {
    reset();
    input.focus();
  });
  resend.addEventListener('click', async () => {
    resend.disabled = true;
    try {
      await send();
      toast(tr('Enviamos outro código'));
      code.focus();
    } catch (err) {
      resend.disabled = false;
      show(err);
    }
  });
  return { reset, focus: () => input.focus() };
}
