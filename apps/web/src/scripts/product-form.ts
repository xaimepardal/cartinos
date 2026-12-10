import {
  addMonths,
  comparePeriods,
  firstPeriod,
  formatCents,
  parseEuros,
  parsePercent,
  PERCENT_SCALE,
  shareAmountCents,
  type ProductDetail,
  type ProductInput,
  type GroupListResponse,
  type GroupRef,
  type GroupSummary,
  type Period,
  type PricePoint,
  type ShareKind,
  type UserPublic,
} from '@cartinos/shared';
import { iconSvg } from '../lib/icons.ts';
import { attachUserSearch } from '../lib/user-search.ts';
import {
  $,
  api,
  currentPeriod,
  h,
  handleError,
  HttpError,
  hundredthsToInput,
  loadMe,
  monthLabel,
  processImage,
  productThumb,
  setFieldError,
  svg,
  toast,
  userAvatar,
} from '../lib/ui.ts';

type Row = { user: UserPublic; kind: ShareKind; el: HTMLLIElement; input: HTMLInputElement };

const form = $<HTMLFormElement>('#product-form');
const nameInput = $<HTMLInputElement>('#name');
const priceInput = $<HTMLInputElement>('#price');
const dayInput = $<HTMLInputElement>('#billing-day');
const groupSelect = $<HTMLSelectElement>('#group');
const searchInput = $<HTMLInputElement>('#search');
const results = $('#search-results');
const participants = $('#participants');
const summary = $('#summary');
const sharesError = $('#shares-error');
const saveBtn = $<HTMLButtonElement>('#save');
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
let groups: GroupSummary[] = [];
let newImage: { blob: Blob; url: string } | null = null;
let imageRemoved = false;

