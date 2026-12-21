// Email y passkeys del perfil (regla 27).
import type { MyAccountResponse, Passkey, PasskeyListResponse, UserPublic } from '@colegas/shared';
import { initEmailCode } from '../lib/email-code.ts';
import { iconSvg } from '../lib/icons.ts';
import { createPasskey, passkeyErrorText, passkeysSupported } from '../lib/passkey.ts';
import { $, api, confirmDialog, h, handleError, parseServerDate, relativeTime, svg, toast } from '../lib/ui.ts';

let current: string | null = null;
export const hasEmail = (): boolean => current !== null;

export function initAccess(user: UserPublic, email: string | null): void {
  const editor = $('#email-editor');
  const form = initEmailCode<MyAccountResponse>({
    base: '/me/email',
    hint: 'Escríbeo aquí para confirmalo.',
    onDone: (res) => {
      form.reset();
      render(res.email);
      toast('Email gardado');
    },
  });
  const render = (email: string | null) => {
    current = email;
    $('#email-current').textContent = current ?? '';
    $('#email-current').hidden = current === null;
    $('#email-edit').hidden = current === null;
    $('#email-missing').hidden = current !== null;
    editor.hidden = current !== null;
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
    const remove = h('button', { class: 'icon-button', type: 'button', 'aria-label': `Eliminar a passkey ${p.name}` }, svg(iconSvg('delete')));
    remove.addEventListener('click', async () => {
      if (!(await confirmDialog($<HTMLDialogElement>('#passkey-dialog')))) return;
      try {
        await api<void>('DELETE', `/me/passkeys/${p.id}`);
        toast('Passkey eliminada');
        await load();
      } catch (err) {
        handleError(err);
      }
    });
    const used = p.lastUsedAt ? `Usada ${relativeTime(parseServerDate(p.lastUsedAt))}` : `Creada ${relativeTime(parseServerDate(p.createdAt))}`;
    return h('li', { class: 'list-item' }, svg(iconSvg('vpnKey')),
      h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, p.name), h('span', { class: 'list-item__supporting' }, used)), remove);
  };
  add.addEventListener('click', async () => {
    add.disabled = true;
    try {
      if (await createPasskey(user)) {
        toast('Passkey creada');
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
