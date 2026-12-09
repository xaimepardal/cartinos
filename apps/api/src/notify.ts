// Historial de notificaciones (regla 16). Las filas se insertan dentro del batch del cambio que las provoca;
// el envío push va aparte (push.ts), después de la respuesta o desde el cron.
import type { NotificationKind, Period } from '@cartinos/shared';
import { stmt, type Db, type Stmt } from './d1.ts';

export type NotificationItem = { userId: number; kind: NotificationKind; title: string; body: string; url: string };

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** '2026-12' → 'diciembre 2026' */
export function monthLabel(p: Period): string {
  const [y, m] = p.split('-').map(Number) as [number, number];
  return `${MONTHS[m - 1]} ${y}`;
}

export const productUrl = (id: number) => `/product?id=${id}`;
export const groupUrl = (id: number) => `/group?id=${id}`;

/** Quien recibe y quien pide la escritura; nunca se notifica al actor. */
export type Notifier = { db: Db; now: () => Date; pushPending: boolean };

/**
 * Un único INSERT … SELECT FROM json_each con todos los avisos, o null si no hay ninguno (o todos van al actor).
 * `urlSql` sustituye a la url de cada item por una expresión SQL (p. ej. el id de un producto recién insertado en el mismo batch).
 * `where` (con parámetros desde ?3) permite que el aviso dependa del estado dentro de la transacción.
 */
export function notificationsInsert(
  n: Notifier,
  actorId: number,
  items: NotificationItem[],
  opts: { urlSql?: string; where?: string; params?: unknown[] } = {},
): Stmt | null {
  const rows = items.filter((i) => i.userId !== actorId).map((i) => ({ u: i.userId, k: i.kind, t: i.title, b: i.body, l: i.url }));
  if (rows.length === 0) return null;
  n.pushPending = true;
  return stmt(
    n.db,
    `INSERT INTO notifications (user_id, kind, title, body, url, created_at)
     SELECT j.value ->> '$.u', j.value ->> '$.k', j.value ->> '$.t', j.value ->> '$.b', ${opts.urlSql ?? "j.value ->> '$.l'"}, ?2
     FROM json_each(?1) j WHERE ${opts.where ?? '1'}`,
    JSON.stringify(rows), n.now().toISOString(), ...(opts.params ?? []),
  );
}

export const compact = <T>(xs: (T | null | undefined | false)[]): T[] => xs.filter((x): x is T => x !== null && x !== undefined && x !== false);
