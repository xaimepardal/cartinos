// Cargos de un usuario para el admin (regla 20).
import type { AdminCharge, AdminChargeListResponse } from '@colegas/shared/subs';
import { requireTarget } from '../../core/admin-users.ts';
import { requireAdmin, type Ctx } from '../../core/context.ts';
import { stmt } from '../../core/d1.ts';
import { HttpError, type Router } from '../../core/http.ts';
import { toUserPublic } from '../../core/model.ts';
import { readSync, syncWrites, toCharge, type ChargeViewRow } from './ledger.ts';
import { msg } from './i18n.ts';

const CHARGES_PAGE = 50;

type AdminChargeRow = ChargeViewRow & {
  product_id: number; product: string; image_updated_at: string | null; archived: number;
  owner_id: number; owner: string; owner_avatar: string | null;
};

export function adminChargeRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/admin/users/:id/charges', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    const { db } = ctx;
    const params = ctx.url.searchParams;
    const offset = params.get('offset') ?? '0';
    if (!/^\d{1,6}$/.test(offset)) throw new HttpError(400, 'invalid_offset', msg('Parámetro offset non válido.'), 'offset');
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
}
