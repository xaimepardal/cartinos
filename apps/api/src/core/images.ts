import { MAX_IMAGE_BYTES } from '@colegas/shared';
import { toBytes } from './d1.ts';
import { HttpError, readBody, type Reply } from './http.ts';
import { isWebp } from './model.ts';
import { msg } from './i18n.ts';

/** `accept` de las rutas que usan readWebp. */
export const WEBP = ['image/webp'];

export async function readWebp(req: Request): Promise<Uint8Array> {
  const buf = await readBody(req, MAX_IMAGE_BYTES, new HttpError(413, 'image_too_large', msg('A imaxe supera os 100 KB.')));
  if (!isWebp(buf)) throw new HttpError(400, 'invalid_image', msg('A imaxe debe ser WebP.'));
  return buf;
}

export type ImageRow = { data: unknown; mime: string | null; version: string | null };

export function imageReply(req: Request, row: ImageRow | null): Reply {
  if (row?.data == null || !row.version) throw new HttpError(404, 'not_found', msg('Sen imaxe.'));
  const etag = `"${row.version}"`;
  const headers = { etag, 'cache-control': 'private, max-age=0, must-revalidate' };
  if (req.headers.get('if-none-match') === etag) return { status: 304, headers };
  return { body: toBytes(row.data), headers: { ...headers, 'content-type': row.mime ?? 'image/webp' } };
}
