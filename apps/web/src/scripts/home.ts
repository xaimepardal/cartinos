import {
  formatCents,
  normalizeUsername,
  validateUsername,
  type MeResponse,
  type ProductListResponse,
  type ProductSummary,
  type GroupRef,
  type PublicSettings,
  type RegisterPinError,
  type RegisterRequest,
  type RegisterResponse,
} from '@cartinos/shared';
import { productItem, productTotals, totalsLine } from '../lib/products.ts';
import { createPinInput } from '../lib/pin.ts';
import { $, api, copyText, formatUntil, h, handleError, HttpError, parseServerDate, renderQr, setAppBarMe, setAppBarUser, setFieldError } from '../lib/ui.ts';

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

async function publicSettings(): Promise<PublicSettings | null> {
  try {
    return await api<PublicSettings>('GET', '/settings/public');
  } catch {
    // Si no se puede saber, se muestra el formulario: el servidor responderá 403/423 si procede.
    return null;
  }
}

function showRegistrationClosed(): void {
  $('#register-form').hidden = true;
  $('#register-intro').hidden = true;
  $('#register-locked').hidden = true;
  $('#register-closed').hidden = false;
}

function lockedText(until: string | null | undefined): string {
  const d = until ? parseServerDate(until) : null;
  return d && !Number.isNaN(d.getTime())
    ? `Se han fallado demasiados PIN seguidos. Podrás volver a intentarlo ${formatUntil(d)}, o antes si el administrador lo desbloquea.`
    : 'Se han fallado demasiados PIN seguidos. Inténtalo más tarde o pide al administrador que lo desbloquee.';
}

function showRegistrationLocked(until: string | null | undefined): void {
  $('#register-form').hidden = true;
  $('#register-intro').hidden = true;
  $('#register-locked-text').textContent = lockedText(until);
  $('#register-locked').hidden = false;
}

const isLocked = (until: string | null): boolean => until !== null && parseServerDate(until).getTime() > Date.now();

/**
 * Flujo del PIN (regla 27): el primer POST va sin PIN. Si el servidor lo acepta (primer usuario, BD vacía) no se pide
 * nada. Si responde que falta o no vale el PIN, se abre el modal y cada PIN completo se reenvía con el mismo username.
 */
async function showRegister(): Promise<void> {
  const section = $('#register');
  const form = $<HTMLFormElement>('#register-form');
  const input = $<HTMLInputElement>('#username');
  const submit = $<HTMLButtonElement>('button[type=submit]', form);
  const dialog = $<HTMLDialogElement>('#pin-dialog');
  const message = $('#pin-message');
  const settings = await publicSettings();
  section.hidden = false;
  if (settings && !settings.openRegistration) return showRegistrationClosed();
  if (settings && isLocked(settings.registrationLockedUntil)) return showRegistrationLocked(settings.registrationLockedUntil);
  input.focus();

  let busy = false;
  const pin = createPinInput($('#pin-boxes'), { oneTimeCode: true, onComplete: (v) => void register(v), onChange: () => (message.textContent = '') });

  input.addEventListener('input', () => {
    const err = validateUsername(input.value);
    submit.disabled = err !== null;
    setFieldError(input, input.value && err ? err.message : null);
  });

  const closePin = () => {
    if (dialog.open) dialog.close();
  };
  $('#pin-cancel').addEventListener('click', closePin);
  dialog.addEventListener('close', () => {
    submit.disabled = validateUsername(input.value) !== null;
  });

  function openPin(): void {
    pin.clear();
    pin.setDisabled(false);
    message.textContent = '';
    message.classList.remove('pin-message--locked');
    dialog.showModal();
    pin.focus();
  }

  async function register(pinValue?: string): Promise<void> {
    if (busy) return;
    busy = true;
    submit.disabled = true;
    pin.setDisabled(true);
    const body: RegisterRequest = { username: normalizeUsername(input.value) };
    if (pinValue !== undefined) body.pin = pinValue;
    try {
      const res = await api<RegisterResponse>('POST', '/auth/register', body);
      closePin();
      section.hidden = true;
      setAppBarUser(res.user);
      showWelcome(res.accessLink);
      return;
    } catch (err) {
      handleRegisterError(err, pinValue);
    } finally {
      busy = false;
    }
  }

  function handleRegisterError(err: unknown, pinValue: string | undefined): void {
    submit.disabled = false;
    const e = err instanceof HttpError ? err : null;
    const extra = (e?.body as RegisterPinError | null)?.error;
    if (e?.code === 'registration_closed') {
      closePin();
      return showRegistrationClosed();
    }
    if (e?.status === 423) {
      if (dialog.open) {
        pin.clear();
        pin.error();
        pin.setDisabled(true);
        $('#pin-cancel').textContent = 'Cerrar';
        message.classList.add('pin-message--locked');
        message.textContent = `Registro bloqueado. ${lockedText(extra?.lockedUntil)}`;
        // Al cerrar el modal, la pantalla queda en estado bloqueado.
        dialog.addEventListener('close', () => showRegistrationLocked(extra?.lockedUntil), { once: true });
      } else showRegistrationLocked(extra?.lockedUntil);
      return;
    }
    const pinProblem = e !== null && (e.code === 'invalid_pin' || e.code === 'pin_required' || e.field === 'pin');
    if (pinProblem && pinValue === undefined) return openPin();
    if (pinProblem) {
      const left = extra?.remainingAttempts;
      pin.clear();
      pin.setDisabled(false);
      pin.error();
      message.textContent =
        left === undefined ? 'PIN incorrecto.' : `PIN incorrecto. ${left === 1 ? 'Te queda 1 intento' : `Te quedan ${left} intentos`}.`;
      pin.focus();
      return;
    }
    closePin();
    if (e?.status === 409) setFieldError(input, 'Ese nombre ya existe. Prueba con otro.');
    else if (e?.field === 'username') setFieldError(input, e.message);
    else handleError(err);
    input.focus();
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (validateUsername(input.value)) return;
    void register();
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
