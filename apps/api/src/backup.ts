// Copias de seguridad en Workers KV (regla 22). Un valor por copia: JSON gzip con todas las tablas salvo `sessions`,
// lo efímero (NOT_BACKED_UP, EPHEMERAL_SETTINGS) y sin imágenes (avatares y productos): son lo que más CPU cuesta y el plan gratuito da 10 ms por invocación.
// Al restaurar se conservan las imágenes actuales de los usuarios y productos que sigan existiendo (mismo id).
// Los metadatos de KV (BackupMeta) permiten listar sin leer los valores.
import { TIME_ZONE, type BackupInfo, type BackupKind } from '@colegas/shared';
import { closeProducts, deletedKeys, eraseStatements, userKey } from './account.ts';
import { all, first, stmt, type Db, type Stmt } from './d1.ts';
import { newHandle } from './crypto.ts';
import { HttpError } from './http.ts';
import { isAppPath } from './notify.ts';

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
/** Última migración: una copia solo se restaura sobre el mismo esquema (backup.test.ts comprueba que coincide). */
export const SCHEMA_MIGRATION = '0016';
/**
 * Migraciones anteriores cuyas copias se restauran sin pérdida: 0004 solo añade payment_events (no va en la copia),
 * 0005 solo cambia un ajuste y añade un índice, y en las de antes de 0006 (sin historial de precios) cada producto
 * recibe su único tramo (start_period, monthly_cost_cents), lo mismo que hace la migración; no tenían pausas ni cargos
 * ajustados (adjusted_at queda NULL). 0007 solo añade el índice de copias, que no va en la copia. Las anteriores a 0009 traen las tablas y la
 * columna de grupos, ya retirados: se ignoran, igual que sus avisos de grupo (lo mismo que borra la migración 0009).
 * Las anteriores a 0010 no tienen lo pagado ni el saldo a favor (regla 31): los cargos pagados quedan con
 * paid_cents = amount_cents y el saldo a 0, como en la migración. Las anteriores a 0011 no tienen quedadas, ni las anteriores a 0012 botes (tablas vacías).
 * Las anteriores a 0013 no tienen emails ni passkeys (se conservan los actuales, ver ACCOUNTS); sus claves de acceso y
 * sus ajustes de registro (con PIN) se ignoran. Las anteriores a 0014 no tienen invitaciones y `hidden` queda a 0. Las anteriores a 0015 no
 * tienen administradores ni VPN por suscripción; su VPN por usuario se descarta, como en la migración. Las anteriores a 0016 no tienen bloqueos ni denuncias y piden aceptar las condiciones.
 */
