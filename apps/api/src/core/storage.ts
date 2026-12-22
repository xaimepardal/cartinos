// Regla 39: almacenamiento por usuario y total. Cada módulo suma lo suyo (AppModule.storage).
import type { StorageUsage } from '@colegas/shared';
import { first, type Db } from './d1.ts';
import { HttpError } from './http.ts';
import { msg } from './i18n.ts';
import type { Registry } from './module.ts';
import { limitSql } from './settings.ts';

type Env = { db: Db; modules: Registry };

/** Expresión SQL con los bytes que ocupa `user` (otra expresión SQL). */
const storageSql = (modules: Registry, user: string): string =>
  [`coalesce((SELECT avatar_bytes FROM users WHERE id = ${user}), 0)`, ...modules.list.flatMap((m) => m.storage?.(user) ?? [])].join(' + ');

/** Los de todos, también de cuentas eliminadas (sus tickets siguen en los botes). */
export const totalStorageSql = (modules: Registry): string => `(SELECT coalesce(sum(${storageSql(modules, 'every.id')}), 0) FROM users every)`;

/**
 * Condición SQL (con expresiones SQL): `size` bytes caben a `user` y en la app. `own` y `replaced`: lo que se sustituye, si es
 * suyo y en total. En la misma sentencia que ocupa el espacio, dos subidas a la vez no pueden pasarse.
 */
export const storageFits = (modules: Registry, user: string, size: string, own: string, replaced: string): string =>
  `${storageSql(modules, user)} - ${own} + ${size} <= ${limitSql('userStorageBytes')}
   AND ${totalStorageSql(modules)} - ${replaced} + ${size} <= ${limitSql('totalStorageBytes')}`;

export async function storageOf({ db, modules }: Env, userId: number): Promise<StorageUsage> {
  return (await first<StorageUsage>(db, `SELECT ${storageSql(modules, '?1')} AS usedBytes, ${limitSql('userStorageBytes')} AS limitBytes`, userId))!;
}

/** 413 del límite que impide subir `size` bytes: el del usuario o, si a él le caben, el total. */
export async function storageFull(env: Env, userId: number, size: number, own: number): Promise<HttpError> {
  const { usedBytes, limitBytes } = await storageOf(env, userId);
  return usedBytes - own + size > limitBytes
    ? new HttpError(413, 'storage_full', msg('Non queda espazo: cada usuario ten {limit} MB. Borra algún ticket ou imaxe.', { limit: Math.floor(limitBytes / 1024 ** 2) }))
    : new HttpError(413, 'app_storage_full', msg('Colegas encheu o seu espazo e de momento non admite máis ficheiros. Avisa ao administrador.'));
}

/** 413 si `size` bytes, que sustituyen a `replaced` suyos, no caben. Dos subidas a la vez podrían pasarse: solo para imágenes pequeñas. */
export async function requireStorage(env: Env, userId: number, size: number, replaced: number): Promise<void> {
  const row = await first<{ ok: number }>(env.db, `SELECT ${storageFits(env.modules, '?1', '?2', '?3', '?3')} AS ok`, userId, size, replaced);
  if (!row!.ok) throw await storageFull(env, userId, size, replaced);
}
