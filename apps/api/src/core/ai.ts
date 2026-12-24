// Workers AI con cuota diaria por usuario y de toda la app (regla 43). El plan gratuito da 10 000 neuronas al día (00:00 UTC).
import type { AiQuota } from '@colegas/shared';
import type { AppEnv, Ctx } from './context.ts';
import { first, run, stmt } from './d1.ts';
import { HttpError } from './http.ts';
import { msg } from './i18n.ts';
import { limitSql, putSetting } from './settings.ts';

/** Subconjunto de Ai (worker.ts). */
export interface AiRunner {
  run(model: string, input: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
}

/** El binding o, solo en local, la IA de mentira de scripts/dev-mail.ts. */
export const aiRunner = (env: AppEnv): AiRunner | null => (env.AI_URL
  ? { run: async (_model, input) => (await fetch(env.AI_URL!, { method: 'POST', body: JSON.stringify(input) })).json() }
  : env.AI ?? null);

/** Día en el que Cloudflare dijo que no queda cuota. */
export const AI_OFF_KEY = 'ai_off_day';
const TIMEOUT_MS = 60_000;

const dayOf = (ctx: Ctx) => ctx.now().toISOString().slice(0, 10);
/** ?1: día; ?2: usuario. */
const TOTAL_SQL = '(SELECT coalesce(sum(n), 0) FROM ai_usage WHERE day = ?1)';
const MINE_SQL = 'coalesce((SELECT n FROM ai_usage WHERE day = ?1 AND user_id = ?2), 0)';
const OFF_SQL = `EXISTS (SELECT 1 FROM settings WHERE key = '${AI_OFF_KEY}' AND value = ?1)`;

export async function aiQuota(ctx: Ctx, userId: number): Promise<AiQuota> {
  const r = (await first<{ off: number; total: number; mine: number; max: number; each: number }>(ctx.db,
    `SELECT ${OFF_SQL} AS off, ${TOTAL_SQL} AS total, ${MINE_SQL} AS mine, ${limitSql('ticketsPerDay')} AS max, ${limitSql('ticketsPerUser')} AS each`,
    dayOf(ctx), userId))!;
  if (!ctx.ai || r.off || r.each === 0 || r.total >= r.max) return { state: 'off', left: 0, perUser: r.each };
  return { state: r.mine >= r.each ? 'user_limit' : 'ok', left: Math.max(0, r.each - r.mine), perUser: r.each };
}

const offError = () => new HttpError(503, 'ai_off', msg('A lectura de tickets está desactivada temporalmente polos límites de uso da app. Podes escribir o gasto á man.'));

/** Cloudflare no lo permite (y no es un fallo puntual): cuota diaria agotada, o la cuenta no puede usar el modelo. */
const isQuota = (err: unknown) => /\b(3036|4006)\b|free allocation/i.test(String(err));
const isBlocked = (err: unknown) => /\b(3023|3041|5018|5035)\b/.test(String(err));

/** Ejecuta el modelo contando una lectura. Si falla Cloudflare, no cuenta. */
export async function runAi(ctx: Ctx, userId: number, model: string, input: Record<string, unknown>): Promise<unknown> {
  const { ai, db } = ctx;
  const day = dayOf(ctx);
  if (!ai) throw offError();
  // Se reserva antes y en una sola sentencia: dos lecturas a la vez no pueden pasar del límite.
  const [, reserved] = await db.batch([
    stmt(db, 'DELETE FROM ai_usage WHERE day < ?', day),
    stmt(db, `INSERT INTO ai_usage (day, user_id, n) SELECT ?1, ?2, 1
              WHERE NOT ${OFF_SQL} AND ${TOTAL_SQL} < ${limitSql('ticketsPerDay')} AND ${MINE_SQL} < ${limitSql('ticketsPerUser')}
              ON CONFLICT (day, user_id) DO UPDATE SET n = n + 1`, day, userId),
  ]);
  if (reserved!.meta.changes === 0) {
    const { state, perUser } = await aiQuota(ctx, userId);
    throw state === 'user_limit' ? new HttpError(429, 'ai_user_limit', msg('Xa liches {n} tickets hoxe, o máximo por persoa. Podes escribir o gasto á man.', { n: perUser })) : offError();
  }
  try {
    return await ai.run(model, input, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    console.error('ia:', err);
    await run(db, 'UPDATE ai_usage SET n = n - 1 WHERE day = ? AND user_id = ? AND n > 0', day, userId);
    if (isQuota(err)) await putSetting(db, AI_OFF_KEY, day).run();
    if (isQuota(err) || isBlocked(err)) throw offError();
    throw new HttpError(503, 'ai_busy', msg('Agora non se puido ler o ticket. Téntao de novo nun momento.'));
  }
}
