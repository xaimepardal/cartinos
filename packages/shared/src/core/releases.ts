// Regla 44: novedades de cada versión, con el texto de la release de GitHub.
import { LANGS, type Lang } from './i18n.ts';

/** GET /release → la anunciada | 404. `body`: Markdown con todos los idiomas. */
export type Release = { tag: string; body: string };

/**
 * GET /admin/release → la última publicada en GitHub | 404 no_release | 502 github_failed | 422 release_too_long.
 * `status`: 'changed' si ya está anunciada con otro texto. `version` identifica lo leído.
 */
export type AdminReleaseResponse = { release: Release; url: string; version: string; status: 'new' | 'changed' | 'announced' };
/** POST /admin/release → 204 | 409 release_changed: en GitHub ya no está lo que se revisó. */
export type AnnounceReleaseRequest = { version: string };
/** POST /me/release → 204. */
export type ReleaseSeenRequest = { tag: string };

export const MAX_RELEASE_CHARS = 20_000;

const SECTION: Record<string, Lang> = { galego: 'gl', español: 'es', english: 'en' };

function sections(body: string): { intro: string; byLang: Map<Lang, string> } {
  const [intro = '', ...rest] = body.replace(/\r\n?/g, '\n').split(/^##[ \t]+(galego|español|english)[ \t]*$/im);
  const byLang = new Map<Lang, string>();
  for (let i = 0; i < rest.length; i += 2) byLang.set(SECTION[rest[i]!.toLowerCase()]!, rest[i + 1]!.trim());
  return { intro: intro.trim(), byLang };
}

/** Idiomas con apartado propio; vacío si el texto es el mismo para todos. */
export const releaseLangs = (body: string): Lang[] => LANGS.filter((l) => sections(body).byLang.has(l));

/** Lo común (antes del primer apartado) y el apartado de `lang`; si falta, el inglés o el primero que haya. */
export function releaseText(body: string, lang: Lang): string {
  const { intro, byLang } = sections(body);
  const own = byLang.get(lang) ?? byLang.get('en') ?? [...byLang.values()][0] ?? '';
  return [intro, own].filter(Boolean).join('\n\n');
}

export type Inline = { text: string; bold?: true; code?: true; href?: string };
export type Block = { type: 'heading' | 'paragraph'; content: Inline[] } | { type: 'list'; ordered: boolean; items: Inline[][] };

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|(https:\/\/[^\s<>)]*[^\s<>).,;:!?])/g;

function inline(text: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    const [all, bold, code, label, href, url] = m;
    if (bold) out.push(...inline(bold).map((i): Inline => ({ ...i, bold: true })));
    else if (code) out.push({ text: code, code: true });
    else out.push({ text: label ?? url!, href: href ?? url! });
    at = m.index + all.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** Títulos, listas (sin anidar), párrafos, negrita, código y enlaces https. Lo demás queda como texto. */
export function parseMarkdown(text: string): Block[] {
  const blocks: ({ type: 'heading' | 'paragraph'; text: string } | { type: 'list'; ordered: boolean; items: string[] })[] = [];
  let open = false;
  for (const line of text.replace(/<!--[^]*?-->/g, '').split(/\r?\n/)) {
    const s = line.trim();
    const last = blocks.at(-1);
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(s);
    const item = /^([-*+]|\d+[.)])\s+(.+)$/.exec(s);
    if (heading) blocks.push({ type: 'heading', text: heading[1]! });
    else if (item) {
      const ordered = /\d/.test(item[1]!);
      if (last?.type === 'list' && last.ordered === ordered) last.items.push(item[2]!);
      else blocks.push({ type: 'list', ordered, items: [item[2]!] });
    } else if (s && open && last?.type === 'list') last.items[last.items.length - 1] += ` ${s}`;
    else if (s && open && last?.type === 'paragraph') last.text += `\n${s}`;
    else if (s) blocks.push({ type: 'paragraph', text: s });
    open = s !== '' && !heading;
  }
  return blocks.map((b) => (b.type === 'list' ? { ...b, items: b.items.map(inline) } : { type: b.type, content: inline(b.text) }));
}
