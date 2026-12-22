// Ficheiros en R2 (binding FILES). Os do núcleo son os avatares (avatars/<userId>); cada módulo usa o seu prefixo.
import type { Ctx } from './context.ts';
import { stmt, toBytes, type Db } from './d1.ts';
import { HttpError, type Reply } from './http.ts';
import { msg } from './i18n.ts';

/** Subconjunto de R2Bucket que se usa (worker.ts: R2Bucket cúmpreo; tests: MemoryFiles). */
export interface FileStore {
  get(key: string): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null>;
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

export const avatarKey = (userId: number) => `avatars/${userId}`;

export function requireFiles(ctx: Ctx): FileStore {
  if (!ctx.files) throw new HttpError(503, 'files_unavailable', msg('Non hai almacenamento de ficheiros (binding FILES).'));
  return ctx.files;
}

/** Borrado best-effort: un ficheiro orfo en R2 non rompe nada. */
export async function removeFiles(ctx: Ctx, keys: string[]): Promise<void> {
  if (!ctx.files || keys.length === 0) return;
  try {
    await ctx.files.delete(keys);
  } catch (err) {
    console.error('R2 delete:', err);
  }
}

/** Resposta cacheable por versión (ETag); `load` só se chama se o cliente non ten esa versión. */
export async function versionedReply(
  req: Request, version: string, load: () => Promise<{ body: Uint8Array | ReadableStream; type: string } | null>, extra: Record<string, string> = {},
): Promise<Reply> {
  const etag = `"${version}"`;
  const headers = { etag, 'cache-control': 'private, max-age=0, must-revalidate', ...extra };
  if (req.headers.get('if-none-match') === etag) return { status: 304, headers };
  const file = await load();
  if (!file) throw new HttpError(404, 'not_found', msg('Sen ficheiro.'));
  return { body: file.body, headers: { ...headers, 'content-type': file.type } };
}

export async function readFile(store: FileStore, key: string, fallbackType: string): Promise<{ body: ReadableStream; type: string } | null> {
  const obj = await store.get(key);
  return obj ? { body: obj.body, type: obj.httpMetadata?.contentType ?? fallbackType } : null;
}

/** Avatares que aínda están en D1 (de antes de R2): o cron móveos a R2 de poucos en poucos. */
export async function moveAvatars(db: Db, files: FileStore, limit = 10): Promise<number> {
  const rows = (await stmt(db, 'SELECT id, avatar, avatar_updated_at AS v FROM users WHERE avatar IS NOT NULL LIMIT ?', limit)
    .all<{ id: number; avatar: unknown; v: string | null }>()).results;
  for (const r of rows) {
    if (r.v !== null) await files.put(avatarKey(r.id), toBytes(r.avatar), { httpMetadata: { contentType: 'image/webp' } });
    // Se entre medias cambiou (outra versión), non se toca: o novo xa vai a R2.
    await stmt(db, 'UPDATE users SET avatar = NULL, avatar_mime = NULL WHERE id = ? AND avatar_updated_at IS ?', r.id, r.v).run();
  }
  return rows.length;
}
