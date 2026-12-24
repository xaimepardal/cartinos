// Regla 45: maneja <InviteLinkDialog>.
import type { InviteLink, InviteLinkResponse } from '@colegas/shared';
import { renderSVG } from 'uqr';
import { $, api, dayMonth, handleError, HttpError, parseServerDate, svg, toast } from './ui.ts';
import { tr } from '../i18n.ts';

type Target = {
  type: string;
  id: number;
  name: string;
  /** Si hay algo que elegir antes de crearlo. */
  offer?: {
    prepare: () => void;
    /** Campos de POST /invite-links; null si no son válidos. */
    read: () => object | null;
    note: (link: any) => string;
  };
};

const dialog = $<HTMLDialogElement>('#invite-link-dialog');
const offerForm = $<HTMLFormElement>('#invite-link-offer');
const ready = $('#invite-link-ready');
const error = $('#invite-link-error');
const disable = $<HTMLButtonElement>('#invite-link-disable');
const create = $<HTMLButtonElement>('#invite-link-create');
let target: Target;
let url = '';

const query = () => `/invite-links?type=${target.type}&id=${target.id}`;
const shareText = () => tr('Únete a «{name}» en Colegas', { name: target.name });

function show(link: InviteLink | null): void {
  offerForm.hidden = link !== null;
  ready.hidden = disable.hidden = link === null;
  error.textContent = '';
  if (!link) return target.offer?.prepare();
  url = `${location.origin}/convite#${link.token}`;
  $('#invite-link-qr').replaceChildren(svg(renderSVG(url, { border: 1 })));
  const until = parseServerDate(link.expiresAt);
  $('#invite-link-note').textContent = [
    target.offer?.note(link),
    tr('Quen teña a ligazón pode unirse ata o {date}.', { date: dayMonth(until.getDate(), until.getMonth() + 1) }),
  ].filter(Boolean).join(' ');
  $<HTMLAnchorElement>('#invite-link-whatsapp').href = `https://wa.me/?text=${encodeURIComponent(`${shareText()}: ${url}`)}`;
}

const newLink = async (extra: object = {}): Promise<InviteLink | null> =>
  (await api<InviteLinkResponse>('POST', '/invite-links', { type: target.type, id: target.id, ...extra })).link;

export async function openInviteLink(t: Target): Promise<void> {
  target = t;
  try {
    const { link } = await api<InviteLinkResponse>('GET', query());
    show(link ?? (t.offer ? null : await newLink()));
  } catch (err) {
    return handleError(err);
  }
  $('#invite-link-title').textContent = tr('Invitar a «{name}»', { name: t.name });
  dialog.showModal();
}

offerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = target.offer?.read();
  if (!body) return;
  create.disabled = true;
  try {
    show(await newLink(body));
  } catch (err) {
    if (err instanceof HttpError && err.status !== 401) error.textContent = err.message;
    else handleError(err);
  }
  create.disabled = false;
});

const canShare = typeof navigator.share === 'function';
$('#invite-link-share').hidden = !canShare;
$('#invite-link-whatsapp').hidden = canShare;
$('#invite-link-share').addEventListener('click', () => {
  // Cancelar también rechaza la promesa.
  navigator.share({ text: shareText(), url }).catch(() => {});
});
$('#invite-link-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(url);
    toast(tr('Ligazón copiada'));
  } catch {
    toast(tr('Non se puido copiar a ligazón'));
  }
});
disable.addEventListener('click', async () => {
  disable.disabled = true;
  try {
    await api('DELETE', query());
    dialog.close();
    toast(tr('Ligazón desactivada'));
  } catch (err) {
    handleError(err);
  }
  disable.disabled = false;
});
$('#invite-link-close').addEventListener('click', () => dialog.close());
