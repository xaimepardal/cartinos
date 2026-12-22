import { addMonths, comparePeriods, parseEuros, parsePercent, type Period, type UserPublic } from '@colegas/shared';
import {
  firstPeriod,
  PERCENT_SCALE,
  shareAmountCents,
  type ProductDetail,
  type ProductInput,
  type PricePoint,
  type ShareKind,
} from '@colegas/shared/subs';
import { iconSvg } from '../../core/lib/icons.ts';
import { attachUserSearch } from '../../core/lib/user-search.ts';
import {
  $,
  api,
  currentPeriod,
  formatCents,
  h,
  handleError,
  HttpError,
  hundredthsToInput,
  loadMe,
  monthLabel,
  processImage,
  setFieldError,
  svg,
  toast,
  userAvatar,
} from '../../core/lib/ui.ts';
import { productThumb } from './products.ts';
import { tr } from './i18n.ts';

/** `auto`: la parte se recalcula a partes iguales hasta que se escribe a mano. */
type Row = { user: UserPublic; kind: ShareKind; el: HTMLLIElement; input: HTMLInputElement; auto: boolean };

const form = $<HTMLFormElement>('#product-form');
const nameInput = $<HTMLInputElement>('#name');
const priceInput = $<HTMLInputElement>('#price');
const dayInput = $<HTMLInputElement>('#billing-day');
const searchInput = $<HTMLInputElement>('#search');
const results = $('#search-results');
const participants = $('#participants');
const summary = $('#summary');
const sharesError = $('#shares-error');
const saveBtn = $<HTMLButtonElement>('#save');
const equalBtn = $<HTMLButtonElement>('#equal-split');
const fileInput = $<HTMLInputElement>('#image-input');
const removeBtn = $('#image-remove');
const priceFromField = $('#price-from-field');
const priceFromSelect = $<HTMLSelectElement>('#price-from');
/** Meses que se ofrecen para un cambio de precio: el en curso y los 12 siguientes. */
const PRICE_FROM_MONTHS = 13;

let productId: number | null = location.pathname.includes('/edit') ? Number(new URLSearchParams(location.search).get('id')) : null;
let existing: ProductDetail | null = null;
/** Alta (no edición) al cargar la página; se mantiene aunque un fallo de imagen pase el formulario a modo edición. */
const creating = productId === null;
let myId = 0;
/** Propietario del producto (yo al crear). Nunca puede ser participante (regla 2). */
let ownerId = 0;
let rows: Row[] = [];
let newImage: { blob: Blob; url: string } | null = null;
let imageRemoved = false;

async function init(): Promise<void> {
  try {
    if (productId !== null && (!Number.isSafeInteger(productId) || productId <= 0)) return location.replace('/');
    const [me, detail] = await Promise.all([
      loadMe(),
      productId === null ? null : api<ProductDetail>('GET', `/products/${productId}`),
    ]);
    myId = me.user.id;
    ownerId = detail?.owner.id ?? myId;
    if (detail) {
      existing = detail;
      // Un admin edita como si fuera el propietario (regla 19).
      if (!(existing.isOwner || me.isAdmin) || existing.archived) return location.replace(`/product?id=${detail.id}`);
      fill(existing);
    }
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return location.replace('/');
    return handleError(err);
  }
  $('#loading').hidden = true;
  form.hidden = false;
  renderPreview();
  update();
  if (!existing) nameInput.focus();
}

function setEditMode(id: number): void {
  productId = id;
  $('#form-title').textContent = tr('Editar produto');
  document.title = `${tr('Editar produto')} · Colegas`;
  const back = `/product?id=${id}`;
  $<HTMLAnchorElement>('#cancel').href = back;
  document.querySelector<HTMLAnchorElement>('.top-app-bar a.icon-button')?.setAttribute('href', back);
}

