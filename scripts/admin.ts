// CLI de administración (vía `wrangler d1 execute`). Uso:
//   npm run admin -- set-email <username> <email> [--local]
//     Pone el email con el que entra (cuentas sin email o que perdieron el suyo), cierra sus sesiones y borra sus passkeys.
//   npm run admin -- make-admin <username> [--local]   Da el rol de admin.
//   npm run admin -- disable <username> [--local]      Desactiva, cierra sus sesiones y borra sus suscripciones push (no si es el último admin activo).
//   npm run admin -- enable <username> [--local]       Reactiva.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { normalizeEmail, normalizeUsername, validateEmail, validateUsername } from '@colegas/shared';

const USAGE = `Uso:
  npm run admin -- set-email <username> <email> [--local]
  npm run admin -- make-admin|disable|enable <username> [--local]`;
const COMMANDS = ['set-email', 'make-admin', 'disable', 'enable'];

const { values, positionals } = parseArgs({ allowPositionals: true, options: { local: { type: 'boolean', default: false } } });
const [command, rawUsername, rawEmail] = positionals;
if (!command || !COMMANDS.includes(command) || !rawUsername || validateUsername(rawUsername) || (command === 'set-email' && validateEmail(rawEmail))) {
  console.error(USAGE);
  process.exit(2);
}
// Validado contra ^[a-z0-9_.-]{3,24}$: se puede poner como literal SQL sin escapes.
const username = normalizeUsername(rawUsername);

function d1(sql: string): Record<string, unknown>[] {
  const out = execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', 'colegas-app-eu', values.local ? '--local' : '--remote', '--config', 'apps/api/wrangler.jsonc', '--json', '--command', sql],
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
  // Comillas dobladas: validateEmail admite apóstrofos.
  const email = normalizeEmail(rawEmail!).replaceAll("'", "''");
  const [taken] = d1(`SELECT username FROM users WHERE email = '${email}' AND id != ${id}`);
  if (taken) {
    console.error(`Ese email ya es de ${taken.username}.`);
    process.exit(1);
  }
  d1(`UPDATE users SET email = '${email}' WHERE id = ${id}; DELETE FROM sessions WHERE user_id = ${id}; DELETE FROM passkeys WHERE user_id = ${id};`);
  console.log(`${username} ya puede entrar con ese email.`);
}
