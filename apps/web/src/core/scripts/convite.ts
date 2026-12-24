import type { AcceptInvitationResponse, OpenInviteLinkResponse } from '@colegas/shared';
import { saveInvite } from '../lib/invite-link-pending.ts';
import type { WebModule } from '../lib/module.ts';
import { $, api, handleError, HttpError, userAvatar } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

type Invitation = Extract<OpenInviteLinkResponse, { invitation: unknown }>['invitation'];
const accept = $<HTMLButtonElement>('#invite-accept');
const reject = $<HTMLButtonElement>('#invite-reject');

function showFailure(err: unknown): void {
  $('#invite').hidden = true;
  $('#failed-text').textContent = (err as Error).message;
  $('#failed').hidden = false;
}

function show(i: Invitation, token: string, modules: readonly WebModule[]): void {
  const kind = modules.map((m) => m.invitations[i.type]).find(Boolean);
  $('#invite-avatar').replaceChildren(userAvatar(i.from, 'avatar--lg'));
  $('#invite-from').textContent = tr('{user} invítate {to}', { user: i.from.username, to: kind?.to ?? '' });
  $('#invite-name').textContent = i.name;
  const details = $('#invite-details');
  details.textContent = kind?.details?.(i, true) ?? '';
  details.hidden = details.textContent === '';
  $('#invite-login').hidden = i.id !== null;
  $('#invite-answer').hidden = i.id === null;
  $('#invite').hidden = false;
  if (i.id === null) return saveInvite(token);

  const answer = (action: () => Promise<string>) => async () => {
    accept.disabled = reject.disabled = true;
    try {
      location.replace(await action());
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return showFailure(err);
      accept.disabled = reject.disabled = false;
      handleError(err);
    }
  };
  accept.onclick = answer(async () => (await api<AcceptInvitationResponse>('POST', `/invitations/${i.id}/accept`)).url);
  reject.onclick = answer(async () => {
    await api('DELETE', `/invitations/${i.id}`);
    return '/';
  });
}

async function load(modules: readonly WebModule[]): Promise<void> {
  const token = location.hash.slice(1);
  $('#invite').hidden = $('#failed').hidden = true;
  $('#loading').hidden = false;
  try {
    const res = await api<OpenInviteLinkResponse>('POST', '/invite-links/open', { token });
    if ('url' in res) return location.replace(res.url);
    show(res.invitation, token, modules);
  } catch (err) {
    if (err instanceof HttpError && err.code === 'terms_required') {
      // El inicio pide aceptarlas y vuelve aquí.
      saveInvite(token);
      return location.replace('/');
    }
    showFailure(err);
  }
  $('#loading').hidden = true;
}

export function initInvite(modules: readonly WebModule[]): void {
  addEventListener('hashchange', () => void load(modules));
  void load(modules);
}
