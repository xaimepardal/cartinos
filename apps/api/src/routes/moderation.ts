// Regla 37: condicións de uso, bloqueos e denuncias.
import {
  isReportReason, MAX_REPORT_DETAILS, MAX_REPORTS_PER_DAY, normalizeUsername, REPORT_REASONS, REPORT_TYPES, TERMS_VERSION,
  type AdminReport, type AdminReportListResponse, type BlockListResponse, type ReportOutcome, type ReportReason, type ReportType,
} from '@colegas/shared';
import { requireAdmin, requireUser, type Ctx } from '../context.ts';
import { all, first, run, stmt, type Db, type Stmt } from '../d1.ts';
import { removeFiles, ticketKey } from '../files.ts';
import { HttpError, isUniqueViolation, notFound, readJson, type Router } from '../http.ts';
import { toUserPublic, USER_COLS, type UserRow } from '../model.ts';
import { compact, notificationsInsert, productUrl } from '../notify.ts';
import { calendarUrl } from './calendars.ts';
import { INVITATIONS_URL } from './invitations.ts';
import { potUrl } from './pots.ts';

const REMOVED = 'Contido retirado';

/** a e b comparten algo ou hai unha invitación entre eles. Nun produto só se ven co propietario (regla 9), agás que `a` o administre (regla 36). */
const related = (a: string, b: string) => `(
  EXISTS (SELECT 1 FROM products p JOIN shares s ON s.product_id = p.id WHERE (p.owner_id, s.user_id) IN (VALUES (${a}, ${b}), (${b}, ${a})))
  OR EXISTS (SELECT 1 FROM product_admins pa JOIN shares s USING (product_id) WHERE pa.user_id = ${a} AND s.user_id = ${b})
  OR EXISTS (SELECT 1 FROM calendar_members a JOIN calendar_members b USING (calendar_id) WHERE a.user_id = ${a} AND b.user_id = ${b})
  OR EXISTS (SELECT 1 FROM pot_members a JOIN pot_members b USING (pot_id) WHERE a.user_id = ${a} AND b.user_id = ${b})
  OR EXISTS (SELECT 1 FROM invitations WHERE (user_id, invited_by) IN (VALUES (${a}, ${b}), (${b}, ${a}))))`;

const invited = (col: string) => `EXISTS (SELECT 1 FROM invitations i WHERE i.${col} = t.id AND i.user_id = ?1)`;
const member = (table: string, col: string, id: string) => `EXISTS (SELECT 1 FROM ${table} m WHERE m.${col} = ${id} AND m.user_id = ?1)`;

/** Autor e texto de cada tipo, só se ?1 o ve. ?2: id. */
const TARGET: Record<ReportType, string> = {
  user: `SELECT id AS author, username AS label FROM users WHERE id = ?2 AND deleted_at IS NULL AND ${related('?1', '?2')}`,
  product: `SELECT t.owner_id AS author, t.name AS label FROM products t WHERE t.id = ?2
            AND (t.owner_id = ?1 OR ${member('shares', 'product_id', 't.id')} OR ${invited('product_id')})`,
  calendar: `SELECT t.created_by AS author, t.name AS label FROM calendars t WHERE t.id = ?2
             AND (${member('calendar_members', 'calendar_id', 't.id')} OR ${invited('calendar_id')})`,
  meetup: `SELECT t.proposed_by AS author, t.title AS label FROM meetups t WHERE t.id = ?2 AND ${member('calendar_members', 'calendar_id', 't.calendar_id')}`,
  pot: `SELECT t.created_by AS author, t.name AS label FROM pots t WHERE t.id = ?2
        AND (${member('pot_members', 'pot_id', 't.id')} OR ${invited('pot_id')})`,
  expense: `SELECT t.created_by AS author, t.title AS label FROM pot_expenses t JOIN pots p ON p.id = t.pot_id
            WHERE t.id = ?2 AND t.kind = 'expense' AND ${member('pot_members', 'pot_id', 'p.id')}
              AND (p.visibility = 'public' OR t.paid_by = ?1 OR EXISTS (SELECT 1 FROM pot_splits s WHERE s.expense_id = t.id AND s.user_id = ?1))`,
};