export const COMPATIBLE_MIGRATIONS = new Set(['0003', '0004', '0005', '0006', '0007', '0008', '0009', '0010', '0011', '0012', '0013', '0014', '0015', SCHEMA_MIGRATION]);
const BEFORE_PRICES = new Set(['0003', '0004', '0005']);
const BEFORE_DROP_GROUPS = new Set(['0003', '0004', '0005', '0006', '0007', '0008']);
const BEFORE_ADVANCE = new Set([...BEFORE_DROP_GROUPS, '0009']);
const BEFORE_MEETUPS = new Set([...BEFORE_ADVANCE, '0010']);
const MEETUP_TABLES = ['calendars', 'calendar_members', 'calendar_marks', 'meetups', 'meetup_votes'] as const;
const BEFORE_POTS = new Set([...BEFORE_MEETUPS, '0011']);
const BEFORE_ACCOUNTS = new Set([...BEFORE_POTS, '0012']);
const OLD_REGISTRATION_SETTINGS = ['open_registration', 'registration_pin', 'pin_failures', 'registration_locked_until'];
const POT_TABLES = ['pots', 'pot_members', 'pot_expenses', 'pot_splits'] as const;
const BEFORE_INVITATIONS = new Set([...BEFORE_ACCOUNTS, '0013']);
const BEFORE_PRODUCT_ADMINS = new Set([...BEFORE_INVITATIONS, '0014']);
const PRODUCT_ADMIN_TABLES = ['product_admins', 'product_vpns'] as const;
const BEFORE_MODERATION = new Set([...BEFORE_PRODUCT_ADMINS, '0015']);
/** Tablas de 0002 retiradas en 0009: en copias anteriores se descartan. */
const DROPPED_TABLES = ['groups', 'group_members'] as const;
/** Avisos de los grupos retirados (0009 los borra): en copias anteriores se descartan. */
const isDroppedNotice = (n: Row) =>
  n.kind === 'group_added' || n.kind === 'group_removed' || (typeof n.url === 'string' && /^\/groups?(?:[/?#]|$)/.test(n.url));
/** Ajustes que no van en la copia ni se tocan al restaurar. */
export const EPHEMERAL_SETTINGS = ['backups_indexed'] as const;
const EPHEMERAL_SQL = EPHEMERAL_SETTINGS.map((k) => `'${k}'`).join(', ');
export const NOT_BACKED_UP = ['sessions', 'payment_events', 'login_codes', 'passkey_challenges'] as const;
/** Tablas de la propia infraestructura de copias: ni van en la copia ni se tocan al restaurar. */
export const BACKUP_METADATA_TABLES = ['backups'] as const;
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
export const TABLES: { name: string; cols: string[]; blobs?: string[]; order?: string; where?: string }[] = [
  { name: 'users', cols: ['id', 'username', 'handle', 'created_at', 'is_admin', 'disabled_at', 'email', 'deleted_at', 'hidden', 'terms_version', 'terms_accepted_at'] },
  { name: 'passkeys', cols: ['id', 'user_id', 'credential_id', 'public_key', 'alg', 'name', 'created_at', 'last_used_at'], blobs: ['public_key'] },
  { name: 'settings', cols: ['key', 'value'], where: `key NOT IN (${EPHEMERAL_SQL})` },
  { name: 'products', cols: ['id', 'owner_id', 'name', 'monthly_cost_cents', 'start_period', 'archived_at', 'created_at', 'billing_day'] },
  { name: 'product_prices', cols: ['product_id', 'from_period', 'monthly_cost_cents'], order: 'product_id, from_period' },
  { name: 'product_pauses', cols: ['product_id', 'from_period', 'to_period'], order: 'product_id, from_period' },
  { name: 'shares', cols: ['id', 'product_id', 'user_id', 'kind', 'value', 'start_period', 'end_period', 'credit_cents'] },
  {
    name: 'charges',
    cols: ['id', 'share_id', 'period', 'amount_cents', 'paid_at', 'paid_marked_by', 'notified_at', 'adjusted_at', 'paid_cents', 'from_credit_cents'],
  },
  { name: 'push_subscriptions', cols: ['id', 'user_id', 'endpoint', 'p256dh', 'auth', 'created_at'] },
  { name: 'notifications', cols: ['id', 'user_id', 'kind', 'title', 'body', 'url', 'created_at', 'read_at', 'pushed_at'] },
  // Regla 32.
  { name: 'calendars', cols: ['id', 'name', 'created_by', 'created_at'] },
  { name: 'calendar_members', cols: ['calendar_id', 'user_id', 'is_admin', 'added_at'], order: 'calendar_id, user_id' },
  { name: 'calendar_marks', cols: ['calendar_id', 'user_id', 'day', 'status'], order: 'calendar_id, user_id, day' },
  { name: 'meetups', cols: ['id', 'calendar_id', 'day', 'title', 'proposed_by', 'created_at'] },
  { name: 'meetup_votes', cols: ['meetup_id', 'user_id', 'answer'], order: 'meetup_id, user_id' },
  // Regla 33. Os tickets están en R2 e non van na copia.
  { name: 'pots', cols: ['id', 'name', 'visibility', 'created_by', 'created_at'] },
  { name: 'pot_members', cols: ['pot_id', 'user_id', 'is_admin', 'added_at'], order: 'pot_id, user_id' },
  {
    name: 'pot_expenses',
    cols: ['id', 'pot_id', 'kind', 'title', 'day', 'amount_cents', 'paid_by', 'created_by', 'created_at', 'charge_id', 'ticket_type'],
  },
  { name: 'pot_splits', cols: ['expense_id', 'user_id', 'amount_cents'], order: 'expense_id, user_id' },
  // Regla 35.
  { name: 'invitations', cols: ['id', 'user_id', 'invited_by', 'product_id', 'calendar_id', 'pot_id', 'share_kind', 'share_value', 'created_at'] },
  // Regla 36.
  { name: 'product_admins', cols: ['product_id', 'user_id', 'added_at'], order: 'product_id, user_id' },
  {
    name: 'product_vpns',
    cols: ['product_id', 'user_id', 'file_name', 'config_enc', 'size_bytes', 'config_updated_at', 'extras_enc', 'updated_at', 'updated_by'],
    blobs: ['config_enc', 'extras_enc'],
    order: 'product_id, user_id',
  },
  // Regla 37.
  { name: 'blocks', cols: ['blocker_id', 'blocked_id', 'created_at'], order: 'blocker_id, blocked_id' },
  {
    name: 'reports',
    cols: ['id', 'reporter_id', 'type', 'target_id', 'author_id', 'label', 'reason', 'details', 'created_at', 'resolved_at', 'resolved_by', 'outcome'],
  },
];

type Row = Record<string, unknown>;
export type BackupFile = { format: string; version: number; migration: string; createdAt: string; tables: Record<string, Row[]> };
type BackupMeta = Omit<BackupInfo, 'id'>;

export const backupsUnavailable = () => new HttpError(503, 'backups_unavailable', 'Non hai almacenamento de copias (binding BACKUPS).');
export const backupNotFound = () => new HttpError(404, 'not_found', 'Copia non atopada.');
const incompatible = (why: string) => new HttpError(400, 'incompatible_backup', `Copia non compatible: ${why}.`);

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
      throw new HttpError(413, 'body_too_large', 'A copia descomprimida é demasiado grande.');
    }
  }
}

