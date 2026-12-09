// CLI de administración: node apps/api/src/admin.ts reset-key <username>
import { accessLink, deriveKeys, newAccessKey, parseSecret } from './crypto.ts';
import { get, openDb, run, tx } from './db.ts';

const [command, username] = process.argv.slice(2);

if (command !== 'reset-key' || !username) {
  console.error('Uso: node apps/api/src/admin.ts reset-key <username>');
  process.exit(2);
}

const keys = deriveKeys(parseSecret(process.env.CARTINOS_SECRET));
const db = openDb(process.env.DATABASE_PATH ?? './data/cartinos.db');
const user = get<{ id: number }>(db, 'SELECT id FROM users WHERE username = ?', username.trim());
if (!user) {
  console.error(`No existe el usuario "${username}".`);
  process.exit(1);
}
const key = newAccessKey(keys);
// También cierra todas sus sesiones: el enlace anterior pudo filtrarse.
tx(db, () => {
  run(db, 'UPDATE users SET access_key_lookup = ?, access_key_enc = ? WHERE id = ?', key.lookup, key.enc, user.id);
  run(db, 'DELETE FROM sessions WHERE user_id = ?', user.id);
});
db.close();
console.log(accessLink(process.env.PUBLIC_URL ?? 'http://localhost:4321', key.key));
