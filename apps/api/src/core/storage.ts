// Regla 39: límite de almacenamiento por usuario. Cada módulo suma lo suyo (AppModule.storage).
import { MAX_STORAGE_BYTES, type StorageUsage } from '@colegas/shared';
import { first, type Db } from './d1.ts';
import { HttpError } from './http.ts';
import { msg } from './i18n.ts';
import type { Registry } from './module.ts';

type Env = { db: Db; modules: Registry };

/** Expresión SQL con los bytes que ocupa `user` (otra expresión SQL). */
export const storageSql = (modules: Registry, user: string): string =>
  [`coalesce((SELECT avatar_bytes FROM users WHERE id = ${user}), 0)`, ...modules.list.flatMap((m) => m.storage?.(user) ?? [])].join(' + ');

export const storageFull = () =>
  new HttpError(413, 'storage_full', msg('Non queda espazo: cada usuario ten {limit} MB. Borra algún ticket ou imaxe.', { limit: MAX_STORAGE_BYTES / 1024 ** 2 }));

export async function storageOf({ db, modules }: Env, userId: number): Promise<StorageUsage> {
  const { used } = (await first<{ used: number }>(db, `SELECT ${storageSql(modules, '?1')} AS used`, userId))!;
  return { usedBytes: used, limitBytes: MAX_STORAGE_BYTES };
}

/** 413 si `size` bytes, que sustituyen a `replaced`, no caben. Dos subidas a la vez podrían pasarse: solo para imágenes pequeñas. */
export async function requireStorage(env: Env, userId: number, size: number, replaced: number): Promise<void> {
  if ((await storageOf(env, userId)).usedBytes - replaced + size > MAX_STORAGE_BYTES) throw storageFull();
}
