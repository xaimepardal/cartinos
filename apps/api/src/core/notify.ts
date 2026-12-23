// Historial de notificaciones (regla 16). Las filas se insertan dentro del batch del cambio que las provoca;
// el envío push va aparte (push.ts), después de la respuesta o desde el cron.
import { LANGS, type Lang, type Text } from '@colegas/shared';
import { stmt, type Db, type Stmt } from './d1.ts';
import type { Registry } from './module.ts';

/** `kind`: los del núcleo o el NotificationKind de cada módulo. `ref`: dato para `where` (`j.value ->> '$.r'`). */
export type NotificationItem = { userId: number; kind: string; title: Text; body: Text; url: string; ref?: number };

/** Idioma de `users u`: el elegido o, si no, el último visto en su dispositivo (regla 38). */
export const LANG_SQL = "coalesce(u.locale, u.locale_seen, 'gl')";

/** H3: límites de texto de un aviso (caracteres), aplicados al guardar y otra vez al cifrar el push. */
export const MAX_NOTICE_TITLE = 120;
export const MAX_NOTICE_BODY = 400;

/** Recorta a `max` caracteres (puntos de código) con "…" al final si sobra. */
export function clampText(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}

export const clampNotice = (title: string, body: string) => ({ title: clampText(title, MAX_NOTICE_TITLE), body: clampText(body, MAX_NOTICE_BODY) });

/**
 * H7: url de aviso = ruta interna de la app ("/…", sin "//" ni "\" y solo con caracteres de las rutas que genera el código),
 * con un fragmento opcional (p. ej. "/product?id=1#vpn").
 */
export const isAppPath = (url: unknown): url is string =>
  typeof url === 'string' && /^\/(?![/\\])[A-Za-z0-9/?=&_.-]*(#[A-Za-z0-9_-]*)?$/.test(url);

export type Notifier = { db: Db; now: () => Date; pushPending: boolean; modules: Registry };

/**
 * Un único INSERT … SELECT FROM json_each con todos los avisos, cada uno en el idioma de quien lo recibe, o null si no hay ninguno. Al actor no se le avisa (null: no hay actor).
 * Los de un tipo que desactivó (regla 42) quedan en el historial como leídos y sin push.
 * `where` (con parámetros desde ?3) permite que el aviso dependa del estado dentro de la transacción.
 */
export function notificationsInsert(
  n: Notifier,
  actorId: number | null,
  items: NotificationItem[],
  opts: { where?: string; params?: unknown[] } = {},
): Stmt | null {
  const rows = items.filter((i) => i.userId !== actorId).map((i) => {
    // Las url las genera el código: una no válida es un error de programación, no de entrada.
    if (!isAppPath(i.url)) throw new Error(`url de aviso no válida: ${i.url}`);
    const texts = Object.fromEntries(LANGS.map((lang) => {
      const { title, body } = clampNotice(i.title(lang), i.body(lang));
      return [lang, [title, body]];
    })) as Record<Lang, [string, string]>;
    return { u: i.userId, k: i.kind, t: texts, l: i.url, r: i.ref, m: n.modules.topicOf(i.kind) };
  });
  if (rows.length === 0) return null;
  n.pushPending = true;
  return stmt(
    n.db,
    `INSERT INTO notifications (user_id, kind, title, body, url, created_at, read_at, pushed_at)
     SELECT j.value ->> '$.u', j.value ->> '$.k', j.value ->> ('$.t.' || j.lang || '[0]'), j.value ->> ('$.t.' || j.lang || '[1]'), j.value ->> '$.l', ?2,
            iif(j.muted, ?2, NULL), iif(j.muted, ?2, NULL)
     FROM (SELECT value, (SELECT ${LANG_SQL} FROM users u WHERE u.id = value ->> '$.u') AS lang,
             EXISTS (SELECT 1 FROM notification_mutes WHERE user_id = value ->> '$.u' AND topic = value ->> '$.m') AS muted FROM json_each(?1)) j WHERE ${opts.where ?? '1'}`,
    JSON.stringify(rows), n.now().toISOString(), ...(opts.params ?? []),
  );
}

/** El mismo aviso a los activos de `userIds` o, con 'all', a todos los activos menos el actor (regla 30). */
export function broadcastInsert(n: Notifier, actorId: number, userIds: number[] | 'all', notice: { kind: string; title: string; body: string; url: string }): Stmt {
  const text = clampNotice(notice.title, notice.body);
  n.pushPending = true;
  return stmt(
    n.db,
    `INSERT INTO notifications (user_id, kind, title, body, url, created_at)
     SELECT u.id, ?6, ?1, ?2, ?7, ?3 FROM users u
     WHERE u.disabled_at IS NULL AND CASE WHEN ?4 IS NULL THEN u.id != ?5 ELSE u.id IN (SELECT value FROM json_each(?4)) END`,
    text.title, text.body, n.now().toISOString(), userIds === 'all' ? null : JSON.stringify(userIds), actorId, notice.kind, notice.url,
  );
}

export const compact = <T>(xs: (T | null | undefined | false)[]): T[] => xs.filter((x): x is T => x !== null && x !== undefined && x !== false);
