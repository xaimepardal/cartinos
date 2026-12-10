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

/** H3: límites de texto de un aviso (caracteres), aplicados al guardar y otra vez al cifrar el push. */
export const MAX_NOTICE_TITLE = 120;
export const MAX_NOTICE_BODY = 400;

/** Recorta a `max` caracteres (puntos de código) con "…" al final si sobra. */
export function clampText(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}

export const clampNotice = (title: string, body: string) => ({ title: clampText(title, MAX_NOTICE_TITLE), body: clampText(body, MAX_NOTICE_BODY) });

/** H7: url de aviso = ruta interna de la app ("/…", sin "//" ni "\" y solo con caracteres de las rutas que genera el código). */
export const isAppPath = (url: unknown): url is string => typeof url === 'string' && /^\/(?![/\\])[A-Za-z0-9/?=&_.-]*$/.test(url);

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
  const rows = items.filter((i) => i.userId !== actorId).map((i) => {
    // Las url las genera el código: una no válida es un error de programación, no de entrada.
    if (!opts.urlSql && !isAppPath(i.url)) throw new Error(`url de aviso no válida: ${i.url}`);
    const text = clampNotice(i.title, i.body);
    return { u: i.userId, k: i.kind, t: text.title, b: text.body, l: i.url };
  });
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
