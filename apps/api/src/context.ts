import type { Db } from './d1.ts';
import type { Keys } from './crypto.ts';
import type { RateLimiter } from './auth.ts';
import type { UserRow } from './model.ts';
import { HttpError } from './http.ts';
import type { Vapid } from './webpush.ts';

/** Bindings que necesita la app (worker.ts los tipa con D1Database/Fetcher). */
export type AppEnv = {
  DB: Db;
  ASSETS: { fetch(request: Request): Promise<Response> };
  CARTINOS_SECRET?: string;
  /** Punto P-256 sin comprimir en base64url (var). Sin las dos claves no se envía push. */
  VAPID_PUBLIC_KEY?: string;
  /** Escalar d en base64url (secret). */
  VAPID_PRIVATE_KEY?: string;
  /** mailto: o https: de contacto para los servicios push (var). */
  VAPID_SUBJECT?: string;
};

export type Ctx = {
  db: Db;
  keys: Keys;
  now: () => Date;
  limiter: RateLimiter;
  req: Request;
  url: URL;
  user: UserRow | null;
  sessionHash: string | null;
  /** Lo activa notificationsInsert: tras responder se envían los push pendientes. */
  pushPending: boolean;
  /** Claves VAPID, o null si no hay push configurado. */
  vapid: () => Promise<Vapid | null>;
};

export function requireUser(ctx: Ctx): UserRow {
  if (!ctx.user) throw new HttpError(401, 'unauthorized', 'Inicia sesión.');
  return ctx.user;
}
