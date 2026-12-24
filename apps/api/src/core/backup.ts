// Copias de seguridad en Workers KV (regla 22). Un valor por copia: JSON gzip con todas las tablas salvo `sessions`,
// lo efímero (notBackedUp, EPHEMERAL_SETTINGS) y sin imágenes (avatares y productos): son lo que más CPU cuesta y el plan gratuito da 10 ms por invocación.
// Al restaurar se conservan las imágenes actuales de los usuarios y productos que sigan existiendo (mismo id).
// Los metadatos de KV (BackupMeta) permiten listar sin leer los valores.
import { type Text, TIME_ZONE, type BackupInfo, type BackupKind } from '@colegas/shared';
import { closeAccounts, deletedKeys, eraseAccounts, userKey } from './account.ts';
import { AI_OFF_KEY } from './ai.ts';
import { ADMIN_MAIL_KEY } from './admin-mail.ts';
import { all, first, stmt, type Db, type Stmt } from './d1.ts';
import { HttpError } from './http.ts';
import type { ModuleEnv, Registry, TableSpec } from './module.ts';
import { isAppPath } from './notify.ts';
import { msg } from './i18n.ts';

/** Subconjunto de KVNamespace que se usa (worker.ts: KVNamespace lo cumple; tests: test-helpers.ts). */
export interface Kv {
  get(key: string, type: 'arrayBuffer'): Promise<ArrayBuffer | null>;
  put(key: string, value: Uint8Array, options?: { metadata?: unknown; expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list<M = unknown>(options?: { prefix?: string; cursor?: string }): Promise<{
    keys: { name: string; metadata?: M }[];
    list_complete: boolean;
    cursor?: string;
  }>;
}

export const BACKUP_FORMAT = 'colegas-backup';
export const BACKUP_VERSION = 1;
/** Ajustes que no van en la copia ni se tocan al restaurar. */
export const EPHEMERAL_SETTINGS = ['backups_indexed', ADMIN_MAIL_KEY, AI_OFF_KEY] as const;
const EPHEMERAL_SQL = EPHEMERAL_SETTINGS.map((k) => `'${k}'`).join(', ');
const CORE_EPHEMERAL = ['sessions', 'login_codes', 'passkey_challenges', 'usage_events', 'usage_days', 'activity_events', 'ai_usage', 'invite_links'];
export const notBackedUp = (modules: Registry): string[] => [...modules.list.flatMap((m) => m.ephemeral ?? []), ...CORE_EPHEMERAL];
/** Ni van en la copia ni se tocan al restaurar: el índice de copias y los totales de uso, que no son de nadie y crecen siempre (regla 41). */
export const BACKUP_METADATA_TABLES = ['backups', 'usage_totals'] as const;
export const RETENTION: Record<BackupKind, number> = { auto: 14, 'pre-restore': 5, manual: 30 };
/** /privacidade promete 30 días como máximo. El cron pasa una vez al día: a partir de 29 no llegarían al siguiente pase. */
export const BACKUP_MAX_AGE_MS = 29 * 24 * 3600 * 1000;
export const AUTO_BACKUP_HOUR = 3;
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/**
 * Tope al descomprimir. El isolate tiene 128 MB y el JSON se tiene en memoria varias veces (texto, objeto, trozos para
 * D1 y la copia previa): con 64 M caracteres una copia de < 1 MB comprimida agotaba la memoria (auditoría H8).
 */
export const MAX_JSON_CHARS = 8 * 1024 * 1024;
/** D1 admite como mucho 2 MB por parámetro: trozos de JSON de 600 000 caracteres (≤ 1,8 MB aunque todo fuera de 3 bytes). */
const CHUNK_CHARS = 600_000;
const PREFIX = 'backup:';

/** Tablas en orden de inserción (padres antes que hijos); se borran en orden inverso. Columnas BLOB aparte. */
const CORE_TABLES: TableSpec[] = [
  { name: 'users', cols: ['id', 'username', 'handle', 'created_at', 'is_admin', 'disabled_at', 'email', 'deleted_at', 'hidden', 'terms_version', 'terms_accepted_at', 'locale', 'locale_seen', 'usage_off', 'release_seen'] },
  { name: 'passkeys', cols: ['id', 'user_id', 'credential_id', 'public_key', 'alg', 'name', 'created_at', 'last_used_at'], blobs: ['public_key'], since: '0013' },
  { name: 'settings', cols: ['key', 'value'], where: `key NOT IN (${EPHEMERAL_SQL})` },
  { name: 'push_subscriptions', cols: ['id', 'user_id', 'endpoint', 'p256dh', 'auth', 'created_at'] },
  { name: 'notifications', cols: ['id', 'user_id', 'kind', 'title', 'body', 'url', 'created_at', 'read_at', 'pushed_at'] },
  { name: 'notification_mutes', cols: ['user_id', 'topic'], order: 'user_id, topic', since: '0021' },
  // Regla 35.
  { name: 'invitations', cols: ['id', 'user_id', 'invited_by', 'kind', 'target_id', 'data', 'created_at'], since: '0014' },
  // Regla 37.
  { name: 'blocks', cols: ['blocker_id', 'blocked_id', 'created_at'], order: 'blocker_id, blocked_id', since: '0016' },
  {
    name: 'reports',
    cols: ['id', 'reporter_id', 'type', 'target_id', 'author_id', 'label', 'reason', 'details', 'created_at', 'resolved_at', 'resolved_by', 'outcome'],
    since: '0016',
  },
];
export const backupTables = (modules: Registry): TableSpec[] => [...CORE_TABLES, ...modules.tables];

type Row = Record<string, unknown>;
export type BackupFile = { format: string; version: number; migration: string; createdAt: string; tables: Record<string, Row[]> };
type BackupMeta = Omit<BackupInfo, 'id'>;

export const backupsUnavailable = () => new HttpError(503, 'backups_unavailable', msg('Non hai almacenamento de copias (binding BACKUPS).'));
export const backupNotFound = () => new HttpError(404, 'not_found', msg('Copia non atopada.'));
const incompatible = (why: Text) => new HttpError(400, 'incompatible_backup', msg('Copia non compatible: {why}.', { why }));

// ---- base64 <-> hex (D1 devuelve hex() como texto y unhex() lo inserta: sin arrays de números enormes) ----
// Bucles sobre Uint8Array y un único TextDecoder: es lo que más CPU gasta con imágenes (límite de 10 ms del plan gratuito).

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_CODE = Uint8Array.from(B64, (c) => c.charCodeAt(0));
const HEX_CODE = Uint8Array.from('0123456789ABCDEF', (c) => c.charCodeAt(0));
const B64_VAL = new Int16Array(256).fill(-1);
for (let i = 0; i < 64; i++) B64_VAL[B64.charCodeAt(i)] = i;
const HEX_VAL = new Int16Array(256).fill(-1);
for (let i = 0; i < 16; i++) HEX_VAL['0123456789abcdef'.charCodeAt(i)] = HEX_VAL['0123456789ABCDEF'.charCodeAt(i)] = i;
const ascii = new TextDecoder();

export function hexToBase64(hex: string): string {
  const n = hex.length >> 1;
  const bytes = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 2) bytes[i] = (HEX_VAL[hex.charCodeAt(j)]! << 4) | HEX_VAL[hex.charCodeAt(j + 1)]!;
  const out = new Uint8Array(Math.ceil(n / 3) * 4);
  let o = 0;
  let i = 0;
  for (; i + 2 < n; i += 3) {
    const v = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out[o++] = B64_CODE[v >> 18]!;
    out[o++] = B64_CODE[(v >> 12) & 63]!;
    out[o++] = B64_CODE[(v >> 6) & 63]!;
    out[o++] = B64_CODE[v & 63]!;
  }
  if (i < n) {
    const v = (bytes[i]! << 16) | (i + 1 < n ? bytes[i + 1]! << 8 : 0);
    out[o++] = B64_CODE[v >> 18]!;
    out[o++] = B64_CODE[(v >> 12) & 63]!;
    out[o++] = i + 1 < n ? B64_CODE[(v >> 6) & 63]! : 61;
    out[o++] = 61;
  }
  return ascii.decode(out);
}

/** Base64 (estándar, con o sin relleno) → hex; null si no es base64 válido. */
export function base64ToHex(b64: string): string | null {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  if (len % 4 === 1) return null;
  const n = Math.floor((len * 3) / 4);
  const out = new Uint8Array(n * 2);
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const v = B64_VAL[b64.charCodeAt(i) & 255]!;
    if (v < 0 || b64.charCodeAt(i) > 255) return null;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      const byte = (acc >> bits) & 255;
      out[o++] = HEX_CODE[byte >> 4]!;
      out[o++] = HEX_CODE[byte & 15]!;
    }
  }
  return ascii.decode(out);
}

