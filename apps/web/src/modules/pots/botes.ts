// Regla 33: botes. Lista (tarxetas + crear), saldo, pagamentos para cuadrar, gastos, tickets e débedas de subscrición.
import { parseEuros, todayOf, type UserPublic } from '@colegas/shared';
import {
  MAX_TICKET_BYTES,
  claimedShare,
  splitEqual,
  type Expense,
  type ExpenseRequest,
  type ImportableResponse,
  type PotDetail,
  type PotListResponse,
  type PotSummary,
  type Transfer,
} from '@colegas/shared/pots';
import { iconSvg } from '../../core/lib/icons.ts';
import { openInviteLink } from '../../core/lib/invite-link.ts';
import { pendingInviteItem } from '../../core/lib/invitations.ts';
import { $, api, confirmDialog, formatCents, h, handleError, hundredthsToInput, loadMe, monthLabel, setFieldError, shortDay, svg, toast, userAvatar } from '../../core/lib/ui.ts';
import { cardPeople, renderGroupCards } from '../../core/lib/group-cards.ts';
import { allowInvite, closeMembers, setMembersTitle } from '../../core/lib/members.ts';
import { flagButton, flagPerson, initReports, openReport } from '../../core/lib/moderation.ts';
import { attachUserSearch } from '../../core/lib/user-search.ts';
import { chooseItems, hasItems, itemsTotal, offerReading, paidBy, readItems, readTicket, setItems, unclaimed } from './ticket.ts';
import { tr } from './i18n.ts';

let id = 0;
let me = 0;
let pots: PotSummary[] = [];
let pot: PotDetail;

const people = (): UserPublic[] => [...pot.members.map((m) => m.user), ...pot.others];
/** O admin da app pode abrir botes alleos: aí non denuncia, xestiona. */
const isMember = () => pot.members.some((m) => m.user.id === me);
const nameOf = (userId: number) => (userId === me ? tr('ti') : people().find((u) => u.id === userId)?.username ?? tr('alguén'));
const signed = (cents: number) => h('span', { class: cents < 0 ? 'amount-owe' : cents > 0 ? 'amount-owed' : '' }, formatCents(cents));

async function load(): Promise<void> {
  const loaded = await api<PotDetail>('GET', `/pots/${id}`);
  if (loaded.id !== id) return; // Xa se escolleu outro.
  pot = loaded;
  render();
}

async function act(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    await load();
  } catch (err) {
    handleError(err);
  }
}

function ask(title: string, body: string): Promise<boolean> {
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  return confirmDialog($<HTMLDialogElement>('#confirm-dialog'));
}

function render(): void {
  const mine = pot.balances.find((b) => b.userId === me)?.netCents ?? 0;
  pots = pots.map((p) => (p.id === id
    ? { ...p, name: pot.name, visibility: pot.visibility, isAdmin: pot.isAdmin, members: pot.members.length, people: cardPeople(pot.members, me), isMember: isMember(), balanceCents: mine }
    : p));
  renderCards();
  $('#delete').hidden = !pot.isAdmin;
  allowInvite(pot.isAdmin);
  $('#report').hidden = pot.isAdmin;
  const toggle = $('#toggle-visibility');
  toggle.hidden = !pot.isAdmin;
  toggle.textContent = pot.visibility === 'private' ? tr('Facer público') : tr('Facer privado');
  $('#visibility-note').textContent = pot.visibility === 'private'
    ? tr('Privado: cada un só ve os seus gastos e o que debe ou lle deben.')
    : tr('Público: todos ven todos os gastos e saldos.');
  $('#my-balance').replaceChildren(mine === 0 ? tr('Estás ao día') : h('span', null, mine > 0 ? tr('Débenche ') : tr('Debes '), h('span', { class: mine < 0 ? 'amount-owe' : 'amount-owed' }, formatCents(Math.abs(mine)))));
  const empty = pot.expenses.length === 0;
  $('#no-expenses').hidden = !empty;
  for (const block of ['#my-balance-card', '#add-expense', '#expenses-block']) $(block).hidden = empty;
  renderTransfers();
  renderBalances(mine);
  renderExpenses();
  renderMembers();
}

