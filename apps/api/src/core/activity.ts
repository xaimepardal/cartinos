// Regla 42: cola de actividad de los grupos. Cada cambio inserta un evento en su mismo batch; el cron agrupa los de una misma
// persona en un mismo sitio y cada módulo los convierte en avisos (AppModule.activity).
import { all, stmt, type Db, type Stmt } from './d1.ts';
import type { ActivityEvent, ActivityInfo, ModuleEnv } from './module.ts';
import { compact, notificationsInsert, type NotificationItem } from './notify.ts';

/** Se avisa cuando esa persona lleva este tiempo sin más cambios en el mismo sitio… */
export const DIGEST_DELAY_MS = 10 * 60 * 1000;
/** …o cuando el primero tiene más de esto, aunque siga habiendo actividad. */
export const DIGEST_MAX_WAIT_MS = 30 * 60 * 1000;
export const digestCutoffs = (now: Date): [quiet: string, max: string] =>
  [new Date(now.getTime() - DIGEST_DELAY_MS).toISOString(), new Date(now.getTime() - DIGEST_MAX_WAIT_MS).toISOString()];

/** Topes por ejecución (10 ms de CPU en el plan gratuito); lo que no quepa sale en la siguiente. */
const MAX_GROUPS = 20;
const MAX_DATA_CHARS = 200_000;

export type ActivityInput = {
  scope: string; targetId: number; verb: string; data?: object;
  /** Id o, si se acaba de insertar en el batch, su SQL. */
  ref?: number | string;
  /** Condición SQL sin parámetros. */
  where?: string;
};

export const activityInsert = (env: Pick<ModuleEnv, 'db' | 'now'>, actorId: number, a: ActivityInput): Stmt =>
  stmt(env.db, `INSERT INTO activity_events (actor_id, scope, target_id, verb, ref, data, created_at)
                SELECT ?1, ?2, ?3, ?4, ${a.ref ?? 'NULL'}, ?5, ?6 WHERE ${a.where ?? '1'}`,
    actorId, a.scope, a.targetId, a.verb, JSON.stringify(a.data ?? {}), env.now().toISOString());

/** `ids`: SQL entre paréntesis. Los id se reutilizan: la cola de un grupo borrado no puede pasar a otro. */
export const activityDelete = (db: Db, scope: string, ids: string): Stmt =>
  stmt(db, `DELETE FROM activity_events WHERE target_id IN ${ids} AND scope = ?`, scope);

type GroupRow = { actor_id: number; actor: string; scope: string; target_id: number; info: string | null };
type EventRow = { id: number; actor_id: number; scope: string; target_id: number; verb: string; ref: number | null; data: string };
const keyOf = (r: { actor_id: number; scope: string; target_id: number }) => `${r.actor_id}:${r.scope}:${r.target_id}`;

export async function activityCron(env: ModuleEnv): Promise<{ activity: number }> {
  const { db } = env;
  const sources = env.modules.activity;
  const cutoffs = digestCutoffs(env.now());
  const ready = `SELECT actor_id, scope, target_id, min(id) AS first FROM activity_events GROUP BY actor_id, scope, target_id
                 HAVING max(created_at) <= ?1 OR min(created_at) < ?2 ORDER BY first LIMIT ${MAX_GROUPS}`;
  const events = await all<EventRow>(db,
    `SELECT * FROM (SELECT e.id, e.actor_id, e.scope, e.target_id, e.verb, e.ref, e.data, sum(length(e.data)) OVER (ORDER BY e.id) AS size
       FROM activity_events e JOIN (${ready}) a ON a.actor_id = e.actor_id AND a.scope = e.scope AND a.target_id = e.target_id)
     WHERE size <= ${MAX_DATA_CHARS} ORDER BY id`, ...cutoffs);
  if (events.length === 0) return { activity: 0 };

  const cases = Object.entries(sources).map(([scope, s]) => `WHEN '${scope}' THEN (${s.info})`).join(' ');
  const groups = new Map((await all<GroupRow>(db,
    `SELECT a.actor_id, a.scope, a.target_id, u.username AS actor, ${cases ? `CASE a.scope ${cases} END` : 'NULL'} AS info
     FROM (SELECT DISTINCT actor_id, scope, target_id FROM activity_events WHERE id IN (SELECT value FROM json_each(?))) a
     JOIN users u ON u.id = a.actor_id`, JSON.stringify(events.map((e) => e.id)))).map((g) => [keyOf(g), g]));
  const items: NotificationItem[] = [];
  for (const [key, list] of Map.groupBy(events, keyOf)) {
    const g = groups.get(key);
    if (!g?.info) continue;
    const info = JSON.parse(g.info) as ActivityInfo;
    const digest = sources[g.scope]!.digest({
      targetId: g.target_id, actor: { id: g.actor_id, username: g.actor },
      info: { ...info, members: info.members.filter((m) => m !== g.actor_id) },
      events: list.map((e): ActivityEvent => ({ id: e.id, verb: e.verb, ref: e.ref, data: JSON.parse(e.data) })),
    });
    items.push(...digest.map((i) => ({ ...i, ref: list[0]!.id })));
  }
  // Si otra ejecución ya consumió el grupo, su primer evento no está y no se repite el aviso.
  const results = await db.batch(compact([
    notificationsInsert(env, null, items, { where: "EXISTS (SELECT 1 FROM activity_events WHERE id = j.value ->> '$.r')" }),
    stmt(db, 'DELETE FROM activity_events WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(events.map((e) => e.id))),
  ]));
  return { activity: results.length > 1 ? results[0]!.meta.changes : 0 };
}
