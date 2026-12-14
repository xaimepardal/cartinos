import type { CalendarDetail, CalendarListResponse, CalendarSummary } from '@cartinos/shared';
import { $, api, confirmDialog, h, handleError, loadMe, setFieldError } from '../lib/ui.ts';
import { dayLabel } from '../lib/calendar.ts';

const list = $('#calendar-list');
const dialog = $<HTMLDialogElement>('#create-dialog');
const nameInput = $<HTMLInputElement>('#calendar-name');

function item(c: CalendarSummary): HTMLLIElement {
  const next = c.nextMeetup ? `Próxima: ${c.nextMeetup.title}, ${dayLabel(c.nextMeetup.day)}` : 'Sen quedadas propostas';
  return h('li', null, h('a', { class: 'list-item', href: `/quedada?id=${c.id}` },
    h('span', { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, c.name),
      h('span', { class: 'list-item__supporting' }, `${c.members} ${c.members === 1 ? 'persoa' : 'persoas'} · ${next}`)),
    c.isAdmin ? h('span', { class: 'chip chip--plain chip--small' }, 'Admin') : null));
}

async function init(): Promise<void> {
  try {
    const [, data] = await Promise.all([loadMe(), api<CalendarListResponse>('GET', '/calendars')]);
    list.replaceChildren(...data.calendars.map(item));
    list.hidden = data.calendars.length === 0;
    $('#empty').hidden = data.calendars.length > 0;
    $('#calendars').hidden = false;
  } catch (err) {
    handleError(err);
  } finally {
    $('#loading').hidden = true;
  }
}

$('#new-calendar').addEventListener('click', async () => {
  nameInput.value = '';
  setFieldError(nameInput, null);
  if (!(await confirmDialog(dialog))) return;
  const name = nameInput.value.trim();
  if (!name) return;
  try {
    const cal = await api<CalendarDetail>('POST', '/calendars', { name });
    location.href = `/quedada?id=${cal.id}`;
  } catch (err) {
    handleError(err);
  }
});

void init();
