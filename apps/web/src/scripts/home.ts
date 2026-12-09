import {
  formatCents,
  normalizeUsername,
  validateUsername,
  type MeResponse,
  type ProductListResponse,
  type ProductSummary,
  type GroupRef,
  type PublicSettings,
  type RegisterResponse,
} from '@cartinos/shared';
import { productItem, productTotals, totalsLine } from '../lib/products.ts';
import { $, api, copyText, h, handleError, HttpError, renderQr, setAppBarMe, setAppBarUser, setFieldError } from '../lib/ui.ts';

const loading = $('#loading');

async function init(): Promise<void> {
  let me: MeResponse;
  try {
    me = await api<MeResponse>('GET', '/me');
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) await showRegister();
    else handleError(err);
    loading.hidden = true;
    return;
  }
  setAppBarMe(me);
  await showHome();
}

// ---- Registro ----

async function registrationOpen(): Promise<boolean> {
  try {
    return (await api<PublicSettings>('GET', '/settings/public')).openRegistration;
  } catch {
    // Si no se puede saber, se muestra el formulario: el servidor responderá 403 si está cerrado.
    return true;
  }
}

function showRegistrationClosed(): void {
  $('#register-form').hidden = true;
  $('#register-intro').hidden = true;
  $('#register-closed').hidden = false;
}

async function showRegister(): Promise<void> {
  const section = $('#register');
  const form = $<HTMLFormElement>('#register-form');
  const input = $<HTMLInputElement>('#username');
  const submit = $<HTMLButtonElement>('button[type=submit]', form);
  const open = await registrationOpen();
  section.hidden = false;
  if (!open) return showRegistrationClosed();
  input.focus();

  input.addEventListener('input', () => {
    const err = validateUsername(input.value);
    submit.disabled = err !== null;
    setFieldError(input, input.value && err ? err.message : null);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (validateUsername(input.value)) return;
    submit.disabled = true;
    try {
      const res = await api<RegisterResponse>('POST', '/auth/register', { username: normalizeUsername(input.value) });
      section.hidden = true;
      setAppBarUser(res.user);
      showWelcome(res.accessLink);
    } catch (err) {
      submit.disabled = false;
      if (err instanceof HttpError && err.code === 'registration_closed') showRegistrationClosed();
      else if (err instanceof HttpError && err.status === 409) setFieldError(input, 'Ese nombre ya existe. Prueba con otro.');
      else if (err instanceof HttpError && err.field === 'username') setFieldError(input, err.message);
      else handleError(err);
    }
  });
}

function showWelcome(link: string): void {
  const input = $<HTMLInputElement>('#welcome-link');
  input.value = link;
  renderQr($('#welcome-qr'), link);
  $('#welcome-copy').addEventListener('click', () => copyText(link, input));
  $('#welcome-continue').addEventListener('click', () => {
    $('#welcome').hidden = true;
    loading.hidden = false;
    void showHome();
  });
  $('#welcome').hidden = false;
}

// ---- Lista de productos ----

async function showHome(): Promise<void> {
  let data: ProductListResponse;
  try {
    data = await api<ProductListResponse>('GET', '/products');
  } catch (err) {
    handleError(err);
    return;
  } finally {
    loading.hidden = true;
  }
  const list = $('#product-list');
  list.replaceChildren(...renderSections(data.products));
  list.hidden = data.products.length === 0;
  $('#empty').hidden = data.products.length > 0;

  const owes = $('#total-owes');
  const owed = $('#total-owed');
  owes.textContent = formatCents(data.totals.owesCents);
  owed.textContent = formatCents(data.totals.owedCents);
  owes.classList.toggle('amount-owe', data.totals.owesCents > 0);
  owed.classList.toggle('amount-owed', data.totals.owedCents > 0);
  $('#home').hidden = false;
}

/** Secciones por grupo (por nombre) y "Sin grupo" al final. Sin grupos, lista plana. */
function renderSections(products: ProductSummary[]): HTMLElement[] {
  const byGroup = new Map<number, { group: GroupRef; items: ProductSummary[] }>();
  const ungrouped: ProductSummary[] = [];
  for (const p of products) {
    if (!p.group) {
      ungrouped.push(p);
      continue;
    }
    const entry = byGroup.get(p.group.id) ?? { group: p.group, items: [] };
    entry.items.push(p);
    byGroup.set(p.group.id, entry);
  }
  if (byGroup.size === 0) return [h('ul', { class: 'list' }, ...products.map(productItem))];

  const sections = [...byGroup.values()]
    .sort((x, y) => x.group.name.localeCompare(y.group.name, 'es'))
    .map(({ group, items }) => section(group.name, `/group?id=${group.id}`, items));
  if (ungrouped.length) sections.push(section('Sin grupo', null, ungrouped));
  return sections;
}

function section(title: string, href: string | null, items: ProductSummary[]): HTMLElement {
  const heading = h('h2', { class: 'product-section__title' }, href ? h('a', { href }, title) : title);
  return h(
    'section',
    { class: 'product-section', 'aria-label': title },
    h('div', { class: 'product-section__header' }, heading, totalsLine(productTotals(items), 'product-section__totals')),
    h('ul', { class: 'list' }, ...items.map(productItem)),
  );
}

void init();