async function init(): Promise<void> {
  try {
    if (productId !== null && (!Number.isSafeInteger(productId) || productId <= 0)) return location.replace('/');
    const [me, list, detail] = await Promise.all([
      loadMe(),
      api<GroupListResponse>('GET', '/groups'),
      productId === null ? null : api<ProductDetail>('GET', `/products/${productId}`),
    ]);
    myId = me.user.id;
    ownerId = detail?.owner.id ?? myId;
    groups = list.groups;
    if (detail) {
      existing = detail;
      // Un admin edita como si fuera el propietario (regla 19).
      if (!(existing.isOwner || me.isAdmin) || existing.archived) return location.replace(`/product?id=${detail.id}`);
      fill(existing);
    }
    renderGroupOptions(existing?.group ?? null);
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
  $('#form-title').textContent = 'Editar produto';
  document.title = 'Editar produto · Cartiños';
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
      `Hai un cambio programado: ${formatCents(future.monthlyCostCents)} dende ${monthLabel(future.from)} (agora ${formatCents(p.monthlyCostCents)}). ` +
      `Para cancelalo, garda ${formatCents(p.monthlyCostCents)} dende ${monthLabel(future.from)}.`;
    note.hidden = false;
  }
  for (const s of p.shares) addRow(s.user, s.kind, hundredthsToInput(s.value));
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
      const extra = p === now ? ' (mes en curso)' : p === def && !future ? ' (próximo pagamento)' : '';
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

function addRow(user: UserPublic, kind: ShareKind, value: string): Row {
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
  const segmented = h('span', { class: 'segmented', role: 'radiogroup', 'aria-label': `Tipo de parte de ${user.username}` }, radio('fixed', '€', 'Importe fixo'), radio('percent', '%', 'Porcentaxe'));
  const remove = h('button', { class: 'icon-button', type: 'button', 'aria-label': `Quitar a ${user.username}` }, svg(iconSvg('close')));

  const el = h(
    'li',
    { class: 'participant' },
    userAvatar(user),
    h('span', { class: 'list-item__headline' }, user.username),
    remove,
    h(
      'span',
      { class: 'participant__value' },
      segmented,
      h(
        'span',
        { class: 'text-field text-field--dense' },
        input,
        h('label', { class: 'text-field__label', for: input.id }, `Parte de ${user.username}`),
        suffix,
        h('span', { class: 'text-field__supporting' }),
      ),
    ),
  );
  const row: Row = { user, kind, el, input };

  segmented.addEventListener('change', (e) => {
    row.kind = (e.target as HTMLInputElement).value as ShareKind;
    suffix.textContent = row.kind === 'fixed' ? '€' : '%';
    update();
  });
  input.addEventListener('input', update);
  remove.addEventListener('click', () => {
    rows = rows.filter((r) => r !== row);
    el.remove();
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
    const row = addRow(u, 'fixed', '');
    update();
    row.input.focus();
  },
});

// ---- Grupo ----

function renderGroupOptions(current: GroupRef | null): void {
  const opts = groups.map((g) => h('option', { value: String(g.id) }, g.name));
  // Si el producto está en un grupo que ya no aparece en mi lista, se conserva tal cual.
  if (current && !groups.some((g) => g.id === current.id)) opts.push(h('option', { value: String(current.id) }, current.name));
  groupSelect.replaceChildren(h('option', { value: '' }, 'Sen grupo'), ...opts);
  groupSelect.value = current ? String(current.id) : '';
  $('#group-field').hidden = opts.length === 0;
}

groupSelect.addEventListener('change', () => {
  const g = groups.find((x) => String(x.id) === groupSelect.value);
  if (!g) return;
  const present = new Set([ownerId, ...rows.map((r) => r.user.id)]);
  const added = g.members.filter((m) => !present.has(m.id)).map((m) => addRow(m, 'fixed', ''));
  update();
  if (added.length) {
    toast(added.length === 1 ? `Engadiuse ${added[0]!.user.username}: indica a súa parte` : `Engadíronse ${added.length} membros de ${g.name}: indica a súa parte`);
  }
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
  const cost = parseEuros(priceInput.value);
  setFieldError(priceInput, priceInput.value && (cost === null || cost === 0) ? 'Importe non válido (p. ex. 9,99).' : null);

  const day = billingDay();
  setFieldError(dayInput, dayInput.value && day === null ? 'Entre 1 e 31.' : null);
  const wasHidden = priceFromField.hidden;
  priceFromField.hidden = !priceChange(cost).show;
  if (!priceFromField.hidden && (wasHidden || !priceFromTouched)) renderPriceFromOptions();
  let valid = nameInput.value.trim().length > 0 && cost !== null && cost > 0 && day !== null;
  let assigned = 0;
  for (const r of rows) {
    const v = rowValue(r);
    setFieldError(r.input, r.input.value && v === null ? (r.kind === 'percent' ? 'Entre 0 e 100.' : 'Importe non válido.') : null);
    if (v === null) valid = false;
    else if (cost) assigned += shareAmountCents(cost, r.kind, v);
  }

  sharesError.hidden = true;
  if (!cost) {
    summary.textContent = rows.length ? 'Indica o prezo para ver o reparto.' : '';
    summary.classList.remove('summary--error');
  } else {
    const over = assigned > cost;
    summary.textContent = over
      ? `Asignado ${formatCents(assigned)} de ${formatCents(cost)}: supera o prezo en ${formatCents(assigned - cost)}`
      : `Asignado ${formatCents(assigned)} de ${formatCents(cost)} · ${ownerId === myId ? 'A túa parte' : `Parte de ${existing?.owner.username ?? ''}`} ${formatCents(cost - assigned)}`;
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
priceInput.addEventListener('input', update);
dayInput.addEventListener('input', update);

// ---- Guardar ----

function showServerError(err: HttpError): boolean {
  const f = err.field;
  if (f === 'name') setFieldError(nameInput, err.message);
  else if (f === 'monthlyCostCents') setFieldError(priceInput, err.message);
  else if (f === 'billingDay') setFieldError(dayInput, err.message);
  else if (f === 'priceFrom') setFieldError(priceFromSelect, err.message);
  else if (f === 'groupId') toast(err.message);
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
    groupId: groupSelect.value ? Number(groupSelect.value) : null,
    shares: rows.map((r) => ({ userId: r.user.id, kind: r.kind, value: rowValue(r) as number })),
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
    toast('Produto gardado, pero non se puido subir a imaxe. Téntao de novo.');
    return;
  }
  // Al crear se vuelve a la lista (donde aparece el producto nuevo); al editar, al detalle que se estaba editando.
  location.href = creating ? '/' : `/product?id=${saved.id}`;
});

void init();
