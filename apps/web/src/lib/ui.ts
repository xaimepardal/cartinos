import { formatDecimal, MAX_IMAGE_BYTES, monthLabel, monthName, monthNameOf, periodOf, type MeResponse, type Period, type UserPublic } from '@cartinos/shared';
import { renderSVG } from 'uqr';
import { api, HttpError } from './api.ts';

export function $<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`No existe ${selector}`);
  return el;
}

type Child = Node | string | null | undefined | false;

/** Crea un elemento. Los textos se insertan como nodos de texto (nunca HTML). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === true) el.setAttribute(k, '');
    else if (typeof v === 'string') el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

/** SVG de confianza (iconos y QR generados localmente). */
export function svg(markup: string): Element {
  const t = document.createElement('template');
  t.innerHTML = markup;
  return t.content.firstElementChild as Element;
}

// ---- Avatares / miniaturas ----

const initial = (text: string) => text.trim().charAt(0) || '?';

function initialBox(text: string | null, cls: string, hue: number): HTMLSpanElement {
  const el = h('span', { class: `avatar ${cls}`, 'aria-hidden': 'true' }, text === null ? null : initial(text));
  el.style.setProperty('--avatar-hue', String(hue));
  return el;
}

function imageBox(src: string, fallback: string, cls: string, hue: number): HTMLSpanElement {
  const box = initialBox(null, cls, hue);
  const img = h('img', { src, alt: '', loading: 'lazy', decoding: 'async' });
  // Si la imagen falla (404, red), se vuelve a la inicial.
  img.addEventListener('error', () => img.replaceWith(initial(fallback)), { once: true });
  box.append(img);
  return box;
}

const hueOf = (id: number) => (id * 67 + 160) % 360;

export function userAvatar(user: UserPublic, cls = ''): HTMLSpanElement {
  return user.avatarVersion === null
    ? initialBox(user.username, cls, hueOf(user.id))
    : imageBox(`/api/users/${user.id}/avatar?v=${encodeURIComponent(user.avatarVersion)}`, user.username, cls, hueOf(user.id));
}

export function productThumb(p: { id: number; name: string; imageVersion: string | null }, cls = ''): HTMLSpanElement {
  const c = `avatar--square ${cls}`;
  return p.imageVersion === null
    ? initialBox(p.name, c, hueOf(p.id + 3))
    : imageBox(`/api/products/${p.id}/image?v=${encodeURIComponent(p.imageVersion)}`, p.name, c, hueOf(p.id + 3));
}

// ---- App bar / sesión ----

export function setAppBarUser(user: UserPublic): void {
  const link = document.getElementById('appbar-avatar');
  if (!link) return;
  link.replaceChildren(userAvatar(user, 'avatar--sm'));
  link.setAttribute('aria-label', `Perfil de ${user.username}`);
  link.hidden = false;
  const bell = document.getElementById('appbar-notifications');
  if (bell) bell.hidden = false;
  // La navegación entre secciones solo tiene sentido con sesión.
  for (const id of ['app-nav', 'nav-open']) {
    const el = document.getElementById(id);
    if (el) el.hidden = false;
  }
}

/** Contador de notificaciones no leídas en la campana de la barra superior. */
export function setUnreadCount(n: number): void {
  const bell = document.getElementById('appbar-notifications');
  const badge = bell?.querySelector<HTMLElement>('.badge');
  if (!bell || !badge) return;
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = n <= 0;
  bell.setAttribute('aria-label', n > 0 ? `Avisos: ${n} sen ler` : 'Avisos');
}

/** Pinta avatar, accesos y contador de la barra superior a partir de GET /me. */
export function setAppBarMe(me: MeResponse): void {
  setAppBarUser(me.user);
  setUnreadCount(me.unreadNotifications);
}

/** GET /me y pinta la barra superior. */
export async function loadMe(): Promise<MeResponse> {
  const me = await api<MeResponse>('GET', '/me');
  setAppBarMe(me);
  return me;
}

// ---- Feedback ----

let snackTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string): void {
  const el = document.getElementById('snackbar');
  if (!el) return;
  // Un <dialog> modal tapa el resto de la página: el snackbar se muestra dentro del de más arriba.
  const host = [...document.querySelectorAll('dialog')].filter((d) => d.matches(':modal')).at(-1) ?? document.body;
  if (el.parentElement !== host) host.append(el);
  el.textContent = message;
  el.classList.add('snackbar--visible');
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => el.classList.remove('snackbar--visible'), 4000);
}

/** 401 → inicio; el resto, snackbar. */
export function handleError(err: unknown): void {
  if (err instanceof HttpError) {
    if (err.status === 401) {
      location.replace('/');
      return;
    }
    toast(err.message);
    return;
  }
  console.error(err);
  toast(err instanceof Error && err.message ? err.message : 'Non se puido conectar. Téntao de novo.');
}

/** Muestra un <dialog> y resuelve true si se cerró con el botón value="confirm". */
export function confirmDialog(dialog: HTMLDialogElement): Promise<boolean> {
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
  });
}