function fill(p: ProductDetail): void {
  setEditMode(p.id);
  nameInput.value = p.name;
  priceInput.value = hundredthsToInput(p.monthlyCostCents);
  dayInput.value = String(p.billingDay);
  const future = scheduledPrice(p);
  if (future) {
    // Se edita sobre el último precio (el programado): dejarlo igual conserva la programación.
    priceInput.value = hundredthsToInput(future.monthlyCostCents);
    const note = $('#price-scheduled');
    note.textContent =
      tr('Hai un cambio programado: {price} dende {month} (agora {now}). Para cancelalo, garda {now} dende {month}.', {
        price: formatCents(future.monthlyCostCents), month: monthLabel(future.from), now: formatCents(p.monthlyCostCents),
      });
    note.hidden = false;
  }
  // Quien ya no participa (sale en shares si debe algo) no se vuelve a invitar al guardar.
  for (const s of p.shares) if (s.active) addRow(s.user, s.kind, hundredthsToInput(s.value), false);
  for (const s of p.invited) addRow(s.user, s.kind, hundredthsToInput(s.value), false, true);
}

// ---- Precio por tramos (regla 25) ----

/** Tramo futuro ya programado, si lo hay. */
function scheduledPrice(p: ProductDetail): PricePoint | null {
  const now = currentPeriod();
  return (p.prices ?? []).filter((x) => comparePeriods(x.from, now) > 0).at(-1) ?? null;
}

/** Precio con el que se compara el formulario: el programado si lo hay; si no, el vigente. */
const referencePrice = (p: ProductDetail): number => scheduledPrice(p)?.monthlyCostCents ?? p.monthlyCostCents;

let priceFromTouched = false;
priceFromSelect.addEventListener('change', () => (priceFromTouched = true));

/** Rellena el selector: mes en curso y siguientes; por defecto, el próximo mes con día de pago pendiente. */
function renderPriceFromOptions(): void {
  const now = currentPeriod();
  const keep = priceFromTouched ? priceFromSelect.value : null;
  const future = existing ? scheduledPrice(existing) : null;
  const periods: Period[] = Array.from({ length: PRICE_FROM_MONTHS }, (_, i) => addMonths(now, i));
  if (future && !periods.includes(future.from)) periods.push(future.from);
  const def = future?.from ?? firstPeriod(new Date(), billingDay() ?? existing?.billingDay ?? 1);
  priceFromSelect.replaceChildren(
    ...periods.map((p) => {
      const label = monthLabel(p);
      const extra = p === now ? ` (${tr('mes en curso')})` : p === def && !future ? ` (${tr('próximo pagamento')})` : '';
      return h('option', { value: p }, `${label.charAt(0).toUpperCase()}${label.slice(1)}${extra}`);
    }),
  );
  priceFromSelect.value = keep && periods.includes(keep) ? keep : def;
}

/** Al editar: ¿hay que enviar priceFrom y mostrar el selector? */
function priceChange(cost: number | null): { show: boolean; send: Period | undefined } {
  if (!existing || cost === null || cost === 0) return { show: false, send: undefined };
  const future = scheduledPrice(existing);
  const changed = cost !== referencePrice(existing);
  if (changed) return { show: true, send: priceFromSelect.value };
  // Sin cambios pero con tramo programado: se reenvía su mes para no moverlo (idempotente).
  return { show: false, send: future?.from };
}

// ---- Imagen ----

function renderPreview(): void {
  let el: HTMLElement;
  if (newImage) {
    el = h('span', { class: 'avatar avatar--lg avatar--square' }, h('img', { src: newImage.url, alt: '' }));
  } else if (existing?.imageVersion && !imageRemoved) {
    el = productThumb(existing, 'avatar--lg');
  } else {
    el = productThumb({ id: existing?.id ?? 0, name: nameInput.value || '?', imageVersion: null }, 'avatar--lg');
  }
  $('#image-preview').replaceChildren(el);
  removeBtn.hidden = !newImage && !(existing?.imageVersion && !imageRemoved);
}

function clearNewImage(): void {
  if (newImage) URL.revokeObjectURL(newImage.url);
  newImage = null;
}

$('#image-pick').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (!file) return;
  try {
    const blob = await processImage(file);
    clearNewImage();
    newImage = { blob, url: URL.createObjectURL(blob) };
    renderPreview();
  } catch (err) {
    handleError(err);
  }
});
removeBtn.addEventListener('click', () => {
  clearNewImage();
  imageRemoved = true;
  renderPreview();
});

// ---- Participantes ----

