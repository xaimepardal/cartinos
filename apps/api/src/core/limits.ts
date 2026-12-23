// Uso y límites de la app (reglas 21 y 39): los del panel y el aviso a los administradores cuando se acercan.
import type { AdminSettingsResponse, AppLimits, Text } from '@colegas/shared';
import { all, first, stmt } from './d1.ts';
import { msg } from './i18n.ts';
import type { ModuleEnv } from './module.ts';
import { compact, notificationsInsert } from './notify.ts';
import { LIMITS, limitSql, putSetting, SWITCH_SQL, USERS_SQL } from './settings.ts';
import { totalStorageSql } from './storage.ts';

export async function readSettings({ db, modules, now }: Pick<ModuleEnv, 'db' | 'modules' | 'now'>): Promise<AdminSettingsResponse> {
  const { open, users, storage, tickets, ...limits } = (await first<AppLimits & { open: number; users: number; storage: number; tickets: number }>(db,
    `SELECT ${SWITCH_SQL} AS open, ${USERS_SQL} AS users, ${totalStorageSql(modules)} AS storage,
            (SELECT coalesce(sum(n), 0) FROM ai_usage WHERE day = ?) AS tickets,
            ${LIMITS.map((l) => `${limitSql(l)} AS ${l}`).join(', ')}`, now().toISOString().slice(0, 10)))!;
  return { openRegistration: open === 1, ...limits, usage: { users, storageBytes: storage, ticketsToday: tickets } };
}

const ALERT_AT = 0.9;
/** Hay que bajar de aquí para volver a avisar del mismo límite: rondar el 90 % no debe repetir el aviso. */
const REARM_BELOW = 0.8;

/** Avisa a los administradores al llegar al 90 % de un límite, una vez. En `settings` queda el límite avisado: si cambia, cuenta como otro. */
export async function limitAlerts(env: ModuleEnv): Promise<void> {
  const { db } = env;
  const { usage, maxUsers, totalStorageBytes } = await readSettings(env);
  const checks: { key: string; used: number; limit: number; title: Text; body: Text }[] = [
    {
      key: 'alerted_max_users', used: usage.users, limit: maxUsers, title: msg('Colegas achégase ao máximo de usuarios'),
      body: msg('Hai {used} de {limit}. Podes cambiar o límite en Axustes.', { used: usage.users, limit: maxUsers }),
    },
    {
      key: 'alerted_total_storage', used: usage.storageBytes, limit: totalStorageBytes, title: msg('Colegas está quedando sen espazo'),
      body: msg('Está ocupado o {percent} % do total. Podes cambiar o límite en Axustes.', { percent: Math.floor((usage.storageBytes / totalStorageBytes) * 100) }),
    },
  ];
  for (const { key, used, limit, title, body } of checks) {
    if (used < limit * REARM_BELOW) await stmt(db, 'DELETE FROM settings WHERE key = ?', key).run();
    if (used < limit * ALERT_AT) continue;
    const admins = await all<{ id: number }>(db, 'SELECT id FROM users WHERE is_admin = 1 AND disabled_at IS NULL');
    // La condición va dentro del batch: dos crons a la vez no avisan dos veces.
    await db.batch(compact([
      notificationsInsert(env, null, admins.map((a) => ({ userId: a.id, kind: 'limit_near', title, body, url: '/admin#axustes' })),
        { where: 'NOT EXISTS (SELECT 1 FROM settings WHERE key = ?3 AND value = ?4)', params: [key, String(limit)] }),
      putSetting(db, key, String(limit)),
    ]));
  }
}
