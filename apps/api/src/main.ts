import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { createApp } from './app.ts';
import { scheduleBackups } from './backup.ts';
import { parseSecret } from './crypto.ts';
import { openDb } from './db.ts';

const env = process.env;
const port = Number(env.PORT ?? 3000);
const dbPath = env.DATABASE_PATH ?? './data/cartinos.db';
const staticDir = env.STATIC_DIR ?? resolve(import.meta.dirname, '../../web/dist');

let secret: Buffer;
try {
  secret = parseSecret(env.CARTINOS_SECRET);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const db = openDb(dbPath);
const server = createServer(
  createApp({ db, secret, publicUrl: env.PUBLIC_URL, staticDir, trustProxy: env.TRUST_PROXY === '1' }),
);
const stopBackups = dbPath !== ':memory:' && env.BACKUP !== 'off' ? scheduleBackups(db, join(dirname(resolve(dbPath)), 'backups')) : () => {};

server.listen(port, () => console.log(`cartiños escuchando en :${port}`));

function shutdown(): void {
  stopBackups();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
