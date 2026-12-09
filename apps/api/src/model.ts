import type { UserPublic } from '@cartinos/shared';

export type UserRow = { id: number; username: string; avatar_updated_at: string | null };

export type ProductRow = {
  id: number;
  owner_id: number;
  name: string;
  monthly_cost_cents: number;
  billing_day: number;
  group_id: number | null;
  image_updated_at: string | null;
  start_period: string;
  archived_at: string | null;
};

export const USER_COLS = 'id, username, avatar_updated_at';

export const toUserPublic = (u: UserRow): UserPublic => ({ id: u.id, username: u.username, avatarVersion: u.avatar_updated_at });

/** Marca de versión para imágenes: el instante actual, pero siempre distinta de la anterior (sirve de ETag). */
export function nextVersion(now: Date, previous: string | null): string {
  const ts = now.toISOString();
  if (previous === null || ts > previous) return ts;
  return new Date(Date.parse(previous) + 1).toISOString();
}

const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));

export const isWebp = (b: Uint8Array): boolean => b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP';