// ---- Volcado y restauración ----

const selectSql = (t: (typeof TABLES)[number]) =>
  `SELECT ${t.cols.map((c) => (t.blobs?.includes(c) ? `CASE WHEN ${c} IS NULL THEN NULL ELSE hex(${c}) END AS ${c}` : c)).join(', ')}
   FROM ${t.name}${t.where ? ` WHERE ${t.where}` : ''} ORDER BY ${t.order ?? t.cols[0]}`;

/** Todas las tablas en un único batch de lectura (una consulta). */
export async function dump(db: Db, now: Date): Promise<{ file: BackupFile; rows: number }> {
  const results = await db.batch(TABLES.map((t) => stmt(db, selectSql(t))));
  const tables: Record<string, Row[]> = {};
  let rows = 0;
  TABLES.forEach((t, i) => {
    const list = results[i]!.results;
    for (const r of list) for (const c of t.blobs ?? []) if (typeof r[c] === 'string') r[c] = hexToBase64(r[c] as string);
    tables[t.name] = list;
    rows += list.length;
  });
  return { file: { format: BACKUP_FORMAT, version: BACKUP_VERSION, migration: SCHEMA_MIGRATION, createdAt: now.toISOString(), tables }, rows };
}

/** Descomprime y valida una copia. 400 si no es una copia de este esquema. */
export async function parseBackup(data: Uint8Array): Promise<BackupFile> {
  let value: unknown;
  try {
    value = JSON.parse(await gunzip(data));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'invalid_backup', 'O ficheiro non é unha copia .json.gz válida.');
  }
  const f = value as Partial<BackupFile> | null;
  if (typeof f !== 'object' || f === null || f.format !== BACKUP_FORMAT) throw incompatible('formato descoñecido');
  if (f.version !== BACKUP_VERSION) throw incompatible(`versión ${String(f.version)}`);
  if (typeof f.migration !== 'string' || !COMPATIBLE_MIGRATIONS.has(f.migration)) {
    throw incompatible(`esquema ${String(f.migration)}, agardábase ${SCHEMA_MIGRATION}`);
  }
  const tables = f.tables;
  if (typeof tables !== 'object' || tables === null) throw incompatible('sen táboas');
  const legacyGroups = BEFORE_DROP_GROUPS.has(f.migration);
  if (legacyGroups) for (const name of DROPPED_TABLES) delete tables[name];
  if (BEFORE_PRODUCT_ADMINS.has(f.migration)) {
    delete tables.vpn_configs;
    for (const name of PRODUCT_ADMIN_TABLES) tables[name] = [];
  }
  const known = new Set(TABLES.map((t) => t.name));
  for (const name of Object.keys(tables)) if (!known.has(name)) throw incompatible(`táboa descoñecida ${name}`);
  if (BEFORE_PRICES.has(f.migration)) {
    if ('product_prices' in tables || 'product_pauses' in tables) throw incompatible(`táboas de 0006 nunha copia ${f.migration}`);
    const products = Array.isArray(tables.products) ? tables.products : [];
    tables.product_prices = products.map((p) => ({ product_id: p.id, from_period: p.start_period, monthly_cost_cents: p.monthly_cost_cents }));
    tables.product_pauses = [];
  }
  if (BEFORE_MEETUPS.has(f.migration)) {
    for (const name of MEETUP_TABLES) tables[name] = [];
  }
  if (BEFORE_POTS.has(f.migration)) {
    for (const name of POT_TABLES) tables[name] = [];
  }
  if (BEFORE_ACCOUNTS.has(f.migration)) tables.passkeys = [];
  if (BEFORE_INVITATIONS.has(f.migration)) tables.invitations = [];
  if (BEFORE_MODERATION.has(f.migration)) tables.blocks = tables.reports = [];
  for (const t of TABLES) {
    const rows = tables[t.name];
    if (!Array.isArray(rows) || !rows.every((r) => typeof r === 'object' && r !== null && !Array.isArray(r))) throw incompatible(`táboa ${t.name}`);
  }
  if (BEFORE_INVITATIONS.has(f.migration)) for (const u of tables.users!) u.hidden = 0;
  if (BEFORE_ADVANCE.has(f.migration)) {
    for (const s of tables.shares!) s.credit_cents = 0;
    for (const c of tables.charges!) {
      c.paid_cents = c.paid_at === null || c.paid_at === undefined ? 0 : c.amount_cents;
      c.from_credit_cents = 0;
    }
  }
  // Las columnas que no están en TABLES (p. ej. products.group_id de antes de 0009) no se leen al restaurar.
  if (legacyGroups) tables.notifications = tables.notifications!.filter((n) => !isDroppedNotice(n));
  tables.settings = tables.settings!.filter((r) => !(EPHEMERAL_SETTINGS as readonly unknown[]).includes(r.key));
  if (BEFORE_ACCOUNTS.has(f.migration)) {
    for (const u of tables.users!) u.handle = newHandle();
    tables.settings = tables.settings.filter((r) => !OLD_REGISTRATION_SETTINGS.includes(r.key as string));
    tables.notifications = tables.notifications!.filter((n) => n.kind !== 'registration_locked');
  }
  // H7: la url de un aviso acaba en un enlace y en el clic de la notificación: solo rutas internas.
  if (!tables.notifications!.every((n) => isAppPath(n.url))) {
    throw new HttpError(400, 'invalid_backup', 'A copia ten avisos cunha url que non é unha ruta da app.');
  }
  return f as BackupFile;
}

