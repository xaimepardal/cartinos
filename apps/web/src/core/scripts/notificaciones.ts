import {
  type AcceptInvitationResponse,
  type AppNotification,
  type Invitation,
  type InvitationListResponse,
  type NotificationListResponse,
} from '@colegas/shared';
import { iconSvg, type IconName } from '../lib/icons.ts';
import type { WebModule } from '../lib/module.ts';
import { flagButton, initReports } from '../lib/moderation.ts';
import { $, api, formatDateTime, h, handleError, loadMe, parseServerDate, relativeTime, setUnreadCount, svg, userAvatar } from '../lib/ui.ts';
import { tr } from '../i18n.ts';

const CORE_ICONS: Record<string, IconName> = {
  admin_message: 'campaign',
  invitation: 'personAdd',
  invitation_accepted: 'check',
  invitation_rejected: 'close',
  report_received: 'flag',
  report_resolved: 'flag',
  content_removed: 'flag',
};
let modules: readonly WebModule[] = [];
let icons = CORE_ICONS;

const list = $('#notification-list');
const more = $<HTMLButtonElement>('#more');
let lastId: number | null = null;

/**
 * Solo rutas internas: evita abrir URLs externas o "javascript:". Además de "//", rechaza "/\" (el parser lo trata
 * como "//") y comprueba que, resuelta, la url siga en este origen.
 */
function safeUrl(url: string): string {
  if (!url.startsWith('/') || url.startsWith('//') || url.startsWith('/\\')) return '/';
  try {
    const u = new URL(url, location.origin);
    return u.origin === location.origin ? u.pathname + u.search + u.hash : '/';
  } catch {
    return '/';
  }
}

function item(n: AppNotification): HTMLLIElement {
  const date = parseServerDate(n.createdAt);
  const valid = !Number.isNaN(date.getTime());
  // Regla 30: texto libre del admin (texto plano, con sus saltos de línea) y su remitente.
  const fromAdmin = n.kind === 'admin_message';
  return h(
    'li',
    null,
    h(
      'a',
      { class: `list-item notification${n.read ? '' : ' notification--unread'}${fromAdmin ? ' notification--admin' : ''}`, href: safeUrl(n.url) },
      h('span', { class: 'notification__icon' }, svg(iconSvg(icons[n.kind] ?? 'notifications'))),
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, n.read ? null : h('span', { class: 'visually-hidden' }, tr('Sen ler: ')), n.title),
        fromAdmin ? h('span', { class: 'list-item__supporting notification__from' }, tr('De: administración')) : null,
        h('span', { class: `list-item__supporting${fromAdmin ? ' notification__message' : ''}` }, n.body),
        valid ? h('time', { class: 'notification__time', datetime: date.toISOString(), title: formatDateTime(date) }, relativeTime(date)) : null,
      ),
      n.read ? null : h('span', { class: 'notification__dot', 'aria-hidden': 'true' }),
    ),
  );
}

// ---- Invitacións (regla 35) ----

function invitationItem(i: Invitation): HTMLLIElement {
  const kind = modules.map((m) => m.invitations[i.type]).find(Boolean);
  const answer = (label: string, cls: string, fn: () => Promise<unknown>) => {
    const b = h('button', { type: 'button', class: `btn ${cls}`, 'aria-label': tr('{action} a invitación a {name}', { action: label, name: i.name }) }, label);
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await fn();
      } catch (err) {
        handleError(err);
        // Puido cancelarse ou cambiar: amósase o que hai agora.
        await loadInvitations().catch(handleError);
      }
    });
    return b;
  };
  return h('li', { class: 'list-item' },
    userAvatar(i.from, 'avatar--sm'),
    h('span', { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, i.name),
      h('span', { class: 'list-item__supporting' }, tr('{user} invítate {to}', { user: i.from.username, to: kind?.to ?? '' })),
      kind?.details ? h('span', { class: 'list-item__supporting' }, kind.details(i, true)) : null,
      h('span', { class: 'vote-row' },
        answer(tr('Aceptar'), 'btn--filled', async () => {
          location.href = safeUrl((await api<AcceptInvitationResponse>('POST', `/invitations/${i.id}/accept`)).url);
        }),
        answer(tr('Rexeitar'), 'btn--outlined', async () => {
          await api('DELETE', `/invitations/${i.id}`);
          await loadInvitations();
        }))),
    flagButton({ type: i.type, id: i.targetId, name: i.name, person: i.from }));
}

async function loadInvitations(): Promise<void> {
  const { invitations } = await api<InvitationListResponse>('GET', '/invitations');
  $('#invitation-list').replaceChildren(...invitations.map(invitationItem));
  $('#invitations').hidden = invitations.length === 0;
}

async function load(): Promise<NotificationListResponse> {
  const res = await api<NotificationListResponse>('GET', `/notifications${lastId === null ? '' : `?before=${lastId}`}`);
  list.append(...res.notifications.map(item));
  lastId = res.notifications.at(-1)?.id ?? lastId;
  more.hidden = !res.hasMore;
  list.hidden = list.childElementCount === 0;
  $('#empty').hidden = list.childElementCount > 0;
  return res;
}

export async function initNotifications(mods: readonly WebModule[]): Promise<void> {
  modules = mods;
  icons = Object.assign({}, CORE_ICONS, ...mods.map((m) => m.notificationIcons));
  initReports(() => void loadInvitations().catch(handleError));
  let first: NotificationListResponse;
  try {
    [, first] = await Promise.all([loadMe(), load(), loadInvitations()]);
  } catch (err) {
    return handleError(err);
  } finally {
    $('#loading').hidden = true;
  }
  $('#notifications').hidden = false;
  if (first.unread === 0) return;
  // Tras pintar (las no leídas siguen resaltadas en esta visita), se marcan todas como leídas.
  requestAnimationFrame(() => {
    api<void>('POST', '/notifications/read')
      .then(() => setUnreadCount(0))
      .catch(handleError);
  });
}

more.addEventListener('click', async () => {
  more.disabled = true;
  try {
    await load();
  } catch (err) {
    handleError(err);
  } finally {
    more.disabled = false;
  }
});
