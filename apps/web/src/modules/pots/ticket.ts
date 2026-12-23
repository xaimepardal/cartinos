// Regla 43: leer un ticket con IA, revisar sus productos y elegir cada uno lo suyo.
import { parseEuros, type AiQuota, type UserPublic } from '@colegas/shared';
import { claimedShare, MAX_ITEMS, MAX_READ_CHARS, scaleItems, splitEqual, type ClaimsRequest, type Expense, type TicketReading } from '@colegas/shared/pots';
import { iconSvg } from '../../core/lib/icons.ts';
import { $, api, confirmDialog, formatCents, h, handleError, hundredthsToInput, svg, toast, userAvatar } from '../../core/lib/ui.ts';
import { tr } from './i18n.ts';

// ---- Editor de productos ----

const list = $('#e-items');
const amount = $<HTMLInputElement>('#e-amount');
type Row = { id?: number; name: string; amountCents: number; quantity?: number };
const field = (row: Element, name: 'name' | 'cents') => $<HTMLInputElement>(`[data-item=${name}]`, row);
const rowsOf = () => [...list.children];

let uid = 0;
function textField(kind: 'name' | 'cents', label: string, value: string, attrs: Record<string, string>): HTMLElement {
  const id = `e-item-${uid++}`;
  return h('div', { class: `text-field text-field--dense item-row__${kind}` },
    h('input', { class: 'text-field__input', placeholder: ' ', autocomplete: 'off', id, 'data-item': kind, value, ...attrs }),
    h('label', { class: 'text-field__label', for: id }, label),
    kind === 'cents' && h('span', { class: 'text-field__suffix', 'aria-hidden': 'true' }, '€'));
}

function itemRow({ id, name, amountCents, quantity = 1 }: Row): HTMLLIElement {
  const remove = h('button', { type: 'button', class: 'icon-button', 'aria-label': tr('Quitar {title}', { title: name || tr('produto') }) }, svg(iconSvg('close')));
  const row = h('li', { class: 'item-row', 'data-id': id === undefined ? undefined : String(id) },
    textField('name', tr('Nome'), quantity > 1 ? `${quantity} × ${name}` : name, { maxlength: '80' }),
    textField('cents', tr('Prezo'), amountCents > 0 ? hundredthsToInput(amountCents) : '', { inputmode: 'decimal' }),
    remove);
  remove.addEventListener('click', () => {
    row.remove();
    renderSum();
  });
  if (quantity > 1) {
    const split = h('button', { type: 'button', class: 'btn btn--text item-row__split' }, tr('Separar en {n}', { n: quantity }));
    split.addEventListener('click', () => {
      if (list.childElementCount + quantity - 1 > MAX_ITEMS) return toast(tr('Como moito {n} produtos.', { n: MAX_ITEMS }));
      const total = parseEuros(field(row, 'cents').value) ?? amountCents;
      const units = splitEqual(total, Array.from({ length: quantity }, (_, i) => i));
      row.replaceWith(...units.map((u) => itemRow({ name, amountCents: u.amountCents })));
      renderSum();
    });
    row.append(split);
  }
  return row;
}

export function setItems(items: Row[]): void {
  list.replaceChildren(...items.map(itemRow));
  renderSum();
}
export const hasItems = () => list.childElementCount > 0;
const sum = () => rowsOf().reduce((n, r) => n + (parseEuros(field(r, 'cents').value) ?? 0), 0);

/** Los productos o un mensaje de error. */
export function readItems(): { id?: number; name: string; amountCents: number }[] | string {
  const out = [];
  for (const row of rowsOf()) {
    const name = field(row, 'name').value.trim();
    const amountCents = parseEuros(field(row, 'cents').value);
    if (!name && !field(row, 'cents').value.trim()) continue;
    if (!name) return tr('Pon nome a cada produto.');
    if (!amountCents) return tr('Revisa o prezo de «{title}».', { title: name });
    const id = (row as HTMLElement).dataset['id'];
    out.push({ ...(id ? { id: Number(id) } : {}), name, amountCents });
  }
  return out.length > 0 ? out : tr('Engade polo menos un produto.');
}

/** Con el importe vacío, el total es lo que suman. */
export const itemsTotal = sum;

