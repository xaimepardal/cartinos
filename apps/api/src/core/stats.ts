// Contadores por usuario que aporta cada módulo a GET /me y al panel de administración.
import type { Stmt } from './d1.ts';
import type { ModuleEnv, Registry } from './module.ts';

export async function statsSync(env: ModuleEnv, userId: number | null): Promise<Stmt[]> {
  return (await Promise.all(env.modules.list.map((m) => m.userStats?.sync(env, userId) ?? []))).flat();
}

/** Continuación de un SELECT sobre `users u`. */
export const statsColumns = (modules: Registry): string => modules.list.flatMap((m) => (m.userStats ? [`, ${m.userStats.columns}`] : [])).join('');
