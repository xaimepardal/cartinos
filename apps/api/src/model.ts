import type { UserPublic } from '@cartinos/shared';
import { get, type Db } from './db.ts';

export type UserRow = { id: number; username: string; avatar_updated_at: string | null };

export type ProductRow = {
  id: number;
  owner_id: number;
  name: string;
  monthly_cost_cents: number;
  image_updated_at: string | null;
  start_period: string;
  archived_at: string | null;
};

export const USER_COLS = 'id, username, avatar_updated_at';
export const PRODUCT_COLS = 'id, owner_id, name, monthly_cost_cents, image_updated_at, start_period, archived_at';

export const toUserPublic = (u: UserRow): UserPublic => ({ id: u.id, username: u.username, avatarVersion: u.avatar_updated_at });

export const findUser = (db: Db, id: number): UserRow | undefined => get<UserRow>(db, `SELECT ${USER_COLS} FROM users WHERE id = ?`, id);

/** Marca de versión para imágenes: el instante actual, pero siempre distinta de la anterior (sirve de ETag). */
export function nextVersion(now: Date, previous: string | null): string {
  const ts = now.toISOString();
  if (previous === null || ts > previous) return ts;
  return new Date(Date.parse(previous) + 1).toISOString();
}

export function isWebp(buf: Buffer): boolean {
  return buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
}
