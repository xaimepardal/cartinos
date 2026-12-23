// Regla 37: condicións de uso, bloqueos e denuncias. Retirar un contido quita o texto e os ficheiros pero conserva importes e
// votos: non descadra as contas de ninguén.
import {
  isReportReason, MAX_REPORT_DETAILS, MAX_REPORTS_PER_DAY, normalizeUsername, REPORT_REASONS, TERMS_VERSION,
  type AdminReport, type AdminReportListResponse, type BlockListResponse, type ReportOutcome, type ReportReason, type ReportType, type Text,
} from '@colegas/shared';
import { requireAdmin, requireUser, type Ctx } from './context.ts';
import { all, first, run, stmt, type Db, type Stmt } from './d1.ts';
import { removeFiles } from './files.ts';
import { HttpError, isUniqueViolation, notFound, readJson, type Router } from './http.ts';
import { toUserPublic, USER_COLS, type UserRow } from './model.ts';
import type { Registry } from './module.ts';
import { compact, notificationsInsert } from './notify.ts';
import { INVITATIONS_URL } from './invitations.ts';
import { msg } from './i18n.ts';

const reasonText = (reason: ReportReason): Text => (lang) => REPORT_REASONS[reason](lang).toLowerCase();

/** a e b vense nalgún módulo ou hai unha invitación entre eles. */
const related = (modules: Registry, a: string, b: string) => `(${[
  ...modules.list.flatMap((m) => m.related?.(a, b) ?? []),
  `EXISTS (SELECT 1 FROM invitations WHERE (user_id, invited_by) IN (VALUES (${a}, ${b}), (${b}, ${a})))`,
].join(' OR ')})`;

/** Autor e texto do denunciado, só se ?1 o ve. ?2: id. As persoas son do núcleo; o contido, de cada módulo. */
const findSql = (modules: Registry, type: ReportType): string | undefined => (type === 'user'
  ? `SELECT id AS author, username AS label FROM users WHERE id = ?2 AND deleted_at IS NULL AND ${related(modules, '?1', '?2')}`
  : modules.reports[type]?.find);

type ReportRow = {
  id: number; type: ReportType; target_id: number; label: string; reason: ReportReason; details: string; created_at: string;
  resolved_at: string | null; outcome: ReportOutcome | null; url_id: number | null;
  reporter_id: number; reporter: string; reporter_avatar: string | null; author_id: number; author: string; author_avatar: string | null;
};
const reportSql = (modules: Registry) => {
  const other = Object.entries(modules.reports).filter(([, t]) => t.urlId);
  const urlId = other.length === 0 ? 'r.target_id' : `CASE r.type ${other.map(([type, t]) => `WHEN '${type}' THEN ${t.urlId}`).join(' ')} ELSE r.target_id END`;
  return `SELECT r.*, a.username AS author, a.avatar_updated_at AS author_avatar, u.username AS reporter, u.avatar_updated_at AS reporter_avatar,
            ${urlId} AS url_id
          FROM reports r JOIN users a ON a.id = r.author_id JOIN users u ON u.id = r.reporter_id`;
};

const toReport = (modules: Registry, r: ReportRow): AdminReport => ({
  id: r.id, type: r.type, label: r.label, reason: r.reason, details: r.details, createdAt: r.created_at, resolvedAt: r.resolved_at, outcome: r.outcome,
  reporter: toUserPublic({ id: r.reporter_id, username: r.reporter, avatar_updated_at: r.reporter_avatar }),
  author: toUserPublic({ id: r.author_id, username: r.author, avatar_updated_at: r.author_avatar }),
  url: r.url_id === null ? null : modules.reports[r.type]?.url(r.url_id) ?? null,
});

const RESULT: Record<ReportOutcome, Text> = {
  dismissed: msg('Non atopamos que incumpra as condicións de uso.'),
  removed: msg('Retiramos o contido.'),
  actioned: msg('Tomamos medidas.'),
};