// ---- Pagamentos para cuadrar ----

function transferItem(t: Transfer): HTMLLIElement {
  const text = t.from === me ? tr('Págalle a {name}', { name: nameOf(t.to) }) : t.to === me ? tr('{name} débeche', { name: nameOf(t.from) }) : `${nameOf(t.from)} → ${nameOf(t.to)}`;
  const canMark = t.from === me || t.to === me || pot.isAdmin;
  const btn = canMark ? h('button', { type: 'button', class: 'btn btn--tonal' }, tr('Marcar pagado')) : null;
  btn?.addEventListener('click', async () => {
    if (!(await ask(tr('Marcar como pagado?'), `${nameOf(t.from)} → ${nameOf(t.to)}: ${formatCents(t.amountCents)}. ${tr('Avisarase á outra persoa.')}`))) return;
    await act(() => api('POST', `/pots/${id}/settle`, t));
    toast(tr('Pagamento marcado'));
  });
  return h('li', { class: 'list-item list-item--actions' },
    h('span', { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, text),
      h('span', { class: 'list-item__supporting' }, formatCents(t.amountCents))),
    btn && h('span', { class: 'list-item__actions' }, btn));
}

function renderTransfers(): void {
  $('#transfer-list').replaceChildren(...pot.transfers.map(transferItem));
  $('#transfers-empty').hidden = pot.transfers.length > 0;
}

function renderBalances(mine: number): void {
  const visible = pot.seesAll && pot.expenses.length > 0;
  $('#balances-block').hidden = !visible;
  if (!visible) return;
  $('#balances-summary').replaceChildren(...(isMember() ? [mine === 0 ? tr('En paz') : signed(mine)] : []));
  const byId = new Map(pot.balances.map((b) => [b.userId, b]));
  $('#balance-list').replaceChildren(...people().filter((u) => byId.has(u.id)).map((u) => {
    const b = byId.get(u.id)!;
    return h('li', { class: 'list-item' },
      userAvatar(u, 'avatar--sm'),
      h('span', { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, u.username),
        h('span', { class: 'list-item__supporting' }, tr('Pagou {paid} · gastou {spent}', { paid: formatCents(b.paidCents), spent: formatCents(b.owedCents) }))),
      h('span', { class: 'list-item__trailing' }, signed(b.netCents)));
  }));
}

// ---- Gastos ----