// ---- gzip ----

export async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(data: Uint8Array): Promise<string> {
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += value;
    if (text.length > MAX_JSON_CHARS) {
      await reader.cancel();
      throw new HttpError(413, 'body_too_large', msg('A copia descomprimida é demasiado grande.'));
    }
  }
}

// ---- Volcado y restauración ----

const selectSql = (t: TableSpec) =>
  `SELECT ${t.cols.map((c) => (t.blobs?.includes(c) ? `CASE WHEN ${c} IS NULL THEN NULL ELSE hex(${c}) END AS ${c}` : c)).join(', ')}
   FROM ${t.name}${t.where ? ` WHERE ${t.where}` : ''} ORDER BY ${t.order ?? t.cols[0]}`;

/** Todas las tablas en un único batch de lectura (una consulta). */
export async function dump({ db, now, modules }: ModuleEnv): Promise<{ file: BackupFile; rows: number }> {
  const specs = backupTables(modules);
  const results = await db.batch(specs.map((t) => stmt(db, selectSql(t))));
  const tables: Record<string, Row[]> = {};
  let rows = 0;
  specs.forEach((t, i) => {
    const list = results[i]!.results;
    for (const r of list) for (const c of t.blobs ?? []) if (typeof r[c] === 'string') r[c] = hexToBase64(r[c] as string);
    tables[t.name] = list;
    rows += list.length;
  });
  return { file: { format: BACKUP_FORMAT, version: BACKUP_VERSION, migration: modules.schema.SCHEMA_MIGRATION, createdAt: now().toISOString(), tables }, rows };
}

