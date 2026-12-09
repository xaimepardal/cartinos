import {
  formatCents,
  normalizeUsername,
  validateUsername,
  type MeResponse,
  type ProductListResponse,
  type ProductSummary,
  type RegisterResponse,
} from '@cartinos/shared';
import { $, api, copyText, h, handleError, HttpError, productThumb, renderQr, setAppBarUser, setFieldError, userAvatar } from '../lib/ui.ts';

const loading = $('#loading');

async function init(): Promise<void> {
  let me: MeResponse;
  try {
    me = await api<MeResponse>('GET', '/me');
  } catch (err) {
    loading.hidden = true;
    if (err instanceof HttpError && err.status === 401) showRegister();
    else handleError(err);
    return;
  }
  setAppBarUser(me.user);
  await showHome();
}

// ---- Registro ----

function showRegister(): void {
  const section = $('#register');
  const form = $<HTMLFormElement>('#register-form');
  const input = $<HTMLInputElement>('#username');
  const submit = $<HTMLButtonElement>('button[type=submit]', form);
  section.hidden = false;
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
      if (err instanceof HttpError && err.status === 409) setFieldError(input, 'Ese nombre ya existe. Prueba con otro.');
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
  list.replaceChildren(...data.products.map(productItem));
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

function productItem(p: ProductSummary): HTMLLIElement {
  const content = h('span', { class: 'list-item__content' }, h('span', { class: 'list-item__headline' }, p.name));
  const debtors = p.owedBy.filter((o) => o.cents > 0);
  const owedTotal = debtors.reduce((s, o) => s + o.cents, 0);
  let settled = true;

  if (p.myDebtCents !== null && p.myDebtCents > 0) {
    settled = false;
    content.append(
      h('span', { class: 'list-item__supporting' }, 'Debes ', h('span', { class: 'amount-owe' }, formatCents(p.myDebtCents))),
    );
  }
  if (p.isOwner && owedTotal > 0) {
    settled = false;
    content.append(
      h('span', { class: 'list-item__supporting' }, 'Te deben ', h('span', { class: 'amount-owed' }, formatCents(owedTotal))),
      h(
        'span',
        { class: 'chips' },
        ...debtors.map((o) =>
          h('span', { class: 'chip', title: o.user.username }, userAvatar(o.user, 'avatar--xs'), h('span', { class: 'visually-hidden' }, `${o.user.username}: `), formatCents(o.cents)),
        ),
      ),
    );
  }
  if (settled) content.append(h('span', { class: 'list-item__supporting' }, p.archived ? 'Archivado · Al día' : 'Al día'));

  return h(
    'li',
    null,
    h(
      'a',
      { class: `list-item${settled ? ' list-item--settled' : ''}`, href: `/product?id=${p.id}` },
      productThumb(p),
      content,
      h('span', { class: 'list-item__trailing' }, `${formatCents(p.monthlyCostCents)}/mes`),
    ),
  );
}

void init();
