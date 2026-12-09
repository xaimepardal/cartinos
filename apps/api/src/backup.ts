import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import type { Db } from './db.ts';

const KEEP = 7;
const DAY_MS = 24 * 3600 * 1000;

export async function backupNow(db: Db, dir: string, now: Date = new Date()): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `cartinos-${now.toISOString().replace(/[:.]/g, '-')}.db`);
  await backup(db, file);
  const old = readdirSync(dir).filter((f) => /^cartinos-.*\.db$/.test(f)).sort().slice(0, -KEEP);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return file;
}

/** Copia diaria con rotación. Devuelve la función para pararla. */
export function scheduleBackups(db: Db, dir: string): () => void {
  const timer = setInterval(() => {
    backupNow(db, dir).catch((err) => console.error('backup fallido:', err));
  }, DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
