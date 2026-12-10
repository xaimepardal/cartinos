import {
  normalizeUsername,
  validateUsername,
  type AccessLinkResponse,
  type MeResponse,
  type UpdateMeResponse,
  type UserSearchResponse,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { all, first, toBytes } from '../d1.ts';
import { accessLink, decryptKey } from '../crypto.ts';
import { badRequest, isUniqueViolation, readJson, type Reply, type Router } from '../http.ts';
import { usernameTaken } from '../auth.ts';
import { imageReply, readWebp, type ImageRow } from '../images.ts';
import { chargesInsert, readSync, totalsFor } from '../ledger.ts';
import { nextVersion, toUserPublic, USER_COLS, type UserRow } from '../model.ts';

/** UPDATE … RETURNING del usuario actual. */
async function updateMe(ctx: Ctx, set: string, ...params: unknown[]): Promise<Reply> {
  const user = await first<UserRow>(ctx.db, `UPDATE users SET ${set} WHERE id = ? RETURNING ${USER_COLS}`, ...params, ctx.user!.id);
  return { json: { user: toUserPublic(user!) } satisfies UpdateMeResponse };
}

export function userRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/me', async (ctx) => {
    const user = requireUser(ctx);
    const pending = chargesInsert(ctx.db, await readSync(ctx.db, user.id), ctx.now());
    const { totals, unread } = await totalsFor(ctx.db, user.id, pending ? [pending] : []);
    return { json: { user: toUserPublic(user), totals, unreadNotifications: unread, isAdmin: ctx.isAdmin } satisfies MeResponse };
  });

  router.add('PATCH', '/api/me', async (ctx) => {
    requireUser(ctx);
    const body = await readJson(ctx.req);
    const invalid = validateUsername(body.username);
    if (invalid) throw badRequest(invalid);
    try {
      return await updateMe(ctx, 'username = ?', normalizeUsername(body.username as string));
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
  });

  router.add('GET', '/api/me/access-link', async (ctx) => {
    const user = requireUser(ctx);
    const row = await first<{ access_key_enc: unknown }>(ctx.db, 'SELECT access_key_enc FROM users WHERE id = ?', user.id);
    const json: AccessLinkResponse = { accessLink: accessLink(ctx.url.origin, await decryptKey(ctx.keys, toBytes(row!.access_key_enc))) };
    return { json, headers: { 'cache-control': 'no-store' } };
  });

  router.add('PUT', '/api/me/avatar', async (ctx) => {
    const user = requireUser(ctx);
    const data = await readWebp(ctx.req);
    return updateMe(ctx, "avatar = ?, avatar_mime = 'image/webp', avatar_updated_at = ?", data, nextVersion(ctx.now(), user.avatar_updated_at));
  });

  router.add('DELETE', '/api/me/avatar', async (ctx) => {
    requireUser(ctx);
    return updateMe(ctx, 'avatar = NULL, avatar_mime = NULL, avatar_updated_at = NULL');
  });

  router.add('GET', '/api/users', async (ctx) => {
    const user = requireUser(ctx);
    const q = normalizeUsername(ctx.url.searchParams.get('q') ?? '');
    let users: UserRow[] = [];
    if (/^[a-z0-9_.-]{1,24}$/.test(q)) {
      // q solo contiene [a-z0-9_.-]: basta con escapar '_' para LIKE.
      users = await all<UserRow>(
        ctx.db,
        `SELECT ${USER_COLS} FROM users WHERE username LIKE ? ESCAPE '\\' AND id != ? AND disabled_at IS NULL ORDER BY username LIMIT 10`,
        `${q.replaceAll('_', '\\_')}%`, user.id,
      );
    }
    return { json: { users: users.map(toUserPublic) } satisfies UserSearchResponse };
  });

  router.add('GET', '/api/users/:id/avatar', async (ctx, { id }) => {
    requireUser(ctx);
    const row = await first<ImageRow>(
      // I7: los avatares de usuarios desactivados no se sirven (404 como si no hubiera).
      ctx.db, 'SELECT avatar AS data, avatar_mime AS mime, avatar_updated_at AS version FROM users WHERE id = ? AND disabled_at IS NULL', id!,
    );
    return imageReply(ctx.req, row);
  });
}
