// Tras compilar: todo texto de las páginas y de tr() está en algún diccionario, sin traducciones contradictorias ni sobrantes.
import { globSync, readFileSync } from 'node:fs';
import { LANGS, REPORT_REASONS, type Texts } from '@colegas/shared';
import { texts as core } from '../src/core/i18n.ts';
import { texts as meetups } from '../src/modules/meetups/i18n.ts';
import { texts as pots } from '../src/modules/pots/i18n.ts';
import { texts as subs } from '../src/modules/subs/i18n.ts';

const root = new URL('..', import.meta.url).pathname;
// La portada (/es, /gl, /en) lleva sus textos en src/landing/texts.ts.
const read = (pattern: string) => globSync(pattern, { cwd: root, exclude: LANGS.map((l) => `dist/${l}.html`) }).map((f) => readFileSync(root + f, 'utf8'));
const dictionaries: Texts[] = [core, subs, pots, meetups];
/** Iguales en los tres idiomas o traducidos por un script. */
const NEUTRAL = new Set(['Colegas', 'Galego', 'Español', 'English', 'support@colegasapp.com', ...Object.values(REPORT_REASONS).map((r) => r('gl'))]);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#38': '&', '#34': '"' };
const clean = (s: string) => s.replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e] ?? m).replace(/\s+/g, ' ').trim();
const inPages = new Set<string>();
for (const html of read('dist/**/*.html')) {
  const body = html.replace(/<!--[^]*?-->|<script[^]*?<\/script>|<(article)[^>]* data-lang=[^]*?<\/article>|<p[^>]* data-lang-picker[^]*?<\/p>/g, '');
  for (const [, text] of body.matchAll(/>([^<]+)</g)) for (const part of /· Colegas$/.test(text!) ? text!.split(' · ') : [text!]) inPages.add(clean(part));
  for (const [, value] of body.matchAll(/ (?:aria-label|placeholder|title|alt)="([^"]*)"/g)) inPages.add(clean(value!));
}
const words = [...inPages].filter((s) => /\p{L}{2}/u.test(s) && !NEUTRAL.has(s));
const source = read('src/**/*.ts').join('\n');

const errors = [
  ...words.filter((s) => !dictionaries.some((d) => Object.hasOwn(d, s))).map((s) => `sin traducir: ${s}`),
  ...words.filter((s) => new Set(dictionaries.flatMap((d) => (Object.hasOwn(d, s) ? [d[s]!.join('|')] : []))).size > 1).map((s) => `traducciones distintas: ${s}`),
  ...dictionaries.flatMap((d) => Object.keys(d)).filter((k) => !inPages.has(k) && !source.includes(`tr('${k.replaceAll("'", "\\'")}'`)).map((k) => `sin usar: ${k}`),
];
if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`i18n: ${words.length} textos de las páginas traducidos`);
