// Auditoría H8: memoria y CPU al restaurar una copia muy comprimible. Genera una copia válida de ~`chars` caracteres
// (gzip de < 1 MB) y la pasa por parseBackup + restoreStatements, como haría POST /api/admin/backups/restore-upload.
//   node --expose-gc scripts/security/backup-bomb.ts [millones de caracteres, por defecto 63]
// Antes de la corrección (tope 64 M): +219 MB de heap y ~1,2 s de CPU (el isolate de Workers tiene 128 MB).
// Ahora (tope MAX_JSON_CHARS = 8 M): se corta con 413 al descomprimir; por debajo del tope, la memoria queda acotada.
import { gzip, MAX_JSON_CHARS, parseBackup, restoreStatements } from '../../apps/api/src/core/backup.ts';
import { createRegistry } from '../../apps/api/src/modules.ts';

const target = Number(process.argv[2] ?? 63) * 1e6;
const row = (i: number) => ({ id: i, user_id: 1, kind: 'billing_due', title: 'x'.repeat(40), body: 'y'.repeat(40), url: '/', created_at: '2026-01-01T00:00:00Z', read_at: null, pushed_at: null });
const rows = Array.from({ length: Math.round(target / 226) }, (_, i) => row(i + 1));
const file = { format: 'colegas-backup', version: 1, migration: '0005', createdAt: 'x', tables: { users: [], settings: [], products: [], shares: [], charges: [], push_subscriptions: [], notifications: rows } };
const json = JSON.stringify(file);
const gz = await gzip(json);
console.log(`JSON ${(json.length / 1e6).toFixed(1)} M caracteres; gzip ${(gz.length / 1e6).toFixed(2)} MB; tope ${(MAX_JSON_CHARS / 1e6).toFixed(1)} M`);
(globalThis as { gc?: () => void }).gc?.();
const before = process.memoryUsage().heapUsed;
const t0 = performance.now();
try {
  const f = await parseBackup(gz, createRegistry());
  const stmts = restoreStatements({ prepare: () => ({ bind: () => ({}) }) } as never, createRegistry(), f);
  console.log(`aceptada: ${stmts.length} sentencias`);
} catch (err) {
  console.log(`rechazada: ${(err as { status?: number }).status ?? ''} ${(err as Error).message}`);
}
console.log(`CPU ~${Math.round(performance.now() - t0)} ms · heap +${Math.round((process.memoryUsage().heapUsed - before) / 1e6)} MB`);
