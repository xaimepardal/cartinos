import type { GroupListResponse, GroupSummary } from '@cartinos/shared';
import { avatarStack } from '../lib/groups.ts';
import { totalsLine } from '../lib/products.ts';
import { $, api, h, handleError, loadMe } from '../lib/ui.ts';

async function init(): Promise<void> {
  let data: GroupListResponse;
  try {
    [, data] = await Promise.all([loadMe(), api<GroupListResponse>('GET', '/groups')]);
  } catch (err) {
    return handleError(err);
  } finally {
    $('#loading').hidden = true;
  }
  const list = $('#group-list');
  const groups = [...data.groups].sort((a, b) => a.name.localeCompare(b.name, 'es'));
  list.replaceChildren(...groups.map(groupItem));
  list.hidden = groups.length === 0;
  $('#empty').hidden = groups.length > 0;
  $('#groups').hidden = false;
}

function groupItem(g: GroupSummary): HTMLLIElement {
  const n = g.members.length;
  return h(
    'li',
    null,
    h(
      'a',
      { class: 'list-item', href: `/group?id=${g.id}` },
      h(
        'span',
        { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, g.name),
        h('span', { class: 'list-item__supporting' }, `${n} ${n === 1 ? 'miembro' : 'miembros'}${g.isAdmin ? ' · Administras' : ''}`),
        totalsLine(g.totals),
      ),
      avatarStack(g.members),
    ),
  );
}

void init();