function expenseItem(e: Expense): HTMLLIElement {
  const mine = e.items ? claimedShare(e.items, me) : e.splits.find((s) => s.userId === me)?.amountCents ?? 0;
  const settled = e.settlesId === null ? undefined : pot.expenses.find((x) => x.id === e.settlesId);
  const supporting = e.kind === 'transfer'
    ? `${shortDay(e.day)} · ${nameOf(e.paidBy)} → ${nameOf(e.splits[0]?.userId ?? 0)}${settled ? ` · ${settled.title}` : ''}`
    : `${shortDay(e.day)} · ${e.paidBy === me ? tr('pagaches ti') : tr('pagou {name}', { name: nameOf(e.paidBy) })}${mine > 0 ? ` · ${tr('a túa parte {amount}', { amount: formatCents(mine) })}` : ''}`;
  const actions: HTMLElement[] = [];
  if (e.kind === 'expense' && e.createdBy !== me && isMember()) {
    actions.push(flagButton({ type: 'expense', id: e.id, name: e.title, person: pot.members.find((m) => m.user.id === e.createdBy)?.user ?? null }));
  }
  if (e.ticket) {
    actions.push(h('a', { class: 'icon-button', href: `/api/pots/${id}/expenses/${e.id}/ticket`, target: '_blank', rel: 'noopener', 'aria-label': tr('Ver o ticket de {title}', { title: e.title }) },
      svg(iconSvg('receipt'))));
  }
  if (e.canEdit && e.kind === 'expense' && e.chargeId === null) {
    const edit = h('button', { type: 'button', class: 'icon-button', 'aria-label': tr('Editar {title}', { title: e.title }) }, svg(iconSvg('edit')));
    edit.addEventListener('click', () => void openExpense(e));
    actions.push(edit);
  }
  if (e.canEdit) {
    const del = h('button', { type: 'button', class: 'icon-button', 'aria-label': tr('Borrar {title}', { title: e.title }) }, svg(iconSvg('delete')));
    del.addEventListener('click', async () => {
      const extra = e.chargeId !== null ? ` ${tr('O cargo volve quedar pendente en Subscricións.')}` : e.kind === 'transfer' ? ` ${tr('Avisarase á outra persoa.')}`
        : e.payments.length > 0 ? ` ${tr('O que xa se marcou como pagado segue contando no saldo.')}` : '';
      if (await ask(tr('Borrar «{title}»?', { title: e.title }), `${formatCents(e.amountCents)}.${extra}`)) await act(() => api('DELETE', `/pots/${id}/expenses/${e.id}`));
    });
    actions.push(del);
  }
  return h('li', { class: 'list-item entry' },
    h('span', { class: 'entry__head' },
      h('span', { class: 'list-item__headline' }, e.kind === 'transfer' ? tr('Pagamento') : e.title),
      h('span', { class: 'list-item__trailing' }, formatCents(e.amountCents))),
    h('span', { class: 'entry__foot' },
      h('span', { class: 'list-item__supporting' }, supporting),
      h('span', { class: 'list-item__actions' }, ...actions)),
    e.items && claimsRow(e));
}

/** Gasto por produtos: escoller o meu e o que queda sen dono. */
function claimsRow(e: Expense): HTMLElement {
  const left = unclaimed(e);
  const mine = claimedShare(e.items!, me);
  const due = mine - paidBy(e, me);
  const state = mine === 0 || e.paidBy === me ? '' : due <= 0 ? tr('A túa parte está pagada') : tr('Debes {amount}', { amount: formatCents(due) });
  const button = h('button', { type: 'button', class: `btn ${mine === 0 && left > 0 ? 'btn--tonal' : 'btn--outlined'}` }, mine === 0 ? tr('Escoller o meu') : tr('Cambiar o meu'));
  button.addEventListener('click', async () => {
    const body = await chooseItems(e, me, people());
    if (!body) return;
    await act(async () => {
      await api('PUT', `/pots/${id}/expenses/${e.id}/claims`, body);
      toast(body.payCents ? tr('Pagamento marcado') : tr('Gardado'));
    });
  });
  return h('div', { class: 'claims-row' }, isMember() ? button : null,
    h('span', { class: 'list-item__supporting' }, [state, left > 0 ? tr('Quedan {amount} sen escoller', { amount: formatCents(left) }) : tr('Todo escollido')].filter(Boolean).join(' · ')));
}

function renderExpenses(): void {
  $('#expense-list').replaceChildren(...pot.expenses.map(expenseItem));
  $('#expenses-summary').textContent = formatCents(pot.expenses.reduce((total, e) => total + (e.kind === 'expense' ? e.amountCents : 0), 0));
}

// ---- Diálogo de gasto ----

const dialog = $<HTMLDialogElement>('#expense-dialog');
const f = {
  title: $<HTMLInputElement>('#e-title'),
  amount: $<HTMLInputElement>('#e-amount'),
  day: $<HTMLInputElement>('#e-day'),
  payer: $<HTMLSelectElement>('#e-payer'),
  ticket: $<HTMLInputElement>('#e-ticket'),
  removeTicket: $<HTMLInputElement>('#e-ticket-remove'),
  all: $<HTMLInputElement>('#e-all'),
};
const splitMode = () => ($<HTMLInputElement>('input[name=split]:checked').value as 'equal' | 'amounts' | 'items');

