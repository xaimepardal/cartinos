import type { ApiError } from '@colegas/shared';
import { tr } from '../i18n.ts';
import { lang } from './lang.ts';
import { track, trackHere } from './track.ts';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field: string | undefined;
  /** Cuerpo de error completo. */
  readonly body: ApiError | null;
  constructor(status: number, body: ApiError | null) {
    super(body?.error.message ?? `HTTP ${status}`);
    this.status = status;
    this.code = body?.error.code ?? 'http_error';
    this.field = body?.error.field;
    this.body = body;
  }
}

/** La petición no llegó a completarse: sin conexión o servidor inaccesible. */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super(navigator.onLine ? tr('Non se puido conectar. Téntao de novo.') : tr('Sen conexión a internet. Téntao de novo cando volva.'), { cause });
  }
}

const networkError = (cause: unknown): never => {
  track('network');
  throw new NetworkError(cause);
};

/** fetch a /api que lanza NetworkError, en lugar del error técnico del navegador, si falla la red. */
export const request = (path: string, init: RequestInit): Promise<Response> => fetch(`/api${path}`, init).catch(networkError);

const SLOW_MS = 3000;

/** Cliente mínimo para /api. Lanza HttpError en respuestas no 2xx y NetworkError si falla la red. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: { 'accept-language': lang } };
  if (body instanceof Blob) {
    init.body = body;
    (init.headers as Record<string, string>)['content-type'] = body.type;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    // El backend exige Content-Type JSON en mutaciones (CSRF; si no, 415), aunque no haya datos.
    init.body = '{}';
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  }
  const start = performance.now();
  const res = await request(path, init);
  // Subir un ticket o una foto tarda lo que tarde la conexión.
  if (!(body instanceof Blob) && performance.now() - start > SLOW_MS) trackHere('slow');
  if (res.status === 204) return undefined as T;
  const data = res.headers.get('content-type')?.includes('application/json') ? await res.json().catch(networkError) : null;
  if (!res.ok) throw new HttpError(res.status, data as ApiError | null);
  return data as T;
}