export const acceptTerms = (db: Db, userId: number, now: Date): Stmt =>
  stmt(db, 'UPDATE users SET terms_version = ?, terms_accepted_at = ? WHERE id = ?', TERMS_VERSION, now.toISOString(), userId);

export function moderationRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/me/terms', async (ctx) => {
    const user = requireUser(ctx);
    if ((await readJson(ctx.req)).version !== TERMS_VERSION) {
      throw new HttpError(409, 'terms_outdated', msg('As condicións cambiaron. Recarga a páxina para ver as novas.'));
    }
    await acceptTerms(ctx.db, user.id, ctx.now()).run();
    return { status: 204 };
  });

  // ---- Bloqueos ----

  router.add('GET', '/api/blocks', async (ctx) => {
    const user = requireUser(ctx);
    const users = await all<UserRow>(ctx.db,
      `SELECT ${USER_COLS} FROM users WHERE id IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?) ORDER BY username`, user.id);
    return { json: { users: users.map(toUserPublic) } satisfies BlockListResponse };
  });

  router.add('POST', '/api/blocks', async (ctx) => {
    const user = requireUser(ctx);
    const { username } = await readJson(ctx.req);
    const { db } = ctx;
    // Quen non quere invitacións só se atopa se xa hai relación: se non, isto revelaría que existe.
    const target = typeof username !== 'string' ? null : await first<UserRow>(db,
      `SELECT ${USER_COLS} FROM users u WHERE username = ?2 AND deleted_at IS NULL AND (hidden = 0 OR ${related(ctx.modules, '?1', 'u.id')})`,
      user.id, normalizeUsername(username));
    if (!target) throw new HttpError(400, 'unknown_user', msg('Non hai ninguén con ese nome.'), 'username');
    if (target.id === user.id) throw new HttpError(400, 'self', msg('Non podes bloquearte a ti.'), 'username');
    await db.batch([
      stmt(db, 'INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', user.id, target.id, ctx.now().toISOString()),
      stmt(db, 'DELETE FROM invitations WHERE (user_id, invited_by) IN (VALUES (?1, ?2), (?2, ?1))', user.id, target.id),
    ]);
    return { status: 201, json: toUserPublic(target) };
  });

  router.add('DELETE', '/api/blocks/:userId', async (ctx, { userId }) => {
    const user = requireUser(ctx);
    await run(ctx.db, 'DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', user.id, userId!);
    return { status: 204 };
  });

  // ---- Denuncias ----

  router.add('POST', '/api/reports', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const type = body.type as ReportType;
    const find = typeof type === 'string' ? findSql(ctx.modules, type) : undefined;
    if (!find || !Number.isSafeInteger(body.id)) throw new HttpError(400, 'invalid_target', msg('Denuncia non válida.'));
    if (!isReportReason(body.reason)) throw new HttpError(400, 'invalid_reason', msg('Escolle un motivo.'), 'reason');
    const details = typeof body.details === 'string' ? body.details.trim() : '';
    if (details.length > MAX_REPORT_DETAILS) throw new HttpError(400, 'invalid_details', msg('Como moito {n} caracteres.', { n: MAX_REPORT_DETAILS }), 'details');
    const { db } = ctx;
    const target = await first<{ author: number; label: string }>(db, find, user.id, body.id);
    if (!target) throw notFound();
    if (target.author === user.id) throw new HttpError(400, 'own_content', msg('Isto é teu: podes cambialo ou borralo ti.'));
    const now = ctx.now();
    const admins = await all<{ id: number }>(db, 'SELECT id FROM users WHERE is_admin = 1 AND disabled_at IS NULL');
    let inserted;
    try {
      [inserted] = await db.batch(compact([
        stmt(db, `INSERT INTO reports (reporter_id, type, target_id, author_id, label, reason, details, created_at)
                  SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE (SELECT count(*) FROM reports WHERE reporter_id = ?1 AND created_at > ?9) < ?10`,
          user.id, type, body.id, target.author, target.label, body.reason, details, now.toISOString(),
          new Date(now.getTime() - 24 * 3600_000).toISOString(), MAX_REPORTS_PER_DAY),
        notificationsInsert(ctx, user.id, admins.map((a) => ({
          userId: a.id, kind: 'report_received', url: '/admin#denuncias', title: msg('Nova denuncia'),
          body: msg('{user} denunciou «{label}»: {reason}.', { user: user.username, label: target.label, reason: reasonText(body.reason as ReportReason) }),
        })), { where: 'EXISTS (SELECT 1 FROM reports WHERE reporter_id = ?3 AND created_at = ?4)', params: [user.id, now.toISOString()] }),
      ]));
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'already_reported', msg('Xa o denunciaches. Avisarémoste cando o revisemos.'));
      throw err;
    }
    if (inserted!.meta.changes === 0) throw new HttpError(429, 'too_many_reports', msg('Enviaches moitas denuncias hoxe. Téntao mañá.'));
    return { status: 201, json: {} };
  });

  router.add('GET', '/api/admin/reports', async (ctx) => {
    requireAdmin(ctx);
    const rows = await all<ReportRow>(ctx.db, `${reportSql(ctx.modules)} ORDER BY r.resolved_at IS NOT NULL, r.resolved_at DESC, r.id LIMIT 200`);
    return { json: { reports: rows.map((r) => toReport(ctx.modules, r)) } satisfies AdminReportListResponse };
  });

  router.add('POST', '/api/admin/reports/:id/resolve', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    const { outcome } = await readJson(ctx.req);
    if (outcome !== 'dismissed' && outcome !== 'removed' && outcome !== 'actioned') throw new HttpError(400, 'invalid_outcome', msg('Resultado non válido.'), 'outcome');
    const { db } = ctx;
    const r = await first<ReportRow>(db, `${reportSql(ctx.modules)} WHERE r.id = ?`, id!);
    if (!r) throw notFound(msg('Denuncia non atopada.'));
    if (r.resolved_at !== null) throw new HttpError(409, 'already_resolved', msg('Esta denuncia xa está revisada.'));
    const remove = outcome === 'removed';
    const target = ctx.modules.reports[r.type];
    if (remove && !target) throw new HttpError(400, 'invalid_outcome', msg('Cambia o nome, a foto ou desactiva a conta en Usuarios.'), 'outcome');
    // Retirar o contido resolve tamén as demais denuncias sobre el.
    const same = remove
      ? await all<{ id: number; reporter_id: number }>(db, 'SELECT id, reporter_id FROM reports WHERE type = ? AND target_id = ? AND resolved_at IS NULL', r.type, r.target_id)
      : [r];
    await db.batch(compact([
      ...(remove ? [target!.remove].flat().map((sql) => stmt(db, sql, msg('Contido retirado')(ctx.lang), r.target_id)) : []),
      stmt(db, 'UPDATE reports SET resolved_at = ?, resolved_by = ?, outcome = ? WHERE resolved_at IS NULL AND id IN (SELECT value FROM json_each(?))',
        ctx.now().toISOString(), admin.id, outcome, JSON.stringify(same.map((s) => s.id))),
      notificationsInsert(ctx, admin.id, [
        ...same.map((s) => ({
          userId: s.reporter_id, kind: 'report_resolved', url: INVITATIONS_URL, title: msg('Revisamos a túa denuncia'), body: msg('«{label}»: {result}', { label: r.label, result: RESULT[outcome] }),
        })),
        ...(remove ? [{
          userId: r.author_id, kind: 'content_removed', url: '/condicions', title: msg('Retiramos contido teu'),
          body: msg('«{label}» incumpre as condicións de uso ({reason}). Se non estás de acordo, escríbenos: o contacto está nas condicións.', { label: r.label, reason: reasonText(r.reason) }),
        }] : []),
      ]),
    ]));
    if (remove) await removeFiles(ctx, target!.files?.(r.target_id) ?? []);
    return { status: 204 };
  });
}
