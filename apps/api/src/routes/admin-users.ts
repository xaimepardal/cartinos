// Regla 20: ficha de un usuario para el admin, con todo lo suyo. Aquí solo lo que no tiene ruta propia: los cargos, productos,
// botes, calendarios e invitaciones se corrigen en las suyas, que ya dejan pasar al admin (reglas 19, 32, 33 y 35).
import type {
  AdminCharge, AdminChargeListResponse, AdminPushDevice, AdminSession, AdminUserDetail,
} from '@colegas/shared';
import { requireAdmin, type Ctx } from '../context.ts';
import { first, run, stmt } from '../d1.ts';
import { HttpError, notFound, type Router } from '../http.ts';
import { readSync, syncWrites, toCharge, type ChargeViewRow } from '../ledger.ts';
import { toUserPublic } from '../model.ts';
import { toPasskey, type PasskeyRow } from '../passkeys.ts';
import { adminUser, userNotFound } from './admin.ts';
import { calendarsOf } from './calendars.ts';
import { adminInvitationsOf } from './invitations.ts';
import { notificationPage } from './notifications.ts';
import { potsOf } from './pots.ts';
import { summaryOf } from './users.ts';

const CHARGES_PAGE = 50;

/** Lo que el admin borra de un usuario por su id. Las sesiones no tienen id propio: se usa el rowid. */
const ITEMS = {
  sessions: { table: 'sessions', id: 'rowid' },
  passkeys: { table: 'passkeys', id: 'id' },
  push: { table: 'push_subscriptions', id: 'id' },
  notifications: { table: 'notifications', id: 'id' },
} as const;

type AdminChargeRow = ChargeViewRow & {
  product_id: number; product: string; image_updated_at: string | null; archived: number;
  owner_id: number; owner: string; owner_avatar: string | null;
};

async function requireTarget(ctx: Ctx, id: number): Promise<void> {
  if (!await first(ctx.db, 'SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL', id)) throw userNotFound();
}

export function adminUserRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/admin/users/:id', async (ctx, { id }) => {
    requireAdmin(ctx);
    const { db } = ctx;
    await requireTarget(ctx, id!);
    // Primero el resumen: deja al día los cargos que suma adminUser.
    const summary = await summaryOf(ctx, id!);
    const user = await adminUser(ctx, id!);
    const [sessions, passkeys, push] = await db.batch([
      stmt(db, `SELECT rowid AS id, created_at, last_seen_at, user_agent, token_hash = ?2 AS current
                FROM sessions WHERE user_id = ?1 ORDER BY last_seen_at DESC`, id!, ctx.sessionHash),
      stmt(db, 'SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY id', id!),
      stmt(db, 'SELECT id, endpoint, created_at FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC', id!),
    ]);
    const json: AdminUserDetail = {
      user,
      sessions: (sessions!.results as { id: number; created_at: string; last_seen_at: string; user_agent: string | null; current: number }[])
        .map((s): AdminSession => ({ id: s.id, createdAt: s.created_at, lastSeenAt: s.last_seen_at, userAgent: s.user_agent, current: s.current === 1 })),
      passkeys: (passkeys!.results as PasskeyRow[]).map(toPasskey),
      pushDevices: (push!.results as { id: number; endpoint: string; created_at: string }[])
        .map((p): AdminPushDevice => ({ id: p.id, service: new URL(p.endpoint).hostname, createdAt: p.created_at })),
      summary,
      pots: await potsOf(ctx, id!, false),
      calendars: await calendarsOf(ctx, id!),
      invitations: await adminInvitationsOf(ctx, id!),
    };
    return { json };
  });

  router.add('GET', '/api/admin/users/:id/charges', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    const { db } = ctx;
    const params = ctx.url.searchParams;
    const offset = params.get('offset') ?? '0';
    if (!/^\d{1,6}$/.test(offset)) throw new HttpError(400, 'invalid_offset', 'Parámetro offset non válido.', 'offset');
    await requireTarget(ctx, id!);
    const now = ctx.now();
    const results = await db.batch([
      ...syncWrites(db, await readSync(db, id!, now), now),
      stmt(db, `SELECT c.id, c.period, c.amount_cents, c.paid_cents, c.from_credit_cents, c.paid_at, c.paid_marked_by,
                       m.username AS marker, m.avatar_updated_at AS marker_avatar,
                       p.id AS product_id, p.name AS product, p.image_updated_at, p.archived_at IS NOT NULL AS archived,
                       o.id AS owner_id, o.username AS owner, o.avatar_updated_at AS owner_avatar
                FROM charges c JOIN shares s ON s.id = c.share_id JOIN products p ON p.id = s.product_id
                JOIN users o ON o.id = p.owner_id LEFT JOIN users m ON m.id = c.paid_marked_by
                WHERE s.user_id = ?1 AND (?2 = 0 OR (c.paid_at IS NULL AND c.amount_cents > c.paid_cents))
                ORDER BY (c.paid_at IS NULL AND c.amount_cents > c.paid_cents) DESC, c.period DESC, c.id DESC LIMIT ?3 OFFSET ?4`,
        id!, params.get('pending') === '1' ? 1 : 0, CHARGES_PAGE + 1, Number(offset)),
    ]);
    const rows = results.at(-1)!.results as AdminChargeRow[];
    const charges = rows.slice(0, CHARGES_PAGE).map((r): AdminCharge => ({
      ...toCharge(r, true, admin.id),
      product: { id: r.product_id, name: r.product, imageVersion: r.image_updated_at, archived: r.archived === 1 },
      owner: toUserPublic({ id: r.owner_id, username: r.owner, avatar_updated_at: r.owner_avatar }),
    }));
    return { json: { charges, hasMore: rows.length > CHARGES_PAGE } satisfies AdminChargeListResponse };
  });

  router.add('GET', '/api/admin/users/:id/notifications', async (ctx, { id }) => {
    requireAdmin(ctx);
    await requireTarget(ctx, id!);
    return { json: await notificationPage(ctx, id!) };
  });

  router.add('DELETE', '/api/admin/users/:id/sessions', async (ctx, { id }) => {
    requireAdmin(ctx);
    await run(ctx.db, 'DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', id!, ctx.sessionHash);
    return { status: 204 };
  });

  for (const [path, { table, id: key }] of Object.entries(ITEMS)) {
    router.add('DELETE', `/api/admin/users/:id/${path}/:itemId`, async (ctx, { id, itemId }) => {
      requireAdmin(ctx);
      const { changes } = await run(ctx.db, `DELETE FROM ${table} WHERE ${key} = ? AND user_id = ?`, itemId!, id!);
      if (changes === 0) throw notFound('Xa non existe.');
      return { status: 204 };
    });
  }
}
