// Email y passkeys del perfil (regla 27).
import type { ChangeEmailResponse, Passkey, PasskeyListResponse, UserPublic } from '@colegas/shared';
import { initEmailCode } from '../lib/email-code.ts';
import { iconSvg } from '../lib/icons.ts';
import { createPasskey, passkeyErrorText, passkeysSupported } from '../lib/passkey.ts';
import { $, api, confirmDialog, h, handleError, parseServerDate, relativeTime, svg, toast } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

export function initAccess(user: UserPublic, email: string | null): void {
  const editor = $('#email-editor');
  const form = initEmailCode<ChangeEmailResponse>({
    base: '/me/email',
    hint: tr('Escríbeo aquí para confirmalo.'),
    onDone: (res) => {
      form.reset();
      render(res.email);
      toast(tr('Email gardado'));
    },
  });
  const render = (email: string | null) => {
    $('#email-current').textContent = email ?? '';
    $('#email-current').hidden = email === null;
    $('#email-edit').hidden = email === null;
    editor.hidden = email !== null;
  };
  render(email);
  $('#email-edit').addEventListener('click', () => {
    $('#email-edit').hidden = true;
    editor.hidden = false;
    form.focus();
  });
  void initPasskeys(user);
}

async function initPasskeys(user: UserPublic): Promise<void> {
  const list = $('#passkey-list');
  const add = $<HTMLButtonElement>('#passkey-add');
  add.hidden = !passkeysSupported();
  $('#passkey-unsupported').hidden = passkeysSupported();

  const load = async () => {
    const { passkeys } = await api<PasskeyListResponse>('GET', '/me/passkeys');
    list.replaceChildren(...passkeys.map(item));
    list.hidden = passkeys.length === 0;
  };
  const item = (p: Passkey) => {
    const remove = h('button', { class: 'icon-button', type: 'button', 'aria-label': tr('Eliminar a passkey {name}', { name: p.name }) }, svg(iconSvg('delete')));
    remove.addEventListener('click', async () => {
      if (!(await confirmDialog($<HTMLDialogElement>('#passkey-dialog')))) return;
      try {
        await api<void>('DELETE', `/me/passkeys/${p.id}`);
        toast(tr('Passkey eliminada'));
        await load();
      } catch (err) {
        handleError(err);
      }
    });
    const used = p.lastUsedAt ? tr('Usada {time}', { time: relativeTime(parseServerDate(p.lastUsedAt)) }) : tr('Creada {time}', { time: relativeTime(parseServerDate(p.createdAt)) });
    return h('li', { class: 'list-item' }, svg(iconSvg('vpnKey')),
      h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, p.name), h('span', { class: 'list-item__supporting' }, used)), remove);
  };
  add.addEventListener('click', async () => {
    add.disabled = true;
    try {
      if (await createPasskey(user)) {
        toast(tr('Passkey creada'));
        await load();
      }
    } catch (err) {
      toast(passkeyErrorText(err));
    } finally {
      add.disabled = false;
    }
  });
  await load().catch(handleError);
}