function showSplitMode(): void {
  const mode = splitMode();
  $('#equal-block').hidden = mode !== 'equal';
  $('#amounts-block').hidden = mode !== 'amounts';
  $('#items-block').hidden = mode !== 'items' && !hasItems();
  $('#split-hint').textContent = mode === 'items' ? tr('Cadaquén escolle o seu despois de gardar. Os do bote verán quen escolleu cada cousa.')
    : hasItems() ? tr('Con este reparto os produtos só serven para comprobar o total.') : '';
}

function renderSplitBlocks(selected: Set<number>, amounts: Map<number, number>): void {
  const members = pot.members.map((m) => m.user);
  $('#e-people').hidden = f.all.checked;
  $('#e-people').replaceChildren(...members.map((u) => h('label', { class: 'checkbox-row' },
    h('input', { class: 'checkbox', type: 'checkbox', value: String(u.id), checked: selected.has(u.id) }),
    h('span', null, u.username))));
  $('#amounts-block').replaceChildren(...members.map((u) => {
    const input = h('input', {
      class: 'text-field__input', placeholder: ' ', inputmode: 'decimal', autocomplete: 'off', id: `e-amount-${u.id}`, 'data-user': String(u.id),
      value: amounts.has(u.id) ? hundredthsToInput(amounts.get(u.id)!) : '',
    });
    return h('div', { class: 'text-field text-field--dense' }, input,
      h('label', { class: 'text-field__label', for: `e-amount-${u.id}` }, u.username),
      h('span', { class: 'text-field__suffix', 'aria-hidden': 'true' }, '€'));
  }));
}

/** Corpo do gasto ou unha mensaxe de erro. */
function readForm(): ExpenseRequest | string {
  const mode = splitMode();
  const amountCents = mode === 'items' && !f.amount.value.trim() ? itemsTotal() : parseEuros(f.amount.value);
  if (!f.title.value.trim()) return tr('Pon un concepto.');
  if (amountCents === null || amountCents <= 0) return tr('Importe total non válido.');
  if (!f.day.value) return tr('Pon a data.');
  const base = { title: f.title.value.trim(), day: f.day.value, amountCents, paidBy: Number(f.payer.value) };
  if (mode === 'items') {
    const items = readItems();
    if (typeof items === 'string') return items;
    const sum = items.reduce((t, i) => t + i.amountCents, 0);
    if (sum !== amountCents) return tr('Os produtos suman {sum} e o total é {total}.', { sum: formatCents(sum), total: formatCents(amountCents) });
    return { ...base, split: { mode: 'items', items } };
  }
  if (mode === 'equal') {
    const userIds = f.all.checked
      ? pot.members.map((m) => m.user.id)
      : [...document.querySelectorAll<HTMLInputElement>('#e-people input:checked')].map((i) => Number(i.value));
    if (userIds.length === 0) return tr('Escolle quen participa.');
    return { ...base, split: { mode: 'equal', userIds } };
  }
  const splits = [];
  for (const input of document.querySelectorAll<HTMLInputElement>('#amounts-block input')) {
    if (!input.value.trim()) continue;
    const cents = parseEuros(input.value);
    if (cents === null) return tr('Algún importe non é válido.');
    if (cents > 0) splits.push({ userId: Number(input.dataset['user']), amountCents: cents });
  }
  const sum = splits.reduce((t, s) => t + s.amountCents, 0);
  if (sum !== amountCents) return tr('As partes suman {sum} e o total é {total}.', { sum: formatCents(sum), total: formatCents(amountCents) });
  return { ...base, split: { mode: 'amounts', splits } };
}

/** As imaxes grandes redúcense a JPEG (lado máx. 2400 px) antes de subilas; os PDF van tal cal. */
async function prepareTicket(file: File): Promise<Blob> {
  if (file.type === 'application/pdf' || file.size <= 1_500_000) {
    if (file.size > MAX_TICKET_BYTES) throw new Error(tr('O ticket supera os 10 MB.'));
    return file;
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(tr('Non se puido ler a imaxe.'));
  });
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
  const canvas = h('canvas', { width: String(Math.round(bitmap.width * scale)), height: String(Math.round(bitmap.height * scale)) });
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  if (!blob || blob.size > MAX_TICKET_BYTES) throw new Error(tr('O ticket é demasiado pesado.'));
  return blob;
}