function rowValue(r: Row): number | null {
  if (r.kind === 'fixed') {
    const v = parseEuros(r.input.value);
    return v !== null && v > 0 ? v : null;
  }
  const v = parsePercent(r.input.value);
  return v !== null && v > 0 && v <= PERCENT_SCALE ? v : null;
}

/** Parte igual entre propietario y participantes; el redondeo a la baja lo absorbe el propietario. */
function equalValue(kind: ShareKind): number | null {
  const n = rows.length + 1;
  if (kind === 'percent') return Math.floor(PERCENT_SCALE / n);
  const cost = parseEuros(priceInput.value);
  return cost ? Math.floor(cost / n) : null;
}

function splitEqually(all: boolean): void {
  for (const r of rows) {
    if (!all && !r.auto) continue;
    r.auto = true;
    const v = equalValue(r.kind);
    r.input.value = v === null ? '' : hundredthsToInput(v);
  }
}

function addRow(user: UserPublic, kind: ShareKind, value: string, auto: boolean, invited = false): Row {
  const n = user.id;
  const input = h('input', {
    id: `value-${n}`,
    class: 'text-field__input',
    placeholder: ' ',
    inputmode: 'decimal',
    autocomplete: 'off',
    value,
  });
  const suffix = h('span', { class: 'text-field__suffix', 'aria-hidden': 'true' }, kind === 'fixed' ? '€' : '%');
  const radio = (k: ShareKind, text: string, label: string) => {
    const r = h('input', { type: 'radio', name: `kind-${n}`, value: k, checked: kind === k, 'aria-label': label });
    return h('label', null, r, text);
  };
  const segmented = h('span', { class: 'segmented', role: 'radiogroup', 'aria-label': tr('Tipo de parte de {user}', { user: user.username }) }, radio('fixed', '€', tr('Importe fixo')), radio('percent', '%', tr('Porcentaxe')));
  const remove = h('button', { class: 'icon-button', type: 'button', 'aria-label': tr('Quitar a {user}', { user: user.username }) }, svg(iconSvg('close')));

  const el = h(
    'li',
    { class: 'participant' },
    userAvatar(user),
    h('span', { class: 'list-item__content' },
      h('span', { class: 'list-item__headline' }, user.username),
      invited ? h('span', { class: 'list-item__supporting' }, tr('Pendente de aceptar')) : null),
    remove,
    h(
      'span',
      { class: 'participant__value' },
      segmented,
      h(
        'span',
        { class: 'text-field text-field--dense' },
        input,
        h('label', { class: 'text-field__label', for: input.id }, tr('Parte de {user}', { user: user.username })),
        suffix,
        h('span', { class: 'text-field__supporting' }),
      ),
    ),
  );
  const row: Row = { user, kind, el, input, auto };

  segmented.addEventListener('change', (e) => {
    row.kind = (e.target as HTMLInputElement).value as ShareKind;
    suffix.textContent = row.kind === 'fixed' ? '€' : '%';
    splitEqually(false);
    update();
  });
  input.addEventListener('input', () => {
    row.auto = false;
    update();
  });
  remove.addEventListener('click', () => {
    rows = rows.filter((r) => r !== row);
    el.remove();
    splitEqually(false);
    update();
    searchInput.focus();
  });

  rows.push(row);
  participants.append(el);
  return row;
}

attachUserSearch({
  input: searchInput,
  results,
  exclude: () => new Set([ownerId, ...rows.map((r) => r.user.id)]),
  onPick: (u) => {
    const row = addRow(u, 'fixed', '', true, true);
    splitEqually(false);
    update();
    row.input.focus();
  },
});

// ---- Validación y resumen en vivo ----