/** Descomprime y valida una copia. 400 si no es una copia de este esquema. */
export async function parseBackup(data: Uint8Array, modules: Registry): Promise<BackupFile> {
  let value: unknown;
  try {
    value = JSON.parse(await gunzip(data));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'invalid_backup', msg('O ficheiro non é unha copia .json.gz válida.'));
  }
  const f = value as Partial<BackupFile> | null;
  if (typeof f !== 'object' || f === null || f.format !== BACKUP_FORMAT) throw incompatible(msg('formato descoñecido'));
  if (f.version !== BACKUP_VERSION) throw incompatible(msg('versión {version}', { version: String(f.version) }));
  const { migration } = f;
  const { schema } = modules;
  if (!schema.isCompatible(migration)) throw incompatible(msg('esquema {found}, agardábase {expected}', { found: String(migration), expected: schema.SCHEMA_MIGRATION }));
  const tables = f.tables;
  if (typeof tables !== 'object' || tables === null) throw incompatible(msg('sen táboas'));
  schema.dropOldTables(migration, tables);
  const specs = backupTables(modules);
  const known = new Set(specs.map((t) => t.name));
  for (const name of Object.keys(tables)) if (!known.has(name)) throw incompatible(msg('táboa descoñecida {name}', { name }));
  for (const t of specs) {
    if (t.since && migration < t.since) {
      const rows = tables[t.name];
      if (Array.isArray(rows) && rows.length > 0) throw incompatible(msg('táboa {name} ({since}) nunha copia {migration}', { name: t.name, since: t.since, migration }));
      tables[t.name] = [];
    }
    const rows = tables[t.name];
    if (!Array.isArray(rows) || !rows.every((r) => typeof r === 'object' && r !== null && !Array.isArray(r))) throw incompatible(msg('táboa {name}', { name: t.name }));
  }
  schema.upgradeBackup(migration, tables);
  tables.settings = tables.settings!.filter((r) => !(EPHEMERAL_SETTINGS as readonly unknown[]).includes(r.key));
  // H7: la url de un aviso acaba en un enlace y en el clic de la notificación: solo rutas internas.
  if (!tables.notifications!.every((n) => isAppPath(n.url))) {
    throw new HttpError(400, 'invalid_backup', msg('A copia ten avisos cunha url que non é unha ruta da app.'));
  }
  return f as BackupFile;
}

