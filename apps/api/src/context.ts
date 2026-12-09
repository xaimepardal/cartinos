import type { Db } from './d1.ts';
import type { Keys } from './crypto.ts';
import type { RateLimiter } from './auth.ts';
import type { UserRow } from './model.ts';
import { HttpError } from './http.ts';

/** Bindings que necesita la app (worker.ts los tipa con D1Database/Fetcher). */
export type AppEnv = {
  DB: Db;
  ASSETS: { fetch(request: Request): Promise<Response> };
  CARTINOS_SECRET?: string;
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
};

export function requireUser(ctx: Ctx): UserRow {
  if (!ctx.user) throw new HttpError(401, 'unauthorized', 'Inicia sesión.');
  return ctx.user;
}
