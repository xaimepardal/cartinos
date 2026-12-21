// CLI de administración (vía `wrangler d1 execute`). Uso:
//   COLEGAS_SECRET=… npm run admin -- reset-key <username> --url https://colegas-app.<sub>.workers.dev
//   COLEGAS_SECRET=… npm run admin -- reset-key <username> --local [--url http://localhost:8787]
//     Genera una clave nueva, cierra todas las sesiones del usuario e imprime su enlace.
//   npm run admin -- make-admin <username> [--local]   Da el rol de admin.
//   npm run admin -- disable <username> [--local]      Desactiva, cierra sus sesiones y borra sus suscripciones push (no si es el último admin activo).
//   npm run admin -- enable <username> [--local]       Reactiva.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { normalizeUsername, validateUsername } from '@colegas/shared';
import { accessLink, deriveKeys, newAccessKey, parseSecret, toHex } from '../apps/api/src/crypto.ts';

const USAGE = `Uso:
  npm run admin -- reset-key <username> (--url https://colegas-app.<sub>.workers.dev | --local [--url …])
  npm run admin -- make-admin|disable|enable <username> [--local]`;
const COMMANDS = ['reset-key', 'make-admin', 'disable', 'enable'];

const { values, positionals } = parseArgs({ allowPositionals: true, options: { url: { type: 'string' }, local: { type: 'boolean', default: false } } });
const [command, rawUsername] = positionals;
if (!command || !COMMANDS.includes(command) || !rawUsername || validateUsername(rawUsername) || (command === 'reset-key' && !values.url && !values.local)) {
  console.error(USAGE);
  process.exit(2);
}
// Validado contra ^[a-z0-9_.-]{3,24}$: se puede poner como literal SQL sin escapes.
const username = normalizeUsername(rawUsername);

function d1(sql: string): Record<string, unknown>[] {
  const out = execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', 'colegas-app', values.local ? '--local' : '--remote', '--config', 'apps/api/wrangler.jsonc', '--json', '--command', sql],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
  return (JSON.parse(out) as { results: Record<string, unknown>[] }[]).flatMap((r) => r.results);
}

const [user] = d1(`SELECT id, is_admin, disabled_at FROM users WHERE username = '${username}'`);
if (!user) {
  console.error(`No existe el usuario "${username}".`);
  process.exit(1);
}
const id = Number(user.id);

if (command === 'make-admin') {
  d1(`UPDATE users SET is_admin = 1 WHERE id = ${id}`);
  console.log(`${username} es admin${user.disabled_at ? ' (pero está desactivado: npm run admin -- enable)' : ''}.`);
} else if (command === 'enable') {
  d1(`UPDATE users SET disabled_at = NULL WHERE id = ${id}`);
  console.log(`${username} reactivado.`);
} else if (command === 'disable') {
  // Misma regla que la API: debe quedar al menos un admin activo.
  const [changed] = d1(
    `UPDATE users SET disabled_at = coalesce(disabled_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ${id} AND (is_admin = 0 OR ` +
    `EXISTS (SELECT 1 FROM users o WHERE o.id != ${id} AND o.is_admin = 1 AND o.disabled_at IS NULL)) RETURNING id; ` +
    `DELETE FROM sessions WHERE user_id = ${id} AND EXISTS (SELECT 1 FROM users WHERE id = ${id} AND disabled_at IS NOT NULL); ` +
    `DELETE FROM push_subscriptions WHERE user_id = ${id} AND EXISTS (SELECT 1 FROM users WHERE id = ${id} AND disabled_at IS NOT NULL);`,
  );
  if (!changed) {
    console.error(`${username} es el último admin activo: no se desactiva.`);
    process.exit(1);
  }
  console.log(`${username} desactivado, sin sesiones ni suscripciones push.`);
} else {
  let secret;
  try {
    secret = parseSecret(process.env.COLEGAS_SECRET);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
  const key = await newAccessKey(await deriveKeys(secret));
  // También cierra todas sus sesiones: el enlace anterior pudo filtrarse.
  d1(
    `UPDATE users SET access_key_lookup = '${key.lookup}', access_key_enc = X'${toHex(key.enc)}' WHERE id = ${id}; ` +
    `DELETE FROM sessions WHERE user_id = ${id};`,
  );
  console.log(accessLink(values.url ?? 'http://localhost:8787', key.key));
}