/**
 * Sentencias de la restauración, para un único batch: cierra todas las sesiones, vacía las tablas (hijos primero)
 * e inserta las filas por tabla con json_each, en trozos que respetan el límite de tamaño de parámetro de D1.
 * Las tablas usan INTEGER PRIMARY KEY sin AUTOINCREMENT: no hay sqlite_sequence que ajustar.
 */
/** Columnas de imagen que no van en la copia y se conservan al restaurar (los avatares en R2 solo tienen la versión). */
const imagesOf = (modules: Registry) => [
  { table: 'users', cols: ['avatar', 'avatar_mime', 'avatar_updated_at', 'avatar_bytes'] },
  ...modules.list.flatMap((m) => m.images ?? []).map((i) => ({ table: i.table, cols: [i.data, i.mime, i.at] })),
];
const KEEP = '_restore_images';
const keepCols = (i: { cols: string[] }) => ['data', 'mime', 'at', 'bytes'].slice(0, i.cols.length).join(', ');
/**
 * Las credenciales actuales (email y passkeys) y el registro de uso desactivado (regla 41) mandan sobre las de la copia: así una copia antigua ni deja fuera a nadie ni
 * revive un acceso retirado. `created_at` evita dárselas a otra persona si la copia es de otra BD.
 */
const ACCOUNTS = '_restore_accounts';
const PASSKEYS = '_restore_passkeys';
const SAME_USER = `SELECT u.id FROM users u JOIN ${ACCOUNTS} k ON k.id = u.id AND k.created_at = u.created_at`;
const keepAccounts = (db: Db): Stmt[] => [
  ...[ACCOUNTS, PASSKEYS].map((t) => stmt(db, `DROP TABLE IF EXISTS ${t}`)),
  stmt(db, `CREATE TABLE ${ACCOUNTS} AS SELECT id, created_at, handle, email, usage_off FROM users`),
  stmt(db, `CREATE TABLE ${PASSKEYS} AS SELECT * FROM passkeys`),
];
const restoreAccounts = (db: Db): Stmt[] => {
  const cols = 'user_id, credential_id, public_key, alg, name, created_at, last_used_at';
  return [
    stmt(db, `UPDATE users SET email = NULL WHERE id IN (${SAME_USER}) OR email IN (SELECT email FROM ${ACCOUNTS})`),
    stmt(db, `UPDATE users SET (handle, email, usage_off) = (SELECT handle, email, usage_off FROM ${ACCOUNTS} k WHERE k.id = users.id) WHERE id IN (${SAME_USER})`),
    stmt(db, `DELETE FROM passkeys WHERE user_id IN (${SAME_USER}) OR credential_id IN (SELECT credential_id FROM ${PASSKEYS})`),
    stmt(db, `INSERT INTO passkeys (${cols}) SELECT ${cols} FROM ${PASSKEYS} WHERE user_id IN (${SAME_USER}) ORDER BY id`),
    ...[ACCOUNTS, PASSKEYS].map((t) => stmt(db, `DROP TABLE ${t}`)),
  ];
};