async function openExpense(existing?: Expense): Promise<void> {
  $('#expense-title').textContent = existing ? tr('Editar gasto') : tr('Engadir gasto');
  f.title.value = existing?.title ?? '';
  f.amount.value = existing ? hundredthsToInput(existing.amountCents) : '';
  f.day.value = existing?.day ?? todayOf(new Date());
  f.payer.replaceChildren(...pot.members.map((m) => h('option', { value: String(m.user.id) }, m.user.username)));
  f.payer.value = String(existing?.paidBy ?? me);
  f.ticket.value = '';
  f.removeTicket.checked = false;
  $('#e-ticket-remove-row').hidden = !existing?.ticket;
  $('#e-ticket-label').textContent = existing?.ticket ? tr('Cambiar o ticket') : tr('Subir ticket (opcional)');
  void offerReading(undefined);
  $('#e-error').textContent = '';
  const memberIds = pot.members.map((m) => m.user.id);
  const splitIds = new Set(existing?.splits.map((s) => s.userId) ?? memberIds);
  const amounts = new Map(existing?.splits.map((s) => [s.userId, s.amountCents]) ?? []);
  // Iguais se o reparto coincide co de partes iguais entre eses.
  const equal = !existing?.items && (!existing || JSON.stringify(splitEqual(existing.amountCents, [...splitIds])) === JSON.stringify([...existing.splits].sort((a, b) => a.userId - b.userId)));
  $<HTMLInputElement>(`input[name=split][value=${existing?.items ? 'items' : equal ? 'equal' : 'amounts'}]`).checked = true;
  f.all.checked = Boolean(existing?.items) || memberIds.every((u) => splitIds.has(u));
  setItems(existing?.items ?? []);
  renderSplitBlocks(splitIds, amounts);
  showSplitMode();
  for (const input of [f.title, f.amount]) setFieldError(input, null);

  for (;;) {
    if (!(await confirmDialog(dialog))) return;
    const body = readForm();
    if (typeof body === 'string') {
      $('#e-error').textContent = body;
      // O diálogo volve abrirse desde arriba e o erro queda ao final.
      requestAnimationFrame(() => $('#e-error').scrollIntoView({ block: 'center' }));
      continue;
    }
    try {
      const file = f.ticket.files?.[0];
      const ticket = file ? await prepareTicket(file) : null;
      const saved = existing
        ? await api<Expense>('PATCH', `/pots/${id}/expenses/${existing.id}`, body)
        : await api<Expense>('POST', `/pots/${id}/expenses`, body);
      if (ticket) await api('PUT', `/pots/${id}/expenses/${saved.id}/ticket`, ticket);
      else if (f.removeTicket.checked) await api('DELETE', `/pots/${id}/expenses/${saved.id}/ticket`);
      toast(existing ? tr('Gasto gardado') : tr('Gasto engadido'));
      await act(async () => {});
      return;
    } catch (err) {
      handleError(err);
      await act(async () => {});
      return;
    }
  }
}

for (const input of document.querySelectorAll<HTMLInputElement>('input[name=split]')) {
  input.addEventListener('change', showSplitMode);
}
f.all.addEventListener('change', () => ($('#e-people').hidden = f.all.checked));
f.ticket.addEventListener('change', () => {
  const file = f.ticket.files?.[0];
  $('#e-ticket-label').textContent = file ? file.name : tr('Subir ticket (opcional)');
  void offerReading(file);
});
$('#e-read').addEventListener('click', async () => {
  const file = f.ticket.files?.[0];
  const reading = file && await readTicket(id, file);
  // Mentres lía puido pechar o diálogo ou cambiar de foto.
  if (!reading || !dialog.open || f.ticket.files?.[0] !== file) return;
  if (!f.title.value.trim()) f.title.value = reading.title;
  if (reading.day) f.day.value = reading.day;
  f.amount.value = hundredthsToInput(reading.totalCents);
  setItems(reading.items);
  if (reading.items.length > 0) $<HTMLInputElement>('input[name=split][value=items]').checked = true;
  showSplitMode();
});
for (const button of ['#add-expense', '#add-first-expense']) $(button).addEventListener('click', () => void openExpense());

