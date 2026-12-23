import { MAX_IMAGE_BYTES, type MeResponse, type Text, type UserPublic } from '@colegas/shared';
import { renderSVG } from 'uqr';
import { api, HttpError } from './api.ts';
import { applyLocale, lang } from './lang.ts';
import { tr } from '../i18n.ts';

export * from './format.ts';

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

/** Miniatura cuadrada: imagen o, sin ella (`src` null), la inicial. */
export function squareThumb(id: number, name: string, src: string | null, cls = ''): HTMLSpanElement {
  const c = `avatar--square ${cls}`;
  return src === null ? initialBox(name, c, hueOf(id + 3)) : imageBox(src, name, c, hueOf(id + 3));
}

// ---- App bar / sesión ----

export function setAppBarUser(user: UserPublic): void {
  const link = document.getElementById('appbar-avatar');
  if (!link) return;
  link.replaceChildren(userAvatar(user, 'avatar--sm'));
  link.setAttribute('aria-label', tr('Perfil de {user}', { user: user.username }));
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
  bell.setAttribute('aria-label', n > 0 ? tr('Avisos: {n} sen ler', { n }) : tr('Avisos'));
}

/** Pinta avatar, accesos y contador de la barra superior a partir de GET /me, y aplica el idioma elegido. */
export function setAppBarMe(me: MeResponse): void {
  applyLocale(me.locale);
  setAppBarUser(me.user);
  setUnreadCount(me.unreadNotifications);
}

/** GET /me y pinta la barra superior. */
export async function loadMe(): Promise<MeResponse> {
  const me = await api<MeResponse>('GET', '/me');
  // Regla 37: se aceptan en el inicio; el perfil queda abierto para poder salir o eliminar la cuenta.
  if (!me.termsAccepted && !/^\/perfil\/?$/.test(location.pathname)) {
    location.replace('/');
    return new Promise(() => {});
  }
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
      location.replace('/?entrar');
      return;
    }
    toast(err.message);
    return;
  }
  console.error(err);
  toast(err instanceof Error && err.message ? err.message : tr('Non se puido conectar. Téntao de novo.'));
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
export function setFieldError(input: HTMLElement, error: string | Text | null): void {
  const message = typeof error === 'function' ? error(lang) : error;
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

// ---- QR ----

export function renderQr(container: HTMLElement, text: string, label: string): void {
  container.replaceChildren(svg(renderSVG(text, { ecc: 'M', pixelSize: 4 })));
  container.setAttribute('role', 'img');
  container.setAttribute('aria-label', label);
}

// ---- Imágenes ----

const IMAGE_SIZE = 256;

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(tr('Non se puido procesar a imaxe.')))), 'image/webp', quality),
  );
}

/** Recorte cuadrado centrado a 256 px y WebP; baja la calidad hasta caber en MAX_IMAGE_BYTES. */
export async function processImage(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(tr('Non se puido ler a imaxe.'));
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = h('canvas', { width: String(IMAGE_SIZE), height: String(IMAGE_SIZE) });
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(tr('Non se puido procesar a imaxe.'));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, IMAGE_SIZE, IMAGE_SIZE);
  bitmap.close();

  for (let quality = 0.85; quality >= 0.3; quality -= 0.15) {
    const blob = await canvasToBlob(canvas, quality);
    // Navegadores sin codificador WebP devuelven PNG: la API solo acepta WebP.
    if (blob.type !== 'image/webp') throw new Error(tr('O teu navegador non pode converter imaxes a WebP.'));
    if (blob.size <= MAX_IMAGE_BYTES) return blob;
  }
  throw new Error(tr('A imaxe é demasiado pesada.'));
}

export { api, HttpError };