/** Retirar o contido quita o texto e os ficheiros pero conserva importes e votos: non descadra as contas de ninguén. */
const REMOVE: Record<Exclude<ReportType, 'user'>, string> = {
  product: 'UPDATE products SET name = ?1, image = NULL, image_mime = NULL, image_updated_at = NULL WHERE id = ?2',
  calendar: 'UPDATE calendars SET name = ?1 WHERE id = ?2',
  meetup: 'UPDATE meetups SET title = ?1 WHERE id = ?2',
  pot: 'UPDATE pots SET name = ?1 WHERE id = ?2',
  expense: 'UPDATE pot_expenses SET title = ?1, ticket_type = NULL WHERE id = ?2',
};

type ReportRow = {
  id: number; type: ReportType; target_id: number; label: string; reason: ReportReason; details: string; created_at: string;
  resolved_at: string | null; outcome: ReportOutcome | null; pot_id: number | null; calendar_id: number | null;
  reporter_id: number; reporter: string; reporter_avatar: string | null; author_id: number; author: string; author_avatar: string | null;
};
const REPORT_SQL = `SELECT r.*, a.username AS author, a.avatar_updated_at AS author_avatar, u.username AS reporter, u.avatar_updated_at AS reporter_avatar,
    (SELECT pot_id FROM pot_expenses e WHERE r.type = 'expense' AND e.id = r.target_id) AS pot_id,
    (SELECT calendar_id FROM meetups m WHERE r.type = 'meetup' AND m.id = r.target_id) AS calendar_id
  FROM reports r JOIN users a ON a.id = r.author_id JOIN users u ON u.id = r.reporter_id`;

function reportUrl(r: ReportRow): string | null {
  if (r.type === 'product') return productUrl(r.target_id);
  if (r.type === 'pot') return potUrl(r.target_id);
  if (r.type === 'calendar') return calendarUrl(r.target_id);
  if (r.calendar_id !== null) return calendarUrl(r.calendar_id);
  return r.pot_id === null ? null : potUrl(r.pot_id);
}

const toReport = (r: ReportRow): AdminReport => ({
  id: r.id, type: r.type, label: r.label, reason: r.reason, details: r.details, createdAt: r.created_at, resolvedAt: r.resolved_at, outcome: r.outcome,
  reporter: toUserPublic({ id: r.reporter_id, username: r.reporter, avatar_updated_at: r.reporter_avatar }),
  author: toUserPublic({ id: r.author_id, username: r.author, avatar_updated_at: r.author_avatar }),
  url: reportUrl(r),
});

const RESULT: Record<ReportOutcome, string> = {
  dismissed: 'Non atopamos que incumpra as condicións de uso.',
  removed: 'Retiramos o contido.',
  actioned: 'Tomamos medidas.',
};

export const acceptTerms = (db: Db, userId: number, now: Date): Stmt =>
  stmt(db, 'UPDATE users SET terms_version = ?, terms_accepted_at = ? WHERE id = ?', TERMS_VERSION, now.toISOString(), userId);

