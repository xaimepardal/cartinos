import {
  formatCents,
  type AcceptInvitationResponse,
  type AppNotification,
  type Invitation,
  type InvitationListResponse,
  type NotificationKind,
  type NotificationListResponse,
} from '@colegas/shared';
import { iconSvg, type IconName } from '../lib/icons.ts';
import { flagButton, initReports } from '../lib/moderation.ts';
import { $, api, formatDateTime, h, handleError, loadMe, parseServerDate, relativeTime, setUnreadCount, svg, userAvatar } from '../lib/ui.ts';

const KIND_ICON: Record<NotificationKind, IconName> = {
  billing_due: 'event',
  payment_marked: 'paid',
  payment_confirmed: 'paid',
  payment_unmarked: 'undo',
  share_added: 'personAdd',
  share_changed: 'euro',
  share_removed: 'personRemove',
  product_archived: 'archive',
  charges_added: 'history',
  charge_changed: 'edit',
  product_unarchived: 'unarchive',
  price_changed: 'trending',
  vpn_updated: 'vpnKey',
  vpn_removed: 'vpnKey',
  admin_message: 'campaign',
  credit_refunded: 'savings',
  meetup_proposed: 'event',
  pot_expense: 'savings',
  pot_settled: 'paid',
  pot_unsettled: 'undo',
  pot_visibility: 'visibilityOff',
  invitation: 'personAdd',
  invitation_accepted: 'check',
  invitation_rejected: 'close',
  report_received: 'flag',
  report_resolved: 'flag',
  content_removed: 'flag',
};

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
      h('span', { class: 'notification__icon' }, svg(iconSvg(KIND_ICON[n.kind] ?? 'notifications'))),
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, n.read ? null : h('span', { class: 'visually-hidden' }, 'Sen ler: '), n.title),
        fromAdmin ? h('span', { class: 'list-item__supporting notification__from' }, 'De: administración') : null,
        h('span', { class: `list-item__supporting${fromAdmin ? ' notification__message' : ''}` }, n.body),
        valid ? h('time', { class: 'notification__time', datetime: date.toISOString(), title: formatDateTime(date) }, relativeTime(date)) : null,
      ),
      n.read ? null : h('span', { class: 'notification__dot', 'aria-hidden': 'true' }),
    ),
  );
}

// ---- Invitacións (regla 35) ----

const INVITED_TO: Record<Invitation['type'], string> = { product: 'á subscrición', calendar: 'ao calendario', pot: 'ao bote' };

function invitationItem(i: Invitation): HTMLLIElement {
  const answer = (label: string, cls: string, fn: () => Promise<unknown>) => {
    const b = h('button', { type: 'button', class: `btn ${cls}`, 'aria-label': `${label} a invitación a ${i.name}` }, label);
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
      h('span', { class: 'list-item__supporting' }, `${i.from.username} invítate ${INVITED_TO[i.type]}`),
      i.share ? h('span', { class: 'list-item__supporting' }, `Pagarías ${formatCents(i.share.monthlyCents)} ao mes, o día ${i.share.billingDay}`) : null,
      h('span', { class: 'vote-row' },
        answer('Aceptar', 'btn--filled', async () => {
          location.href = safeUrl((await api<AcceptInvitationResponse>('POST', `/invitations/${i.id}/accept`)).url);
        }),
        answer('Rexeitar', 'btn--outlined', async () => {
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

async function init(): Promise<void> {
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

initReports(() => void loadInvitations().catch(handleError));
void init();
