// Regla 20: ficha de un usuario para el admin, con todo lo suyo. Cada módulo añade su parte (AppModule.adminUser) y lo
// suyo se corrige en sus propias rutas, que ya dejan pasar al admin.
import type { AdminPushDevice, AdminSession, AdminUserDetail } from '@colegas/shared';
import { requireAdmin, type Ctx } from './context.ts';
import { first, run, stmt } from './d1.ts';
import { notFound, type Router } from './http.ts';
import { toPasskey, type PasskeyRow } from './passkeys.ts';
import { adminUser, userNotFound } from './admin.ts';
import { adminInvitationsOf } from './invitations.ts';
import { notificationPage, notificationSettings, setNotificationTopic } from './notifications.ts';
import { storageOf } from './storage.ts';
import { msg } from './i18n.ts';

/** Lo que el admin borra de un usuario por su id. Las sesiones no tienen id propio: se usa el rowid. */
const ITEMS = {
  sessions: { table: 'sessions', id: 'rowid' },
  passkeys: { table: 'passkeys', id: 'id' },
  push: { table: 'push_subscriptions', id: 'id' },
  notifications: { table: 'notifications', id: 'id' },
} as const;

export async function requireTarget(ctx: Ctx, id: number): Promise<void> {
  if (!await first(ctx.db, 'SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL', id)) throw userNotFound();
}

export function adminUserRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/admin/users/:id', async (ctx, { id }) => {
    requireAdmin(ctx);
    const { db } = ctx;
    await requireTarget(ctx, id!);
    // Primero los módulos: dejan al día lo que suma adminUser.
    const extra: object[] = [];
    for (const m of ctx.modules.list) if (m.adminUser) extra.push(await m.adminUser(ctx, id!));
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
      storage: await storageOf(ctx, id!),
      invitations: await adminInvitationsOf(ctx, id!),
      ...Object.assign({}, ...extra),
    };
    return { json };
  });

  router.add('GET', '/api/admin/users/:id/notifications', async (ctx, { id }) => {
    requireAdmin(ctx);
    await requireTarget(ctx, id!);
    return { json: await notificationPage(ctx, id!) };
  });

  router.add('GET', '/api/admin/users/:id/notification-settings', async (ctx, { id }) => {
    requireAdmin(ctx);
    await requireTarget(ctx, id!);
    return { json: await notificationSettings(ctx, id!) };
  });

  router.add('PUT', '/api/admin/users/:id/notification-settings', async (ctx, { id }) => {
    requireAdmin(ctx);
    await requireTarget(ctx, id!);
    await setNotificationTopic(ctx, id!);
    return { status: 204 };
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
      if (changes === 0) throw notFound(msg('Xa non existe.'));
      return { status: 204 };
    });
  }
}