// ---- Débedas de subscrición ----

$('#import').addEventListener('click', async () => {
  try {
    const { charges } = await api<ImportableResponse>('GET', `/pots/${id}/importable`);
    if (charges.length === 0) return toast(tr('Non tes cargos pendentes de xente deste bote.'));
    $('#import-list').replaceChildren(...charges.map((c) => h('label', { class: 'checkbox-row' },
      h('input', { class: 'checkbox', type: 'checkbox', value: String(c.chargeId), checked: true }),
      h('span', null, `${c.product} · ${monthLabel(c.period)} · ${nameOf(c.debtor)} · ${formatCents(c.amountCents)}`))));
    if (!(await confirmDialog($<HTMLDialogElement>('#import-dialog')))) return;
    const chargeIds = [...document.querySelectorAll<HTMLInputElement>('#import-list input:checked')].map((i) => Number(i.value));
    if (chargeIds.length === 0) return;
    await act(() => api('POST', `/pots/${id}/import`, { chargeIds }));
    toast(tr('Débedas traídas ao bote'));
  } catch (err) {
    handleError(err);
  }
});

// ---- Persoas ----

function renderMembers(): void {
  setMembersTitle(pot.members.length, pot.invited.length);
  $('#member-list').replaceChildren(...[...pot.members.map((m) => {
    const actions: HTMLElement[] = m.user.id === me || !isMember() ? [] : [flagPerson(m.user)];
    if (pot.isAdmin) {
      const toggle = h('button', { type: 'button', class: 'btn btn--text' }, m.isAdmin ? tr('Quitar admin') : tr('Facer admin'));
      toggle.addEventListener('click', () => void act(() => api('PATCH', `/pots/${id}/members/${m.user.id}`, { isAdmin: !m.isAdmin })));
      actions.push(toggle);
      if (m.user.id !== me) {
        const remove = h('button', { type: 'button', class: 'icon-button', 'aria-label': tr('Quitar a {user}', { user: m.user.username }) }, svg(iconSvg('personRemove')));
        remove.addEventListener('click', async () => {
          if (await ask(tr('Quitar a {user}?', { user: m.user.username }), tr('Só se pode se o seu saldo está a cero.'))) await act(() => api('DELETE', `/pots/${id}/members/${m.user.id}`));
        });
        actions.push(remove);
      }
    }
    return h('li', { class: 'list-item list-item--actions' },
      userAvatar(m.user, 'avatar--sm'),
      h('span', { class: 'list-item__content' },
        h('span', { class: 'list-item__headline' }, m.user.username),
        m.isAdmin ? h('span', { class: 'list-item__supporting' }, tr('Administrador')) : null),
      h('span', { class: 'list-item__actions' }, ...actions));
  }), ...pot.invited.map((i) => pendingInviteItem(i, load))]);
}

attachUserSearch({
  input: $<HTMLInputElement>('#search'),
  results: $('#search-results'),
  action: tr('Enviar invitación'),
  exclude: () => new Set([...pot.members, ...pot.invited].map((m) => m.user.id)),
  onPick: (u) => void act(async () => {
    await api('POST', `/pots/${id}/members`, { username: u.username });
    toast(tr('Invitación enviada a {user}', { user: u.username }));
  }),
});

$('#invite-link').addEventListener('click', () => openInviteLink({ type: 'pot', id, name: pot.name }));

