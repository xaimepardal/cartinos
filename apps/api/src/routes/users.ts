import {
  normalizeUsername,
  validateUsername,
  type AccessLinkResponse,
  type MeResponse,
  type UpdateMeResponse,
  type UserSearchResponse,
} from '@cartinos/shared';
import { requireUser, type Ctx } from '../context.ts';
import { all, get, run } from '../db.ts';
import { accessLink, decryptKey } from '../crypto.ts';
import { badRequest, readJson, type Reply, type Router } from '../http.ts';
import { isUniqueViolation, usernameTaken } from '../auth.ts';
import { imageReply, readWebp } from '../images.ts';
import { syncCharges, totalsFor } from '../ledger.ts';
import { findUser, nextVersion, toUserPublic, USER_COLS, type UserRow } from '../model.ts';

const meReply = (ctx: Ctx, id: number): Reply => ({ json: { user: toUserPublic(findUser(ctx.app.db, id)!) } satisfies UpdateMeResponse });

export function userRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/me', (ctx) => {
    const user = requireUser(ctx);
    syncCharges(ctx.app.db, ctx.app.now());
    return { json: { user: toUserPublic(user), totals: totalsFor(ctx.app.db, user.id) } satisfies MeResponse };
  });

  router.add('PATCH', '/api/me', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const invalid = validateUsername(body.username);
    if (invalid) throw badRequest(invalid);
    try {
      run(ctx.app.db, 'UPDATE users SET username = ? WHERE id = ?', normalizeUsername(body.username as string), user.id);
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
    return meReply(ctx, user.id);
  });

  router.add('GET', '/api/me/access-link', (ctx) => {
    const user = requireUser(ctx);
    const row = get<{ access_key_enc: Uint8Array }>(ctx.app.db, 'SELECT access_key_enc FROM users WHERE id = ?', user.id)!;
    const json: AccessLinkResponse = { accessLink: accessLink(ctx.app.publicUrl, decryptKey(ctx.app.keys, row.access_key_enc)) };
    return { json, headers: { 'cache-control': 'no-store' } };
  });

  router.add('PUT', '/api/me/avatar', async (ctx) => {
    const user = requireUser(ctx);
    const data = await readWebp(ctx.req);
    const version = nextVersion(ctx.app.now(), user.avatar_updated_at);
    run(ctx.app.db, "UPDATE users SET avatar = ?, avatar_mime = 'image/webp', avatar_updated_at = ? WHERE id = ?", data, version, user.id);
    return meReply(ctx, user.id);
  });

  router.add('DELETE', '/api/me/avatar', (ctx) => {
    const user = requireUser(ctx);
    run(ctx.app.db, 'UPDATE users SET avatar = NULL, avatar_mime = NULL, avatar_updated_at = NULL WHERE id = ?', user.id);
    return meReply(ctx, user.id);
  });

  router.add('GET', '/api/users', (ctx) => {
    const user = requireUser(ctx);
    const q = normalizeUsername(ctx.url.searchParams.get('q') ?? '');
    let users: UserRow[] = [];
    if (/^[a-z0-9_.-]{1,24}$/.test(q)) {
      // q solo contiene [a-z0-9_.-]: basta con escapar '_' para LIKE.
      users = all<UserRow>(
        ctx.app.db,
        `SELECT ${USER_COLS} FROM users WHERE username LIKE ? ESCAPE '\\' AND id != ? ORDER BY username LIMIT 10`,
        `${q.replaceAll('_', '\\_')}%`, user.id,
      );
    }
    return { json: { users: users.map(toUserPublic) } satisfies UserSearchResponse };
  });

  router.add('GET', '/api/users/:id/avatar', (ctx, { id }) => {
    requireUser(ctx);
    const row = get<{ data: Uint8Array | null; mime: string | null; version: string | null }>(
      ctx.app.db, 'SELECT avatar AS data, avatar_mime AS mime, avatar_updated_at AS version FROM users WHERE id = ?', id!,
    );
    return imageReply(ctx.req, row);
  });
}
