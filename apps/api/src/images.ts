import type { IncomingMessage } from 'node:http';
import { MAX_IMAGE_BYTES } from '@cartinos/shared';
import { HttpError, readBody, type Reply } from './http.ts';
import { isWebp } from './model.ts';

export async function readWebp(req: IncomingMessage): Promise<Buffer> {
  const buf = await readBody(req, MAX_IMAGE_BYTES, new HttpError(413, 'image_too_large', 'La imagen supera los 100 KB.'));
  if (!isWebp(buf)) throw new HttpError(400, 'invalid_image', 'La imagen debe ser WebP.');
  return buf;
}

export function imageReply(req: IncomingMessage, row: { data: Uint8Array | null; mime: string | null; version: string | null } | undefined): Reply {
  if (!row?.data || !row.version) throw new HttpError(404, 'not_found', 'Sin imagen.');
  const etag = `"${row.version}"`;
  const headers = { etag, 'cache-control': 'private, max-age=0, must-revalidate' };
  if (req.headers['if-none-match'] === etag) return { status: 304, headers };
  return { body: row.data, headers: { ...headers, 'content-type': row.mime ?? 'image/webp' } };
}