export function moderationRoutes(router: Router<Ctx>): void {
  router.add('POST', '/api/me/terms', async (ctx) => {
    const user = requireUser(ctx);
    if ((await readJson(ctx.req)).version !== TERMS_VERSION) {
      throw new HttpError(409, 'terms_outdated', 'As condicións cambiaron. Recarga a páxina para ver as novas.');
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
      `SELECT ${USER_COLS} FROM users u WHERE username = ?2 AND deleted_at IS NULL AND (hidden = 0 OR ${related('?1', 'u.id')})`,
      user.id, normalizeUsername(username));
    if (!target) throw new HttpError(400, 'unknown_user', 'Non hai ninguén con ese nome.', 'username');
    if (target.id === user.id) throw new HttpError(400, 'self', 'Non podes bloquearte a ti.', 'username');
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
    const type = REPORT_TYPES.find((t) => t === body.type);
    if (!type || !Number.isSafeInteger(body.id)) throw new HttpError(400, 'invalid_target', 'Denuncia non válida.');
    if (!isReportReason(body.reason)) throw new HttpError(400, 'invalid_reason', 'Escolle un motivo.', 'reason');
    const details = typeof body.details === 'string' ? body.details.trim() : '';
    if (details.length > MAX_REPORT_DETAILS) throw new HttpError(400, 'invalid_details', `Como moito ${MAX_REPORT_DETAILS} caracteres.`, 'details');
    const { db } = ctx;
    const target = await first<{ author: number; label: string }>(db, TARGET[type], user.id, body.id);
    if (!target) throw notFound();
    if (target.author === user.id) throw new HttpError(400, 'own_content', 'Isto é teu: podes cambialo ou borralo ti.');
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
          userId: a.id, kind: 'report_received', url: '/admin#denuncias', title: 'Nova denuncia',
          body: `${user.username} denunciou «${target.label}»: ${REPORT_REASONS[body.reason as ReportReason].toLowerCase()}.`,
        })), { where: 'EXISTS (SELECT 1 FROM reports WHERE reporter_id = ?3 AND created_at = ?4)', params: [user.id, now.toISOString()] }),
      ]));
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'already_reported', 'Xa o denunciaches. Avisarémoste cando o revisemos.');
      throw err;
    }
    if (inserted!.meta.changes === 0) throw new HttpError(429, 'too_many_reports', 'Enviaches moitas denuncias hoxe. Téntao mañá.');
    return { status: 201, json: {} };
  });

  router.add('GET', '/api/admin/reports', async (ctx) => {
    requireAdmin(ctx);
    const rows = await all<ReportRow>(ctx.db, `${REPORT_SQL} ORDER BY r.resolved_at IS NOT NULL, r.resolved_at DESC, r.id LIMIT 200`);
    return { json: { reports: rows.map(toReport) } satisfies AdminReportListResponse };
  });

  router.add('POST', '/api/admin/reports/:id/resolve', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    const { outcome } = await readJson(ctx.req);
    if (outcome !== 'dismissed' && outcome !== 'removed' && outcome !== 'actioned') throw new HttpError(400, 'invalid_outcome', 'Resultado non válido.', 'outcome');
    const { db } = ctx;
    const r = await first<ReportRow>(db, `${REPORT_SQL} WHERE r.id = ?`, id!);
    if (!r) throw notFound('Denuncia non atopada.');
    if (r.resolved_at !== null) throw new HttpError(409, 'already_resolved', 'Esta denuncia xa está revisada.');
    const remove = outcome === 'removed';
    if (remove && r.type === 'user') throw new HttpError(400, 'invalid_outcome', 'Cambia o nome, a foto ou desactiva a conta en Usuarios.', 'outcome');
    // Retirar o contido resolve tamén as demais denuncias sobre el.
    const same = remove
      ? await all<{ id: number; reporter_id: number }>(db, 'SELECT id, reporter_id FROM reports WHERE type = ? AND target_id = ? AND resolved_at IS NULL', r.type, r.target_id)
      : [r];
    await db.batch(compact([
      remove && stmt(db, REMOVE[r.type as Exclude<ReportType, 'user'>], REMOVED, r.target_id),
      stmt(db, 'UPDATE reports SET resolved_at = ?, resolved_by = ?, outcome = ? WHERE resolved_at IS NULL AND id IN (SELECT value FROM json_each(?))',
        ctx.now().toISOString(), admin.id, outcome, JSON.stringify(same.map((s) => s.id))),
      notificationsInsert(ctx, admin.id, [
        ...same.map((s) => ({
          userId: s.reporter_id, kind: 'report_resolved' as const, url: INVITATIONS_URL, title: 'Revisamos a túa denuncia', body: `«${r.label}»: ${RESULT[outcome]}`,
        })),
        ...(remove ? [{
          userId: r.author_id, kind: 'content_removed' as const, url: '/condicions', title: 'Retiramos contido teu',
          body: `«${r.label}» incumpre as condicións de uso (${REPORT_REASONS[r.reason].toLowerCase()}). Se non estás de acordo, escríbenos: o contacto está nas condicións.`,
        }] : []),
      ]),
    ]));
    if (remove && r.type === 'expense') await removeFiles(ctx, [ticketKey(r.target_id)]);
    return { status: 204 };
  });
}
