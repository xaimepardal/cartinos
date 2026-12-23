// Tras compilar: lo que solo se ve en dist, porque Astro.url.pathname no es el mismo que en dev.
import { globSync, readFileSync } from 'node:fs';
import { LANGS } from '@colegas/shared';

const dist = new URL('../dist/', import.meta.url).pathname;
const read = (page: string) => readFileSync(`${dist}${page}.html`, 'utf8');
const errors: string[] = [];
const check = (ok: boolean, message: string) => void (ok || errors.push(message));

/** Portada, inicio y páginas legales; el resto lleva noindex. */
const PUBLIC = new Set<string>([...LANGS, 'index', 'condicions', 'privacidade', 'eliminar-conta']);
for (const file of globSync('**/*.html', { cwd: dist })) {
  const page = file.replace(/\.html$/, '');
  check(read(page).includes('content="noindex"') !== PUBLIC.has(page), `${page}: noindex incorrecto`);
}
for (const page of ['index', ...LANGS]) {
  for (const tag of ['name="description"', 'property="og:title"', 'property="og:image"']) check(read(page).includes(tag), `${page}: falta ${tag}`);
}
for (const [page, type] of [['index', 'WebSite'], ...LANGS.map((l) => [l, 'WebApplication'] as const)] as const) {
  const json = /<script type="application\/ld\+json">([^]*?)<\/script>/.exec(read(page))?.[1];
  check(json !== undefined && JSON.parse(json)['@type'] === type, `${page}: falta el JSON-LD ${type}`);
}
for (const [page, href] of [['index', '/'], ['product/edit', '/'], ['quedadas', '/quedadas'], ['botes', '/botes']] as const) {
  const current = [...read(page).matchAll(/<a class="app-nav__link" href="([^"]*)" aria-current="page"/g)].map((m) => m[1]);
  if (read(page).includes('app-nav__link')) check(current.join() === href, `${page}: sección activa «${current.join()}» en lugar de «${href}»`);
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('páginas: buscadores, vista previa y sección activa correctos');