/** Marca un text field como inválido y muestra el mensaje en su texto de apoyo. */
export function setFieldError(input: HTMLElement, message: string | null): void {
  const support = input.closest('.text-field')?.querySelector<HTMLElement>('.text-field__supporting');
  if (support) {
    support.dataset['hint'] ??= support.textContent ?? '';
    support.textContent = message ?? support.dataset['hint'] ?? '';
  }
  if (message) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---- Formato ----

// Formato gl-ES a mano (meses, fechas, horas, tiempo relativo y números): el ICU de algunos navegadores (p. ej. Chrome
// en Linux) no trae datos de gallego e Intl caería a en-US ("December 2026", "€12.50", "yesterday").
export { monthLabel, monthName };

/** "1 mes", "9 meses". */
export const monthsText = (n: number): string => `${n} ${n === 1 ? 'mes' : 'meses'}`;

/** Fecha del servidor: ISO o 'YYYY-MM-DD HH:MM:SS' de SQLite (UTC sin zona). */
export function parseServerDate(s: string): Date {
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Partes numéricas de una fecha en una zona horaria (en-GB solo para leer números: siempre está en el ICU). */
function dateParts(date: Date, timeZone?: string): { y: number; m: number; d: number; hh: number; mm: number } {
  if (!timeZone) return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate(), hh: date.getHours(), mm: date.getMinutes() };
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get('year'), m: get('month'), d: get('day'), hh: get('hour') % 24, mm: get('minute') };
}

/** "14:05" (hora local o de `timeZone`). */
export function formatTime(date: Date, timeZone?: string): string {
  const { hh, mm } = dateParts(date, timeZone);
  return `${pad2(hh)}:${pad2(mm)}`;
}

/** "10 de decembro de 2026, 14:05" (hora local o de `timeZone`). */
export function formatDateTime(date: Date, timeZone?: string): string {
  const { y, m, d } = dateParts(date, timeZone);
  return `${d} de ${monthNameOf(m)} de ${y}, ${formatTime(date, timeZone)}`;
}

/** Fin de un bloqueo: "hoxe ás 14:30", "mañá ás 09:05", "o 13 de decembro ás 14:30" (hora local). */
export function formatUntil(date: Date, now = new Date()): string {
  const dayDiff = Math.round(
    (new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      86_400_000,
  );
  const day = dayDiff === 0 ? 'hoxe' : dayDiff === 1 ? 'mañá' : `o ${date.getDate()} de ${monthNameOf(date.getMonth() + 1)}`;
  return `${day} ás ${formatTime(date)}`;
}

/** Mes en curso (hora de Madrid, como el servidor). */
export const currentPeriod = (): Period => periodOf(new Date());

type RelUnit = { size: number; one: string; many: string; past?: string; next?: string; past2?: string; next2?: string };
const REL_UNITS: RelUnit[] = [
  { size: 31_536_000, one: 'ano', many: 'anos', past: 'o ano pasado', next: 'o próximo ano' },
  { size: 2_592_000, one: 'mes', many: 'meses', past: 'o mes pasado', next: 'o próximo mes' },
  { size: 604_800, one: 'semana', many: 'semanas', past: 'a semana pasada', next: 'a próxima semana' },
  { size: 86_400, one: 'día', many: 'días', past: 'onte', next: 'mañá', past2: 'antonte', next2: 'pasadomañá' },
  { size: 3_600, one: 'hora', many: 'horas' },
  { size: 60, one: 'minuto', many: 'minutos' },
];

/** "hai 5 minutos", "onte", "hai 2 semanas"… */
export function relativeTime(date: Date, now = Date.now()): string {
  const secs = Math.round((date.getTime() - now) / 1000);
  for (const u of REL_UNITS) {
    if (Math.abs(secs) < u.size) continue;
    const n = Math.trunc(secs / u.size);
    const special = n === -1 ? u.past : n === 1 ? u.next : n === -2 ? u.past2 : n === 2 ? u.next2 : undefined;
    if (special) return special;
    const text = `${Math.abs(n)} ${Math.abs(n) === 1 ? u.one : u.many}`;
    return n < 0 ? `hai ${text}` : `dentro de ${text}`;
  }
  return 'agora';
}

/** Céntimos o puntos básicos → texto editable ("12,5", "10"). */
export function hundredthsToInput(n: number): string {
  return formatDecimal(n / 100, 2, false);
}

// ---- Enlace de acceso ----

export function renderQr(container: HTMLElement, text: string, label = 'Código QR da túa ligazón de acceso'): void {
  container.replaceChildren(svg(renderSVG(text, { ecc: 'M', pixelSize: 4 })));
  container.setAttribute('role', 'img');
  container.setAttribute('aria-label', label);
}

export async function copyText(text: string, fallbackInput?: HTMLInputElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast('Ligazón copiada');
  } catch {
    fallbackInput?.select();
    toast('Non se puido copiar automaticamente: cópiaa a man');
  }
}

// ---- Imágenes ----

const IMAGE_SIZE = 256;

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Non se puido procesar a imaxe.'))), 'image/webp', quality),
  );
}

/** Recorte cuadrado centrado a 256 px y WebP; baja la calidad hasta caber en MAX_IMAGE_BYTES. */
export async function processImage(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('Non se puido ler a imaxe.');
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = h('canvas', { width: String(IMAGE_SIZE), height: String(IMAGE_SIZE) });
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Non se puido procesar a imaxe.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, IMAGE_SIZE, IMAGE_SIZE);
  bitmap.close();

  for (let quality = 0.85; quality >= 0.3; quality -= 0.15) {
    const blob = await canvasToBlob(canvas, quality);
    // Navegadores sin codificador WebP devuelven PNG: la API solo acepta WebP.
    if (blob.type !== 'image/webp') throw new Error('O teu navegador non pode converter imaxes a WebP.');
    if (blob.size <= MAX_IMAGE_BYTES) return blob;
  }
  throw new Error('A imaxe é demasiado pesada.');
}

export { api, HttpError };