async function rename(): Promise<void> {
  const input = $<HTMLInputElement>('#rename-input');
  input.value = pot.name;
  if (await confirmDialog($<HTMLDialogElement>('#rename-dialog'))) await act(() => api('PATCH', `/pots/${id}`, { name: input.value.trim() }));
}

$('#toggle-visibility').addEventListener('click', async () => {
  const next = pot.visibility === 'private' ? 'public' : 'private';
  const body = next === 'public' ? tr('Todos os do bote verán todos os gastos e saldos.') : tr('Cada un só verá os seus gastos e saldos.');
  if (await ask(next === 'public' ? tr('Facer público?') : tr('Facer privado?'), `${body} ${tr('Avisarase a todos.')}`)) await act(() => api('PATCH', `/pots/${id}`, { visibility: next }));
});

$('#leave').addEventListener('click', async () => {
  if (!(await ask(tr('Saír do bote?'), tr('Só se pode co saldo a cero. Se es a última persoa, bórrase o bote.')))) return;
  try {
    await api('DELETE', `/pots/${id}/members/${me}`);
    location.href = '/botes';
  } catch (err) {
    handleError(err);
  }
});

$('#report').addEventListener('click', () => openReport({ type: 'pot', id, name: pot.name, person: null }));
initReports();

$('#delete').addEventListener('click', async () => {
  if (!(await ask(tr('Borrar o bote?'), tr('Bórranse para todos os gastos e tickets; as débedas de subscrición traídas volven quedar pendentes. Non se pode desfacer.')))) return;
  try {
    await api('DELETE', `/pots/${id}`);
    location.href = '/botes';
  } catch (err) {
    handleError(err);
  }
});

// ---- Varios botes ----

async function loadList(): Promise<void> {
  pots = (await api<PotListResponse>('GET', '/pots')).pots;
}

function renderCards(): void {
  renderGroupCards(pots.map((p) => ({
    id: p.id, name: p.name, people: p.people, members: p.members, canRename: p.isAdmin,
    ...(!p.isMember ? { line: p.visibility === 'private' ? tr('Privado') : tr('Público') }
      : p.balanceCents === 0 ? { line: tr('Estás ao día') }
        : p.balanceCents > 0 ? { line: tr('Débenche ') + formatCents(p.balanceCents), tone: 'owed' }
          : { line: tr('Debes ') + formatCents(-p.balanceCents), tone: 'owe' }),
  })), id, (potId) => void show(potId).catch(handleError), () => void rename());
}

async function show(potId: number): Promise<void> {
  id = potId;
  closeMembers();
  renderCards();
  history.replaceState(null, '', `/botes?id=${id}`);
  await load();
}

for (const btn of document.querySelectorAll('.new-pot')) {
  btn.addEventListener('click', async () => {
    const input = $<HTMLInputElement>('#create-name');
    input.value = '';
    if (!(await confirmDialog($<HTMLDialogElement>('#create-dialog'))) || !input.value.trim()) return;
    const visibility = $<HTMLInputElement>('input[name=visibility]:checked').value;
    try {
      const created = await api<PotDetail>('POST', '/pots', { name: input.value.trim(), visibility });
      await loadList();
      $('#empty').hidden = true;
      await show(created.id);
      $('#pot').hidden = false;
    } catch (err) {
      handleError(err);
    }
  });
}

async function init(): Promise<void> {
  try {
    const [m] = await Promise.all([loadMe(), loadList()]);
    me = m.user.id;
    if (pots.length === 0) {
      $('#empty').hidden = false;
      return;
    }
    const wanted = Number(new URLSearchParams(location.search).get('id'));
    await show(pots.some((p) => p.id === wanted) ? wanted : pots[0]!.id);
    $('#pot').hidden = false;
  } catch (err) {
    handleError(err);
  } finally {
    $('#loading').hidden = true;
  }
}

void init();

for (const [dialogId, value] of [['create-dialog', 'confirm'], ['rename-dialog', 'confirm']] as const) {
  const d = $<HTMLDialogElement>(`#${dialogId}`);
  d.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    d.close(value);
  });
}
