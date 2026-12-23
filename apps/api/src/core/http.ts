import type { ApiError, Lang, Text, ValidationError } from '@colegas/shared';
import { msg } from './i18n.ts';

export class HttpError extends Error {
  status: number;
  code: string;
  field: string | undefined;
  /** Campos adicionales del objeto `error` (p. ej. remainingAttempts, lockedUntil). */
  extra: Record<string, unknown> | undefined;
  text: Text;
  constructor(status: number, code: string, text: Text, field?: string, extra?: Record<string, unknown>) {
    super(text('gl'));
    this.text = text;
    this.status = status;
    this.code = code;
    this.field = field;
    this.extra = extra;
  }
}

export const badRequest = (e: ValidationError): HttpError => new HttpError(400, e.code, e.message, e.field);
export const notFound = (message = msg('Non atopado.')): HttpError => new HttpError(404, 'not_found', message);
export const forbidden = (message = msg('Non tes permiso.')): HttpError => new HttpError(403, 'forbidden', message);

export type Reply = { status?: number; json?: unknown; body?: Uint8Array | ReadableStream; headers?: Record<string, string> };

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Handler<C> = (ctx: C, params: Record<string, number>) => Promise<Reply>;
/** `accept`: tipos admitidos del cuerpo (por defecto, JSON). */
type RouteOptions = { accept?: readonly string[] };
/** `key`: 'POST /api/pots/:id/members'. */
type Route<C> = { key: string; method: Method; parts: string[]; handler: Handler<C>; accept: readonly string[] };
const JSON_ONLY = ['application/json'];

/** Router mínimo. Los segmentos `:x` solo aceptan enteros positivos (ids). */
export class Router<C> {
  #routes: Route<C>[] = [];

  add(method: Method, pattern: string, handler: Handler<C>, { accept = JSON_ONLY }: RouteOptions = {}): this {
    this.#routes.push({ key: `${method} ${pattern}`, method, parts: pattern.split('/').filter(Boolean), handler, accept });
    return this;
  }

  /** null si ninguna ruta coincide con la ruta; 405 si coincide la ruta pero no el método. */
  match(method: string, path: string): { key: string; handler: Handler<C>; accept: readonly string[]; params: Record<string, number> } | null {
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
      if (route.method === method || (method === 'HEAD' && route.method === 'GET')) return { key: route.key, handler: route.handler, accept: route.accept, params };
    }
    if (pathMatched) throw new HttpError(405, 'method_not_allowed', msg('Método non permitido.'));
    return null;
  }
}

export const MAX_JSON_BYTES = 64 * 1024;

export async function readBody(req: Request, limit: number, tooLarge: HttpError): Promise<Uint8Array> {
  if (Number(req.headers.get('content-length')) > limit) throw tooLarge;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw tooLarge;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function readJson(req: Request, limit = MAX_JSON_BYTES): Promise<Record<string, unknown>> {
  const buf = await readBody(req, limit, new HttpError(413, 'body_too_large', msg('Corpo demasiado grande.')));
  if (buf.length === 0) return {};
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(buf));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {}
  throw new HttpError(400, 'invalid_json', msg('JSON non válido.'));
}

export const mediaType = (req: Request): string => (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();

export function toResponse(method: string, reply: Reply): Response {
  const headers = new Headers(reply.headers);
  let body: string | Uint8Array | ReadableStream | null = reply.body ?? null;
  if (reply.json !== undefined) {
    body = JSON.stringify(reply.json);
    headers.set('content-type', 'application/json; charset=utf-8');
  }
  const status = reply.status ?? 200;
  const empty = method === 'HEAD' || status === 204 || status === 304;
  return new Response(empty ? null : body, { status, headers });
}

export function errorReply(err: unknown, lang: Lang): Reply {
  if (err instanceof HttpError) {
    const error: ApiError['error'] = { ...err.extra, code: err.code, message: err.text(lang) };
    if (err.field !== undefined) error.field = err.field;
    return { status: err.status, json: { error } satisfies ApiError };
  }
  console.error(err);
  return { status: 500, json: { error: { code: 'internal', message: msg('Erro interno.')(lang) } } satisfies ApiError };
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export const isUniqueViolation = (err: unknown): boolean => err instanceof Error && /UNIQUE constraint failed/.test(err.message);
/** Un CHECK, NOT NULL o UNIQUE que hizo fallar el batch entero. */
export const isConstraintViolation = (err: unknown): boolean => err instanceof Error && /constraint failed/i.test(err.message);