export function restoreStatements(db: Db, modules: Registry, file: BackupFile): Stmt[] {
  const specs = backupTables(modules);
  const images = imagesOf(modules);
  const out: Stmt[] = [
    ...keepAccounts(db),
    ...notBackedUp(modules).map((t) => stmt(db, `DELETE FROM ${t}`)),
    stmt(db, `DROP TABLE IF EXISTS ${KEEP}`),
    stmt(db, `CREATE TABLE ${KEEP} (tbl TEXT NOT NULL, id INTEGER NOT NULL, data BLOB, mime TEXT, at TEXT, bytes INTEGER)`),
    ...images.map((i) => stmt(db, `INSERT INTO ${KEEP} (tbl, id, ${keepCols(i)}) SELECT '${i.table}', id, ${i.cols.join(', ')} FROM ${i.table} WHERE ${i.cols[2]} IS NOT NULL`)),
  ];
  for (const t of [...specs].reverse()) out.push(stmt(db, `DELETE FROM ${t.name}${t.where ? ` WHERE ${t.where}` : ''}`));
  for (const t of specs) {
    const sql = `INSERT INTO ${t.name} (${t.cols.join(', ')}) SELECT ${t.cols
      .map((c) => (t.blobs?.includes(c) ? `unhex(j.value ->> '$.${c}')` : `j.value ->> '$.${c}'`)).join(', ')} FROM json_each(?) j`;
    let chunk: string[] = [];
    let size = 0;
    const flush = () => {
      if (chunk.length > 0) out.push(stmt(db, sql, `[${chunk.join(',')}]`));
      chunk = [];
      size = 0;
    };
    for (const r of file.tables[t.name]!) {
      const row: Row = {};
      for (const c of t.cols) {
        const v = r[c];
        if (t.blobs?.includes(c) && typeof v === 'string') {
          const hex = base64ToHex(v);
          if (hex === null) throw new HttpError(400, 'invalid_backup', msg('Base64 non válido en {column}.', { column: `${t.name}.${c}` }));
          row[c] = hex;
        } else {
          row[c] = v ?? null;
        }
      }
      const json = JSON.stringify(row);
      if (size + json.length > CHUNK_CHARS) flush();
      chunk.push(json);
      size += json.length + 1;
    }
    flush();
  }
  for (const i of images) {
    out.push(stmt(db, `UPDATE ${i.table} SET (${i.cols.join(', ')}) = (SELECT ${keepCols(i)} FROM ${KEEP} k WHERE k.tbl = '${i.table}' AND k.id = ${i.table}.id)
      WHERE id IN (SELECT id FROM ${KEEP} WHERE tbl = '${i.table}')`));
  }
  out.push(stmt(db, `DROP TABLE ${KEEP}`), ...restoreAccounts(db));
  return out;
}

// ---- Índice (D1) y contenido (KV) ----
// kv.list es eventualmente consistente: el listado sale de la tabla `backups` de D1 y KV solo guarda el contenido.

const keyOf = (id: string) => PREFIX + id;
type BackupRow = { id: string; kind: BackupKind; created_at: string; size_bytes: number; rows: number };
const toInfo = (r: BackupRow): BackupInfo => ({ id: r.id, kind: r.kind, createdAt: r.created_at, sizeBytes: r.size_bytes, rows: r.rows });

