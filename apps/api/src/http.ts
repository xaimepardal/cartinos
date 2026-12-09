import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { ApiError, ValidationError } from '@cartinos/shared';

export class HttpError extends Error {
  status: number;
  code: string;
  field: string | undefined;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export const badRequest = (e: ValidationError): HttpError => new HttpError(400, e.code, e.message, e.field);
export const notFound = (message = 'No encontrado.'): HttpError => new HttpError(404, 'not_found', message);
export const forbidden = (message = 'No tienes permiso.'): HttpError => new HttpError(403, 'forbidden', message);

export type Reply = { status?: number; json?: unknown; body?: Uint8Array; headers?: OutgoingHttpHeaders };

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Route<C> = { method: Method; parts: string[]; handler: (ctx: C, params: Record<string, number>) => Reply | Promise<Reply> };

/** Router mínimo. Los segmentos `:x` solo aceptan enteros positivos (ids). */
export class Router<C> {
  #routes: Route<C>[] = [];

  add(method: Method, pattern: string, handler: Route<C>['handler']): this {
    this.#routes.push({ method, parts: pattern.split('/').filter(Boolean), handler });
    return this;
  }

  /** null si ninguna ruta coincide con la ruta; 405 si coincide la ruta pero no el método. */
  match(method: string, path: string): { handler: Route<C>['handler']; params: Record<string, number> } | null {
    const segs = path.split('/').filter(Boolean);
    let pathMatched = false;
    for (const route of this.#routes) {
      if (route.parts.length !== segs.length) continue;
      const params: Record<string, number> = {};
      const ok = route.parts.every((part, i) => {
        const seg = segs[i] as string;
        if (!part.startsWith(':')) return part === seg;
        if (!/^[1-9]\d{0,15}$/.test(seg)) return false;
        params[part.slice(1)] = Number(seg);
        return true;
      });
      if (!ok) continue;
      pathMatched = true;
      if (route.method === method || (method === 'HEAD' && route.method === 'GET')) return { handler: route.handler, params };
    }
    if (pathMatched) throw new HttpError(405, 'method_not_allowed', 'Método no permitido.');
    return null;
  }
}

export const MAX_JSON_BYTES = 64 * 1024;

export async function readBody(req: IncomingMessage, limit: number, tooLarge: HttpError): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw tooLarge;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw tooLarge;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBody(req, MAX_JSON_BYTES, new HttpError(413, 'body_too_large', 'Cuerpo demasiado grande.'));
  if (buf.length === 0) return {};
  try {
    const value: unknown = JSON.parse(buf.toString('utf8'));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {}
  throw new HttpError(400, 'invalid_json', 'JSON no válido.');
}

export function mediaType(req: IncomingMessage): string {
  return (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
}

export function send(req: IncomingMessage, res: ServerResponse, reply: Reply): void {
  const headers: OutgoingHttpHeaders = { ...reply.headers };
  let body: Uint8Array | undefined = reply.body;
  if (reply.json !== undefined) {
    body = Buffer.from(JSON.stringify(reply.json));
    headers['content-type'] = 'application/json; charset=utf-8';
  }
  if (body) headers['content-length'] = body.length;
  res.writeHead(reply.status ?? 200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

export function errorReply(err: unknown): Reply {
  if (err instanceof HttpError) {
    const error: ApiError['error'] = { code: err.code, message: err.message };
    if (err.field !== undefined) error.field = err.field;
    return { status: err.status, json: { error } satisfies ApiError };
  }
  console.error(err);
  return { status: 500, json: { error: { code: 'internal', message: 'Error interno.' } } satisfies ApiError };
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