function renderSum(): void {
  const total = parseEuros(amount.value);
  const now = sum();
  const diff = total === null ? 0 : total - now;
  $('#e-items-sum').textContent = diff === 0 ? tr('Suman {sum}', { sum: formatCents(now) })
    : diff > 0 ? tr('Suman {sum}: faltan {diff}', { sum: formatCents(now), diff: formatCents(diff) })
      : tr('Suman {sum}: sobran {diff}', { sum: formatCents(now), diff: formatCents(-diff) });
  $('#e-items-sum').classList.toggle('amount-owe', diff !== 0);
  $('#e-items-fix').hidden = diff === 0 || now === 0;
}
list.addEventListener('input', renderSum);
amount.addEventListener('input', renderSum);
$('#e-items-add').addEventListener('click', () => {
  if (list.childElementCount >= MAX_ITEMS) return toast(tr('Como moito {n} produtos.', { n: MAX_ITEMS }));
  const row = itemRow({ name: '', amountCents: 0 });
  list.append(row);
  field(row, 'name').focus();
});
$('#e-items-scale').addEventListener('click', () => {
  const total = parseEuros(amount.value);
  const rows = rowsOf().filter((r) => (parseEuros(field(r, 'cents').value) ?? 0) > 0);
  if (!total || total < rows.length) return;
  scaleItems(rows.map((r) => parseEuros(field(r, 'cents').value)!), total).forEach((c, i) => (field(rows[i]!, 'cents').value = hundredthsToInput(c)));
  renderSum();
});
$('#e-items-total').addEventListener('click', () => {
  amount.value = hundredthsToInput(sum());
  renderSum();
});

// ---- Lectura con IA ----

const readButton = $<HTMLButtonElement>('#e-read');
const readNote = $('#e-read-note');
const OFF = () => tr('A lectura de tickets está desactivada temporalmente polos límites de uso da app. Podes escribir o gasto á man.');

/** Muestra el botón si `file` es una foto y queda cuota. */
export async function offerReading(file: File | undefined): Promise<void> {
  const photo = file !== undefined && file.type.startsWith('image/');
  $('#e-read-block').hidden = !photo;
  if (!photo) return;
  readButton.disabled = true;
  readNote.textContent = '';
  try {
    const { state, left, perUser } = await api<AiQuota>('GET', '/pots/read-ticket');
    readButton.disabled = state !== 'ok';
    readNote.textContent = state === 'off' ? OFF()
      : state === 'user_limit' ? tr('Xa liches {n} tickets hoxe, o máximo por persoa. Podes escribir o gasto á man.', { n: perUser })
        : `${tr('A foto procésaa unha IA de Cloudflare: tapa antes os datos persoais.')} ${left === 1 ? tr('Hoxe quédache 1 lectura.') : tr('Hoxe quédanche {n} lecturas.', { n: left })}`;
  } catch (err) {
    handleError(err);
  }
}

/** JPEG en base64 con el lado mayor a 2000 px: lo que necesita el modelo y poco que procesar en el Worker. */
async function toDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(tr('Non se puido ler a imaxe.'));
  });
  let scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  for (;;) {
    const canvas = h('canvas', { width: String(Math.round(bitmap.width * scale)), height: String(Math.round(bitmap.height * scale)) });
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.85);
    if (url.length <= MAX_READ_CHARS) return url;
    scale *= 0.7;
  }
}

export async function readTicket(potId: number, file: File): Promise<TicketReading | null> {
  readButton.disabled = true;
  readButton.setAttribute('aria-busy', 'true');
  readNote.textContent = tr('Lendo o ticket… Pode tardar uns segundos.');
  try {
    const reading = await api<TicketReading>('POST', `/pots/${potId}/read-ticket`, { image: await toDataUrl(file) });
    readNote.textContent = reading.items.length > 0 ? tr('Revisa os produtos e os prezos: a IA pode equivocarse.') : tr('Só se puido ler o total. Revísao.');
    readButton.disabled = false;
    return reading;
  } catch (err) {
    // El mensaje queda a la vista, en el sitio, para poder seguir a mano.
    await offerReading(file);
    readNote.textContent = err instanceof Error ? err.message : '';
    return null;
  } finally {
    readButton.removeAttribute('aria-busy');
  }
}