function billingDay(): number | null {
  const v = dayInput.value.trim();
  if (!/^\d{1,2}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= 31 ? n : null;
}

function update(): boolean {
  participants.hidden = rows.length === 0;
  equalBtn.hidden = rows.length === 0;
  const cost = parseEuros(priceInput.value);
  setFieldError(priceInput, priceInput.value && (cost === null || cost === 0) ? tr('Importe non válido (p. ex. 9,99).') : null);

  const day = billingDay();
  setFieldError(dayInput, dayInput.value && day === null ? tr('Entre 1 e 31.') : null);
  const wasHidden = priceFromField.hidden;
  priceFromField.hidden = !priceChange(cost).show;
  if (!priceFromField.hidden && (wasHidden || !priceFromTouched)) renderPriceFromOptions();
  let valid = nameInput.value.trim().length > 0 && cost !== null && cost > 0 && day !== null;
  let assigned = 0;
  for (const r of rows) {
    const v = rowValue(r);
    setFieldError(r.input, r.input.value && v === null ? (r.kind === 'percent' ? tr('Entre 0 e 100.') : tr('Importe non válido.')) : null);
    if (v === null) valid = false;
    else if (cost) assigned += shareAmountCents(cost, r.kind, v);
  }

  sharesError.hidden = true;
  if (!cost) {
    summary.textContent = rows.length ? tr('Indica o prezo para ver o reparto.') : '';
    summary.classList.remove('summary--error');
  } else {
    const over = assigned > cost;
    summary.textContent = over
      ? tr('Asignado {assigned} de {price}: supera o prezo en {over}', { assigned: formatCents(assigned), price: formatCents(cost), over: formatCents(assigned - cost) })
      : `${tr('Asignado {assigned} de {price}', { assigned: formatCents(assigned), price: formatCents(cost) })} · ${ownerId === myId ? tr('A túa parte') : tr('Parte de {user}', { user: existing?.owner.username ?? '' })}: ${formatCents(cost - assigned)}`;
    summary.classList.toggle('summary--error', over);
    if (over) valid = false;
  }
  saveBtn.disabled = !valid;
  return valid;
}

nameInput.addEventListener('input', () => {
  setFieldError(nameInput, null);
  if (!newImage && !(existing?.imageVersion && !imageRemoved)) renderPreview();
  update();
});
priceInput.addEventListener('input', () => {
  splitEqually(false);
  update();
});
equalBtn.addEventListener('click', () => {
  splitEqually(true);
  update();
});
dayInput.addEventListener('input', update);

// ---- Guardar ----

function showServerError(err: HttpError): boolean {
  const f = err.field;
  if (f === 'name') setFieldError(nameInput, err.message);
  else if (f === 'monthlyCostCents') setFieldError(priceInput, err.message);
  else if (f === 'billingDay') setFieldError(dayInput, err.message);
  else if (f === 'priceFrom') setFieldError(priceFromSelect, err.message);
  else if (f?.startsWith('shares[')) {
    const row = rows[Number(f.slice(7, -1))];
    if (!row) return false;
    setFieldError(row.input, err.message);
  } else if (f === 'shares') {
    sharesError.textContent = err.message;
    sharesError.hidden = false;
  } else return false;
  return true;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!update()) return;
  const input: ProductInput = {
    name: nameInput.value.trim(),
    monthlyCostCents: parseEuros(priceInput.value) as number,
    billingDay: billingDay() as number,
    shares: rows.map((r) => ({ userId: r.user.id, username: r.user.username, kind: r.kind, value: rowValue(r) as number })),
  };
  const priceFrom = priceChange(input.monthlyCostCents).send;
  if (priceFrom) input.priceFrom = priceFrom;
  saveBtn.disabled = true;

  let saved: ProductDetail;
  try {
    saved =
      productId === null
        ? await api<ProductDetail>('POST', '/products', input)
        : await api<ProductDetail>('PATCH', `/products/${productId}`, input);
  } catch (err) {
    saveBtn.disabled = false;
    if (!(err instanceof HttpError && err.status === 400 && showServerError(err))) handleError(err);
    return;
  }

  try {
    if (newImage) await api<ProductDetail>('PUT', `/products/${saved.id}/image`, newImage.blob);
    else if (imageRemoved && existing?.imageVersion) await api<ProductDetail>('DELETE', `/products/${saved.id}/image`);
  } catch (err) {
    // El producto ya existe: pasamos a modo edición para que reintentar haga PATCH.
    existing = saved;
    history.replaceState(null, '', `/product/edit?id=${saved.id}`);
    setEditMode(saved.id);
    saveBtn.disabled = false;
    handleError(err);
    toast(tr('Produto gardado, pero non se puido subir a imaxe. Téntao de novo.'));
    return;
  }
  // Al crear se vuelve a la lista (donde aparece el producto nuevo); al editar, al detalle que se estaba editando.
  location.href = creating ? '/' : `/product?id=${saved.id}`;
});

void init();
