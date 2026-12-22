import { isLang, messages, pickLang, translate, type Lang, type Params, type Texts } from '@colegas/shared';

const KEY = 'colegas-lang';
/** module.ts se importa también al compilar las páginas, sin document. */
const page = typeof document === 'undefined' ? null : document;

/** Idioma de esta página, fijado por public/lang.js. */
export const lang: Lang = page && isLang(page.documentElement.lang) ? page.documentElement.lang : 'gl';

type Tr<T extends Texts> = <K extends keyof T & string>(key: K, ...params: Params<K>) => string;

/** Registra el diccionario de un módulo: traduce el HTML de la página y devuelve la función para los textos de sus scripts. */
export function dictionary<const T extends Texts>(texts: T): Tr<T> {
  if (page && lang !== 'gl') translatePage(page, texts);
  const msg = messages(texts);
  return (key, ...params) => msg(key, ...params)(lang);
}

const ATTRIBUTES = ['aria-label', 'placeholder', 'title', 'alt'];

function translatePage(doc: Document, texts: Texts): void {
  const tr = (s: string): string => {
    const key = s.replace(/\s+/g, ' ').trim();
    return Object.hasOwn(texts, key) ? s.replace(/\S[^]*\S|\S/, () => translate(texts, key, lang)) : s;
  };
  // Las páginas legales llevan ya los tres textos (data-lang).
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
    (n instanceof HTMLElement && n.dataset['lang'] ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text) {
      const text = tr(n.data);
      if (text !== n.data) n.data = text;
    } else {
      for (const name of ATTRIBUTES) {
        const value = (n as Element).getAttribute(name);
        if (value) (n as Element).setAttribute(name, tr(value));
      }
    }
  }
  doc.title = doc.title.split(' · ').map(tr).join(' · ');
}

// Los scripts de la página (y con ellos sus diccionarios) se ejecutan antes de este evento.
page?.addEventListener('DOMContentLoaded', () => page.documentElement.classList.remove('translating'));

const stored = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};

/** Guarda en este dispositivo el idioma elegido en el perfil (null: el del móvil) y recarga si cambia el de la página. */
export function applyLocale(locale: Lang | null): void {
  if (stored() === locale) return;
  try {
    if (locale) localStorage.setItem(KEY, locale);
    else localStorage.removeItem(KEY);
  } catch {
    return; // Sin almacenamiento, el del dispositivo.
  }
  if ((locale ?? pickLang(navigator.languages)) !== lang) location.reload();
}