/** Copias creadas antes de 0007 (solo en KV): se incorporan al índice una vez. */
async function importLegacy(db: Db, kv: Kv): Promise<void> {
  const flag = await first<{ value: string }>(db, "SELECT value FROM settings WHERE key = 'backups_indexed'");
  if (flag?.value === '1') return;
  const found: BackupInfo[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list<BackupMeta>(cursor ? { prefix: PREFIX, cursor } : { prefix: PREFIX });
    for (const k of page.keys) if (k.metadata) found.push({ id: k.name.slice(PREFIX.length), ...k.metadata });
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  await db.batch([
    stmt(db, `INSERT OR IGNORE INTO backups (id, kind, created_at, size_bytes, rows)
              SELECT j.value ->> '$.id', j.value ->> '$.kind', j.value ->> '$.createdAt', j.value ->> '$.sizeBytes', j.value ->> '$.rows'
              FROM json_each(?) j`, JSON.stringify(found)),
    stmt(db, "INSERT INTO settings (key, value) VALUES ('backups_indexed', '1') ON CONFLICT (key) DO UPDATE SET value = '1'"),
  ]);
}

/** De más reciente a más antigua (los id son milisegundos de 13 cifras: el orden de texto es el cronológico). */
export async function listBackups(db: Db, kv: Kv): Promise<BackupInfo[]> {
  await importLegacy(db, kv);
  return (await all<BackupRow>(db, 'SELECT id, kind, created_at, size_bytes, rows FROM backups ORDER BY id DESC')).map(toInfo);
}

/** Crea una copia y aplica la retención de su tipo. `existing`: listado ya leído (evita otra consulta). */
export async function createBackup(env: ModuleEnv, kv: Kv, kind: BackupKind, existing?: BackupInfo[]): Promise<BackupInfo> {
  const { db } = env;
  const { file, rows } = await dump(env);
  const data = await gzip(JSON.stringify(file));
  const backups = existing ?? await listBackups(db, kv);
  // El id es el instante en ms (válido como :id del router); si coincide con otra copia, el siguiente libre.
  let ms = env.now().getTime();
  while (backups.some((b) => b.id === String(ms))) ms++;
  const info: BackupInfo = { id: String(ms), createdAt: file.createdAt, kind, sizeBytes: data.byteLength, rows };
  const { id: _, ...metadata } = info;
  // Primero el contenido y luego el índice: si falla el put, la copia no aparece listada sin contenido.
  await kv.put(keyOf(info.id), data, { metadata });
  const sameKind = [info, ...backups.filter((b) => b.kind === kind)].sort((a, b) => (a.id < b.id ? 1 : -1));
  const expired = sameKind.slice(RETENTION[kind]).map((b) => b.id);
  await db.batch([
    stmt(db, 'INSERT INTO backups (id, kind, created_at, size_bytes, rows) VALUES (?, ?, ?, ?, ?)', info.id, kind, info.createdAt, info.sizeBytes, rows),
    stmt(db, 'DELETE FROM backups WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(expired)),
  ]);
  for (const id of expired) await kv.delete(keyOf(id));
  return info;
}

export async function readBackup(kv: Kv, id: string): Promise<Uint8Array> {
  const data = await kv.get(keyOf(id), 'arrayBuffer');
  if (!data) throw backupNotFound();
  return new Uint8Array(data);
}

export async function deleteBackup(db: Db, kv: Kv, id: string): Promise<void> {
  const deleted = await first<{ id: string }>(db, 'DELETE FROM backups WHERE id = ? RETURNING id', id);
  if (!deleted) throw backupNotFound();
  await kv.delete(keyOf(id));
}

/** Copia previa ('pre-restore') y restauración en un único batch. Si el batch falla, nada cambia. */
export async function restore(env: ModuleEnv, kv: Kv, file: BackupFile): Promise<void> {
  const { db } = env;
  // Regla 34: quien eliminó su cuenta después de la copia sigue eliminado.
  const keys = await deletedKeys(db, kv);
  const deleted = (file.tables.users as { id: number; created_at: string }[]).filter((u) => keys.has(userKey(u))).map((u) => u.id);
  const statements = [...restoreStatements(db, env.modules, file), ...(deleted.length > 0 ? eraseAccounts(env, deleted) : [])];
  await createBackup(env, kv, 'pre-restore');
  try {
    await db.batch(statements);
  } catch (err) {
    console.error('restore:', err);
    throw new HttpError(400, 'invalid_backup', msg('A copia ten datos que non encaixan co esquema; non se cambiou nada.'));
  }
  if (deleted.length > 0) {
    const { writes } = await closeAccounts(env, deleted, null);
    if (writes.length > 0) await db.batch(writes);
  }
}

/** 'YYYY-MM-DD HH:mm' en hora de Madrid. */
const madridStamp = (d: Date) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

export const backupFilename = (id: string) => `colegas-${madridStamp(new Date(Number(id))).replace(' ', '-').replace(':', '')}.json.gz`;

/** Cron: a las 03:00 de Madrid, una copia 'auto' si aún no hay una de hoy, y fuera las caducadas. */
export async function autoBackup(env: ModuleEnv, kv: Kv, hour: number): Promise<BackupInfo | null> {
  const { db } = env;
  const now = env.now();
  if (hour !== AUTO_BACKUP_HOUR) return null;
  const backups = await listBackups(db, kv);
  const today = madridStamp(now).slice(0, 10);
  if (backups.some((b) => b.kind === 'auto' && madridStamp(new Date(b.createdAt)).slice(0, 10) === today)) return null;
  const limit = new Date(now.getTime() - BACKUP_MAX_AGE_MS).toISOString();
  const expired = backups.filter((b) => b.createdAt < limit);
  for (const b of expired) await deleteBackup(db, kv, b.id);
  return createBackup(env, kv, 'auto', backups.filter((b) => !expired.includes(b)));
}
