// Compila src/sw/sw.ts → public/sw.js quitando los tipos (sin dependencias: node:module, Node ≥ 22.13).
// El typecheck lo hace `tsc -p apps/web`; aquí solo se borran anotaciones.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const src = new URL('../src/sw/sw.ts', import.meta.url);
const out = new URL('../public/sw.js', import.meta.url);

const code = stripTypeScriptTypes(readFileSync(src, 'utf8'), { mode: 'strip' })
  // Los `import type` quedan como espacios en blanco; un `export {}` residual rompería el script clásico.
  .replace(/^\s*export\s*\{\s*\};?\s*$/m, '');
if (/^\s*(import|export)\s/m.test(code)) throw new Error('sw.ts solo puede importar tipos: el SW es un script clásico.');

mkdirSync(new URL('.', out), { recursive: true });
writeFileSync(out, `// Generado desde src/sw/sw.ts por scripts/build-sw.ts. No editar.\n${code}`);
console.log('sw.js generado');