// ---- Elegir lo mío ----

/** Cuánto queda sin que nadie lo elija. */
export const unclaimed = (e: Expense): number => (e.items ?? []).reduce((n, i) => n + (i.claimedBy.length === 0 ? i.amountCents : 0), 0);
export const paidBy = (e: Expense, userId: number): number => e.payments.reduce((n, p) => n + (p.userId === userId ? p.amountCents : 0), 0);

const claimsDialog = $<HTMLDialogElement>('#claims-dialog');

/** Diálogo para elegir los productos de `me`. null si se cancela. */
export async function chooseItems(e: Expense, me: number, people: UserPublic[]): Promise<ClaimsRequest | null> {
  const items = e.items!;
  const byId = new Map(people.map((u) => [u.id, u]));
  const name = (id: number) => byId.get(id)?.username ?? tr('alguén');
  const picked = new Set(items.filter((i) => i.claimedBy.includes(me)).map((i) => i.id));
  const paid = paidBy(e, me);
  const now = () => items.map((i) => ({ ...i, claimedBy: [...i.claimedBy.filter((u) => u !== me), ...(picked.has(i.id) ? [me] : [])] }));
  const pay = $<HTMLButtonElement>('#claims-pay');
  const save = $('#claims-save');
  let due = 0;

  const render = () => {
    const after = now();
    const mine = claimedShare(after, me);
    due = e.paidBy === me ? 0 : mine - paid;
    $('#claims-share').textContent = formatCents(mine);
    $('#claims-paid').textContent = paid > 0 ? tr('Xa marcaches {amount} como pagado.', { amount: formatCents(paid) }) : '';
    pay.hidden = due <= 0;
    pay.textContent = tr('Xa llo paguei a {name}: {amount}', { name: name(e.paidBy), amount: formatCents(Math.max(0, due)) });
    save.textContent = due > 0 ? tr('É meu, vai ao bote') : tr('Gardar');
    save.className = `btn btn--block ${due > 0 ? 'btn--tonal' : 'btn--filled'}`;
    for (const i of after) {
      const others = i.claimedBy.length;
      $(`#claims-list [data-people="${i.id}"]`).replaceChildren(...i.claimedBy.map((u) => (byId.has(u) ? userAvatar(byId.get(u)!, 'avatar--xs') : '')),
        others === 0 ? tr('Sen escoller') : others === 1 ? name(i.claimedBy[0]!) : tr('Entre {n}: {amount} cada un', { n: others, amount: formatCents(Math.floor(i.amountCents / others)) }));
    }
    const left = after.reduce((n, i) => n + (i.claimedBy.length === 0 ? i.amountCents : 0), 0);
    $('#claims-left').textContent = left > 0 ? tr('Quedan {amount} sen escoller.', { amount: formatCents(left) }) : tr('Está todo escollido.');
  };

  $('#claims-title').textContent = e.title;
  $('#claims-payer').textContent = e.paidBy === me ? tr('Pagáchelo ti. Marca o que é teu; o que ninguén escolla segue ao teu nome.')
    : tr('Pagouno {name}. Marca o que é teu; se algo é de varios, que o marque cada un.', { name: name(e.paidBy) });
  $('#claims-list').replaceChildren(...items.map((i) => {
    const box = h('input', { class: 'checkbox', type: 'checkbox', checked: picked.has(i.id) });
    box.addEventListener('change', () => {
      if (box.checked) picked.add(i.id);
      else picked.delete(i.id);
      render();
    });
    return h('li', null, h('label', { class: 'checkbox-row claim-row' }, box,
      h('span', { class: 'claim-row__text' }, h('span', null, i.name), h('span', { class: 'claim-row__people', 'data-people': String(i.id) })),
      h('span', { class: 'claim-row__amount' }, formatCents(i.amountCents))));
  }));
  render();
  await confirmDialog(claimsDialog);
  const how = claimsDialog.returnValue;
  if (how !== 'save' && how !== 'pay') return null;
  return { itemIds: [...picked], ...(how === 'pay' ? { payCents: due } : {}) };
}
