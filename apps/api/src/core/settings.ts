// Ajustes de la app (tabla settings), con su valor por defecto si no están guardados.
import { DEFAULT_LIMITS, type AppLimits } from '@colegas/shared';
import { first, stmt, type Db, type Stmt } from './d1.ts';
import { HttpError } from './http.ts';
import { msg } from './i18n.ts';

const LIMIT_KEYS: Record<keyof AppLimits, string> = {
  maxUsers: 'max_users', userStorageBytes: 'user_storage_bytes', totalStorageBytes: 'total_storage_bytes',
  ticketsPerUser: 'tickets_per_user', ticketsPerDay: 'tickets_per_day',
};
export const LIMITS = Object.keys(LIMIT_KEYS) as (keyof AppLimits)[];

export const limitSql = (limit: keyof AppLimits): string =>
  `coalesce((SELECT CAST(value AS INTEGER) FROM settings WHERE key = '${LIMIT_KEYS[limit]}'), ${DEFAULT_LIMITS[limit]})`;

/** Upsert de un ajuste. */
export const putSetting = (db: Db, key: string, value: string): Stmt =>
  stmt(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
export const putLimit = (db: Db, limit: keyof AppLimits, value: number): Stmt => putSetting(db, LIMIT_KEYS[limit], String(value));
export const putOpenRegistration = (db: Db, open: boolean): Stmt => putSetting(db, 'open_registration', open ? '1' : '0');

/** Cuentas no eliminadas; las desactivadas cuentan. */
export const USERS_SQL = '(SELECT count(*) FROM users WHERE deleted_at IS NULL)';
/** El interruptor del admin: abierto si no está guardado. */
export const SWITCH_SQL = `(coalesce((SELECT value FROM settings WHERE key = 'open_registration'), '1') = '1')`;
/** Se puede crear cuenta: interruptor abierto y sitio libre. Con la BD vacía, siempre (el primero es el admin). */
export const OPEN_SQL = `((${SWITCH_SQL} AND ${USERS_SQL} < ${limitSql('maxUsers')}) OR NOT EXISTS (SELECT 1 FROM users))`;

export type Registration = { open: boolean; full: boolean };
/** `full`: no se puede solo por el máximo de usuarios. */
export async function registration(db: Db): Promise<Registration> {
  const row = (await first<{ open: number; switch: number }>(db, `SELECT ${OPEN_SQL} AS open, ${SWITCH_SQL} AS switch`))!;
  return { open: row.open === 1, full: row.open === 0 && row.switch === 1 };
}

export const closedError = ({ full }: Registration): HttpError => (full
  ? new HttpError(403, 'users_full', msg('Colegas chegou ao máximo de usuarios e de momento non admite contas novas. Téntao máis adiante.'))
  : new HttpError(403, 'registration_closed', msg('O rexistro está pechado. Fala co administrador.')));
