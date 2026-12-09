// CLI de administración. Uso:
//   CARTINOS_SECRET=… npm run admin -- reset-key <username> --url https://cartinos.<sub>.workers.dev
//   CARTINOS_SECRET=… npm run admin -- reset-key <username> --local [--url http://localhost:8787]
// Genera una clave nueva, cierra todas las sesiones del usuario e imprime su enlace.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { normalizeUsername, validateUsername } from '@cartinos/shared';
import { accessLink, deriveKeys, newAccessKey, parseSecret, toHex } from '../apps/api/src/crypto.ts';

const USAGE = 'Uso: npm run admin -- reset-key <username> (--url https://cartinos.<sub>.workers.dev | --local [--url …])';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { url: { type: 'string' }, local: { type: 'boolean', default: false } } });
const [command, rawUsername] = positionals;
if (command !== 'reset-key' || !rawUsername || validateUsername(rawUsername) || (!values.url && !values.local)) {
  console.error(USAGE);
  process.exit(2);
}
const url = values.url ?? 'http://localhost:8787';
// Validado contra ^[a-z0-9_.-]{3,24}$: se puede poner como literal SQL sin escapes.
const username = normalizeUsername(rawUsername);

function d1(sql: string): Record<string, unknown>[] {
  const out = execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', 'cartinos', values.local ? '--local' : '--remote', '--config', 'apps/api/wrangler.jsonc', '--json', '--command', sql],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
  return (JSON.parse(out) as { results: Record<string, unknown>[] }[]).flatMap((r) => r.results);
}

let secret;
try {
  secret = parseSecret(process.env.CARTINOS_SECRET);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const [user] = d1(`SELECT id FROM users WHERE username = '${username}'`);
if (!user) {
  console.error(`No existe el usuario "${username}".`);
  process.exit(1);
}
const id = Number(user.id);
const key = await newAccessKey(await deriveKeys(secret));
// También cierra todas sus sesiones: el enlace anterior pudo filtrarse.
d1(
  `UPDATE users SET access_key_lookup = '${key.lookup}', access_key_enc = X'${toHex(key.enc)}' WHERE id = ${id}; ` +
  `DELETE FROM sessions WHERE user_id = ${id};`,
);
console.log(accessLink(url, key.key));