/**
 * Sentencias de la restauración, para un único batch: cierra todas las sesiones, vacía las tablas (hijos primero)
 * e inserta las filas por tabla con json_each, en trozos que respetan el límite de tamaño de parámetro de D1.
 * Las tablas usan INTEGER PRIMARY KEY sin AUTOINCREMENT: no hay sqlite_sequence que ajustar.
 */
/** Columnas de imagen que no van en la copia y se conservan al restaurar (los avatares en R2 solo tienen la versión). */
const IMAGES = [
  { table: 'users', data: 'avatar', mime: 'avatar_mime', at: 'avatar_updated_at' },
  { table: 'products', data: 'image', mime: 'image_mime', at: 'image_updated_at' },
] as const;
const KEEP = '_restore_images';
/**
 * Las credenciales actuales (email y passkeys) mandan sobre las de la copia: así una copia antigua ni deja fuera a nadie ni
 * revive un acceso retirado. `created_at` evita dárselas a otra persona si la copia es de otra BD.
 */
const ACCOUNTS = '_restore_accounts';
const PASSKEYS = '_restore_passkeys';
const SAME_USER = `SELECT u.id FROM users u JOIN ${ACCOUNTS} k ON k.id = u.id AND k.created_at = u.created_at`;
const keepAccounts = (db: Db): Stmt[] => [
  ...[ACCOUNTS, PASSKEYS].map((t) => stmt(db, `DROP TABLE IF EXISTS ${t}`)),
  stmt(db, `CREATE TABLE ${ACCOUNTS} AS SELECT id, created_at, handle, email FROM users`),
  stmt(db, `CREATE TABLE ${PASSKEYS} AS SELECT * FROM passkeys`),
];
const restoreAccounts = (db: Db): Stmt[] => {
  const cols = 'user_id, credential_id, public_key, alg, name, created_at, last_used_at';
  return [
    stmt(db, `UPDATE users SET email = NULL WHERE id IN (${SAME_USER}) OR email IN (SELECT email FROM ${ACCOUNTS})`),
    stmt(db, `UPDATE users SET (handle, email) = (SELECT handle, email FROM ${ACCOUNTS} k WHERE k.id = users.id) WHERE id IN (${SAME_USER})`),
    stmt(db, `DELETE FROM passkeys WHERE user_id IN (${SAME_USER}) OR credential_id IN (SELECT credential_id FROM ${PASSKEYS})`),
    stmt(db, `INSERT INTO passkeys (${cols}) SELECT ${cols} FROM ${PASSKEYS} WHERE user_id IN (${SAME_USER}) ORDER BY id`),
    ...[ACCOUNTS, PASSKEYS].map((t) => stmt(db, `DROP TABLE ${t}`)),
  ];
};

