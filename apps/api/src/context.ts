import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Db } from './db.ts';
import type { Keys } from './crypto.ts';
import type { RateLimiter } from './auth.ts';
import type { UserRow } from './model.ts';
import { HttpError } from './http.ts';

export type AppState = {
  db: Db;
  now: () => Date;
  keys: Keys;
  publicUrl: string;
  secureCookies: boolean;
  trustProxy: boolean;
  limiter: RateLimiter;
};

export type Ctx = {
  app: AppState;
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  user: UserRow | null;
  sessionHash: string | null;
};

export function requireUser(ctx: Ctx): UserRow {
  if (!ctx.user) throw new HttpError(401, 'unauthorized', 'Inicia sesión.');
  return ctx.user;
}

