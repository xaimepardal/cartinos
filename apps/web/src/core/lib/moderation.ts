import { REPORT_REASONS, type BlockRequest, type ReportReason, type ReportRequest, type ReportType, type UserPublic } from '@colegas/shared';
import { iconSvg } from './icons.ts';
import { lang } from './lang.ts';
import { $, api, h, handleError, HttpError, svg, toast } from './ui.ts';
import { tr } from '../i18n.ts';

/** `person`: a quen se pode bloquear dende aquí (null se non se sabe quen é o autor). */
type Target = { type: ReportType; id: number; name: string; person: UserPublic | null };

let target: Target;
let onBlocked: () => void = () => {};

/** Conecta <ReportDialog>. `blocked`: chámase despois de bloquear a alguén. */
export function initReports(blocked: () => void = () => {}): void {
  onBlocked = blocked;
  const dialog = $<HTMLDialogElement>('#report-dialog');
  const reason = $<HTMLSelectElement>('#report-reason');
  for (const o of reason.options) if (o.value) o.textContent = REPORT_REASONS[o.value as ReportReason](lang);
  const send = $<HTMLButtonElement>('#report-send');
  const block = $<HTMLInputElement>('#report-block');
  const onlyBlock = $<HTMLButtonElement>('#report-only-block');
  const error = $('#report-error');

  const run = async (fn: () => Promise<string>) => {
    send.disabled = onlyBlock.disabled = true;
    error.textContent = '';
    try {
      const message = await fn();
      dialog.close();
      toast(message);
    } catch (err) {
      if (err instanceof HttpError && err.status !== 401) error.textContent = err.message;
      else handleError(err);
    }
    send.disabled = !reason.value;
    onlyBlock.disabled = false;
  };
  const blockPerson = async () => {
    const { username } = target.person!;
    await api<UserPublic>('POST', '/blocks', { username } satisfies BlockRequest);
    onBlocked();
    return tr('Bloqueaches a {user}. Podes desfacelo no perfil', { user: username });
  };

  reason.addEventListener('change', () => (send.disabled = !reason.value));
  $('#report-cancel').addEventListener('click', () => dialog.close());
  onlyBlock.addEventListener('click', () => void run(blockPerson));
  $('#report-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!reason.value) return;
    void run(async () => {
      const { type, id } = target;
      // Primeiro o bloqueo: pódese repetir se a denuncia falla.
      if (target.person && block.checked) await blockPerson();
      await api('POST', '/reports', {
        type, id, reason: reason.value as ReportReason, details: $<HTMLTextAreaElement>('#report-details').value.trim(),
      } satisfies ReportRequest);
      return tr('Denuncia enviada. Grazas por avisar');
    });
  });
}

export function openReport(t: Target): void {
  target = t;
  $<HTMLFormElement>('#report-form').reset();
  $('#report-title').textContent = t.type === 'user' ? tr('Denunciar ou bloquear a {name}', { name: t.name }) : tr('Denunciar «{name}»', { name: t.name });
  $('#report-error').textContent = '';
  $('#report-block-row').hidden = $('#report-only-block').hidden = t.person === null;
  $('#report-block-label').textContent = t.person ? tr('Bloquear tamén a {user}: non poderedes buscarvos nin invitarvos', { user: t.person.username }) : '';
  $<HTMLButtonElement>('#report-send').disabled = true;
  $<HTMLDialogElement>('#report-dialog').showModal();
}

export function flagButton(t: Target): HTMLButtonElement {
  const label = t.type === 'user' ? tr('Denunciar ou bloquear a {name}', { name: t.name }) : tr('Denunciar {name}', { name: t.name });
  const b = h('button', { type: 'button', class: 'icon-button', 'aria-label': label, title: label }, svg(iconSvg('flag')));
  b.addEventListener('click', () => openReport(t));
  return b;
}

export const flagPerson = (u: UserPublic): HTMLButtonElement => flagButton({ type: 'user', id: u.id, name: u.username, person: u });