export function restoreStatements(db: Db, file: BackupFile): Stmt[] {
  const out: Stmt[] = [
    ...keepAccounts(db),
    ...NOT_BACKED_UP.map((t) => stmt(db, `DELETE FROM ${t}`)),
    stmt(db, `DROP TABLE IF EXISTS ${KEEP}`),
    stmt(db, `CREATE TABLE ${KEEP} (tbl TEXT NOT NULL, id INTEGER NOT NULL, data BLOB, mime TEXT, at TEXT)`),
    ...IMAGES.map((i) => stmt(db, `INSERT INTO ${KEEP} SELECT '${i.table}', id, ${i.data}, ${i.mime}, ${i.at} FROM ${i.table} WHERE ${i.at} IS NOT NULL`)),
  ];
  for (const t of [...TABLES].reverse()) out.push(stmt(db, `DELETE FROM ${t.name}${t.where ? ` WHERE ${t.where}` : ''}`));
  for (const t of TABLES) {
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
          if (hex === null) throw new HttpError(400, 'invalid_backup', `Base64 non válido en ${t.name}.${c}.`);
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
  for (const i of IMAGES) {
    out.push(stmt(db, `UPDATE ${i.table} SET (${i.data}, ${i.mime}, ${i.at}) = (SELECT data, mime, at FROM ${KEEP} k WHERE k.tbl = '${i.table}' AND k.id = ${i.table}.id)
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
export async function createBackup(db: Db, kv: Kv, kind: BackupKind, now: Date, existing?: BackupInfo[]): Promise<BackupInfo> {
  const { file, rows } = await dump(db, now);
  const data = await gzip(JSON.stringify(file));
  const backups = existing ?? await listBackups(db, kv);
  // El id es el instante en ms (válido como :id del router); si coincide con otra copia, el siguiente libre.
  let ms = now.getTime();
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
export async function restore(db: Db, kv: Kv, file: BackupFile, now: Date): Promise<void> {
  // Regla 34: quien eliminó su cuenta después de la copia sigue eliminado.
  const keys = await deletedKeys(db, kv);
  const deleted = (file.tables.users as { id: number; created_at: string }[]).filter((u) => keys.has(userKey(u))).map((u) => u.id);
  const statements = [...restoreStatements(db, file), ...(deleted.length > 0 ? eraseStatements(db, deleted, now) : [])];
  await createBackup(db, kv, 'pre-restore', now);
  try {
    await db.batch(statements);
  } catch (err) {
    console.error('restore:', err);
    throw new HttpError(400, 'invalid_backup', 'A copia ten datos que non encaixan co esquema; non se cambiou nada.');
  }
  if (deleted.length > 0) await db.batch((await closeProducts(db, deleted, now)).writes);
}

/** 'YYYY-MM-DD HH:mm' en hora de Madrid. */
const madridStamp = (d: Date) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

export const backupFilename = (id: string) => `colegas-${madridStamp(new Date(Number(id))).replace(' ', '-').replace(':', '')}.json.gz`;

/** Cron: a las 03:00 de Madrid, una copia 'auto' si aún no hay una de hoy, y fuera las caducadas. */
export async function autoBackup(db: Db, kv: Kv, now: Date, hour: number): Promise<BackupInfo | null> {
  if (hour !== AUTO_BACKUP_HOUR) return null;
  const backups = await listBackups(db, kv);
  const today = madridStamp(now).slice(0, 10);
  if (backups.some((b) => b.kind === 'auto' && madridStamp(new Date(b.createdAt)).slice(0, 10) === today)) return null;
  const limit = new Date(now.getTime() - BACKUP_MAX_AGE_MS).toISOString();
  const expired = backups.filter((b) => b.createdAt < limit);
  for (const b of expired) await deleteBackup(db, kv, b.id);
  return createBackup(db, kv, 'auto', now, backups.filter((b) => !expired.includes(b)));
}
