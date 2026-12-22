// Idiomas de la app. El gallego es el original: cada texto se busca por su versión en gallego en el diccionario de su módulo
// (i18n.ts), que da el español y el inglés. Un texto sin traducir no compila.

export const LANGS = ['gl', 'es', 'en'] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: unknown): v is Lang => (LANGS as readonly unknown[]).includes(v);

/** El primer idioma de la lista que tiene la app; si no hay ninguno, inglés. */
export function pickLang(tags: readonly string[]): Lang {
  return tags.map((t) => t.trim().slice(0, 2).toLowerCase()).find(isLang) ?? 'en';
}

/** Accept-Language → idioma. Sin cabecera (tests, scripts), gallego. */
export function langOfHeader(header: string | null): Lang {
  if (!header) return 'gl';
  const tags = header.split(',').map((part) => {
    const [tag = '', ...params] = part.split(';');
    const q = Number(/q=([\d.]+)/.exec(params.join(';'))?.[1] ?? 1);
    return { tag, q };
  });
  return pickLang(tags.filter((t) => t.q > 0).sort((a, b) => b.q - a.q).map((t) => t.tag));
}

/** Texto que se resuelve en el idioma de quien lo lee. */
export type Text = (lang: Lang) => string;
/** Gallego → [español, inglés]. `{nombre}` marca los datos. */
export type Texts = Record<string, readonly [es: string, en: string]>;

type Names<K extends string> = K extends `${string}{${infer N}}${infer Rest}` ? N | Names<Rest> : never;
export type Value = string | number | Text;
export type Params<K extends string> = [Names<K>] extends [never] ? [] : [Record<Names<K>, Value>];
export type Messages<T extends Texts> = <K extends keyof T & string>(key: K, ...params: Params<K>) => Text;

export const translate = (texts: Texts, key: string, lang: Lang): string => (lang === 'gl' ? key : texts[key]![lang === 'es' ? 0 : 1]);

export const messages = <T extends Texts>(texts: T): Messages<T> => (key, ...[params]: [Record<string, Value>?]) => (lang) => {
  const text = translate(texts, key, lang);
  return params ? text.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = params[name]!;
    return typeof v === 'function' ? v(lang) : String(v);
  }) : text;
};

const AND: Record<Lang, string> = { gl: 'e', es: 'y', en: 'and' };
/** "a, b e c" */
export function listJoin(xs: readonly string[], lang: Lang): string {
  if (xs.length <= 1) return xs.join('');
  const last = xs.at(-1)!;
  // En español, "e" ante el sonido /i/.
  const and = lang === 'es' && /^h?i(?![aeou])/i.test(last) ? 'e' : AND[lang];
  return `${xs.slice(0, -1).join(', ')} ${and} ${last}`;
}

/** Texto tal cual en todos los idiomas: lo que escribió una persona. */
export const literal = (s: string): Text => () => s;
/** Frases seguidas; las que no tocan (false) se omiten. */
export const sentences = (...parts: (Text | false)[]): Text => (lang) => parts.flatMap((p) => (p ? [p(lang)] : [])).join(' ');
export const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
