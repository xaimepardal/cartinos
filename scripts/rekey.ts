// Migración única al renombrar a Colegas: recifra los datos de D1 de las subclaves HKDF `cartinos/…` a `colegas/…`
// (mismo COLEGAS_SECRET). Los enlaces y las VPN siguen valiendo; el PIN de registro (solo HMAC) se borra y el admin
// lo vuelve a fijar en Ajustes. Idempotente: lo que ya está con las subclaves nuevas se deja igual. Borrar tras usarlo.
//   COLEGAS_SECRET=… node scripts/rekey.ts (--remote | --local)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decryptText, deriveKeys, encryptText, keyLookup, parseSecret, toHex } from '../apps/api/src/crypto.ts';

const where = process.argv[2];
if (where !== '--remote' && where !== '--local') {
  console.error('Uso: COLEGAS_SECRET=… node scripts/rekey.ts (--remote | --local)');
  process.exit(2);
}
const wrangler = (args: string[]) =>
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'colegas-app', where, '--config', 'apps/api/wrangler.jsonc', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const query = (sql: string) =>
  (JSON.parse(wrangler(['--json', '--command', sql])) as { results: Record<string, string | null>[] }[]).flatMap((r) => r.results);

const secret = parseSecret(process.env.COLEGAS_SECRET);
const oldKeys = await deriveKeys(secret, 'cartinos');
const keys = await deriveKeys(secret);
const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));

/** null si ya está con las subclaves nuevas. Falla si no descifra con ninguna (secreto distinto). */
async function recrypt(oldKey: CryptoKey, newKey: CryptoKey, hex: string): Promise<{ plain: string; blob: string } | null> {
  try {
    const plain = await decryptText(oldKey, bytes(hex));
    return { plain, blob: `X'${toHex(await encryptText(newKey, plain))}'` };
  } catch {
    await decryptText(newKey, bytes(hex));
    return null;
  }
}

const sql: string[] = [];
let users = 0;
let vpns = 0;
for (const u of query('SELECT id, hex(access_key_enc) AS enc FROM users')) {
  const r = await recrypt(oldKeys.enc, keys.enc, u.enc!);
  if (!r) continue;
  sql.push(`UPDATE users SET access_key_lookup = '${await keyLookup(keys, r.plain)}', access_key_enc = ${r.blob} WHERE id = ${u.id};`);
  users++;
}
for (const v of query('SELECT user_id, hex(config_enc) AS config, hex(extras_enc) AS extras FROM vpn_configs')) {
  const sets: string[] = [];
  for (const col of ['config', 'extras'] as const) {
    const r = v[col] ? await recrypt(oldKeys.vpn, keys.vpn, v[col]) : null;
    if (r) sets.push(`${col}_enc = ${r.blob}`);
  }
  if (!sets.length) continue;
  sql.push(`UPDATE vpn_configs SET ${sets.join(', ')} WHERE user_id = ${v.user_id};`);
  vpns++;
}
const [pin] = query("SELECT value FROM settings WHERE key = 'registration_pin'");
if (users || vpns) sql.push("DELETE FROM settings WHERE key = 'registration_pin';");

if (sql.length) {
  const file = join(mkdtempSync(join(tmpdir(), 'rekey-')), 'rekey.sql');
  writeFileSync(file, sql.join('\n'));
  wrangler(['--file', file, '--yes']);
}
console.log(`Recifrados: ${users} enlaces, ${vpns} VPN.${pin && (users || vpns) ? ' PIN de registro borrado: fíjalo de nuevo en Ajustes.' : ''}`);
