// Regla 30: diálogo «Enviar aviso» (AdminDialogs.astro).
import { MAX_MESSAGE_BODY, MAX_MESSAGE_TITLE, validateAdminMessage, type AdminMessageRequest, type AdminMessageResponse } from '@colegas/shared';
import { adminApi, ask } from './admin.ts';
import { lang } from './lang.ts';
import { $, handleError, HttpError, toast } from './ui.ts';
import { tr } from '../i18n.ts';

const chars = (s: string) => Array.from(s).length;
const messageDialog = $<HTMLDialogElement>('#message-dialog');
const messageForm = $<HTMLFormElement>('#message-form');
const subject = $<HTMLInputElement>('#message-subject');
const messageBody = $<HTMLTextAreaElement>('#message-body');
const messageSend = $<HTMLButtonElement>('#message-send');
const messageError = $('#message-error');
let recipients: { ids: number[] | 'all'; name: string } | null = null;

function updateMessage(): void {
  $('#message-subject-count').textContent = `${chars(subject.value)} / ${MAX_MESSAGE_TITLE}`;
  $('#message-body-count').textContent = `${chars(messageBody.value)} / ${MAX_MESSAGE_BODY}`;
  const checked = validateAdminMessage({ userIds: recipients?.ids ?? [], title: subject.value, body: messageBody.value });
  messageSend.disabled = !checked.ok;
  const touched = subject.value !== '' || messageBody.value !== '';
  // Solo se avisa de pasarse del límite; los campos vacíos ya dejan "Enviar" desactivado.
  const tooLong = chars(subject.value.trim()) > MAX_MESSAGE_TITLE || chars(messageBody.value.trim()) > MAX_MESSAGE_BODY;
  messageError.textContent = !checked.ok && touched && tooLong ? checked.error.message(lang) : '';
}

export function openMessage(ids: number[] | 'all', name: string): void {
  recipients = { ids, name };
  messageForm.reset();
  $('#message-to').textContent = ids === 'all'
    ? tr('Para todos os usuarios activos (menos ti). Chégalles como aviso no historial e no móbil.')
    : tr('Para {name}. Chégalle como aviso no historial e no móbil.', { name });
  updateMessage();
  messageDialog.showModal();
  subject.focus();
}

subject.addEventListener('input', updateMessage);
messageBody.addEventListener('input', updateMessage);
$('#message-cancel').addEventListener('click', () => messageDialog.close());

messageForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const to = recipients;
  if (!to || messageSend.disabled) return;
  const body: AdminMessageRequest = { userIds: to.ids, title: subject.value, body: messageBody.value };
  const checked = validateAdminMessage(body);
  if (!checked.ok) {
    messageError.textContent = checked.error.message(lang);
    return;
  }
  if (to.ids === 'all' && !(await ask(tr('Enviar o aviso a todos?'), tr('«{title}» chegaralles a todos os usuarios activos.', { title: checked.value.title }), tr('Enviar'), false))) return;
  messageSend.disabled = true;
  try {
    const { sent } = await adminApi<AdminMessageResponse>('POST', '/messages', checked.value);
    messageDialog.close();
    toast(sent === 0 ? tr('Ninguén o recibiu (usuario desactivado?)') : tr('Aviso enviado a {to}', { to: sent > 1 ? tr('{n} usuarios', { n: sent }) : to.ids === 'all' ? tr('1 usuario') : to.name }));
  } catch (err) {
    messageSend.disabled = false;
    if (err instanceof HttpError && err.status === 400) messageError.textContent = err.message;
    else handleError(err);
  }
});
