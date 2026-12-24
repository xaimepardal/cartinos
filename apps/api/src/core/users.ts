import { isLang, langOfHeader, normalizeUsername, validateUsername, type Lang, type MeResponse, type UpdateMeResponse, type UserSearchResponse } from '@colegas/shared';
import { requireUser, type Ctx } from './context.ts';
import { after, first, run, stmt } from './d1.ts';
import { badRequest, HttpError, isUniqueViolation, readJson, type Reply, type Router } from './http.ts';
import { usernameTaken } from './auth.ts';
import { imageReply, readWebp, WEBP, type ImageRow } from './images.ts';
import { avatarKey, readFile, removeFiles, requireFiles, versionedReply } from './files.ts';
import { nextVersion, toUserPublic, USER_COLS, type UserRow } from './model.ts';
import { findInvitable } from './invitations.ts';
import { requireStorage } from './storage.ts';
import { statsColumns, statsSync } from './stats.ts';
import { NEW_RELEASE_SQL } from './releases.ts';
import { forgetUsage } from './usage.ts';
import { msg } from './i18n.ts';

/** UPDATE … RETURNING del usuario actual. */
async function updateMe(ctx: Ctx, set: string, ...params: unknown[]): Promise<Reply> {
  const user = await first<UserRow>(ctx.db, `UPDATE users SET ${set} WHERE id = ? RETURNING ${USER_COLS}`, ...params, ctx.user!.id);
  return { json: { user: toUserPublic(user!) } satisfies UpdateMeResponse };
}

export function userRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/me', async (ctx) => {
    const user = requireUser(ctx);
    const pre = await statsSync(ctx, user.id);
    const [rows] = after(await ctx.db.batch([...pre, stmt(ctx.db,
      `SELECT u.hidden, u.usage_off, u.locale, u.locale_seen, ${NEW_RELEASE_SQL} AS new_release, (SELECT count(*) FROM notifications WHERE user_id = u.id AND read_at IS NULL) AS unread${statsColumns(ctx.modules)}
       FROM users u WHERE u.id = ?`, user.id)]), pre) as [{ hidden: number; usage_off: number; locale: Lang | null; locale_seen: Lang | null; new_release: number; unread: number }[]];
    const row = rows[0]!;
    // Los avisos que salen sin él delante (cron, otros usuarios) van en el último idioma de su dispositivo.
    const seen = langOfHeader(ctx.req.headers.get('accept-language'));
    if (row.locale === null && seen !== row.locale_seen) await run(ctx.db, 'UPDATE users SET locale_seen = ? WHERE id = ?', seen, user.id);
    const json: MeResponse = {
      user: toUserPublic(user), unreadNotifications: row.unread, isAdmin: ctx.isAdmin, hasEmail: ctx.hasEmail, termsAccepted: ctx.termsAccepted,
      hidden: row.hidden === 1, locale: row.locale, usage: row.usage_off === 0, newRelease: row.new_release === 1, ...Object.assign({}, ...ctx.modules.list.map((m) => m.userStats?.me(row))),
    };
    return { json };
  });

  router.add('PATCH', '/api/me', async (ctx) => {
    const user = requireUser(ctx);
    const { username, hidden, locale, usage } = await readJson(ctx.req);
    if (hidden !== undefined && typeof hidden !== 'boolean') throw new HttpError(400, 'invalid_hidden', msg('hidden debe ser true ou false.'), 'hidden');
    if (usage !== undefined && typeof usage !== 'boolean') throw new HttpError(400, 'invalid_value', msg('Agardábase true ou false.'), 'usage');
    if (locale !== undefined && locale !== null && !isLang(locale)) throw new HttpError(400, 'invalid_locale', msg('Idioma non válido.'), 'locale');
    const invalid = username === undefined && (hidden !== undefined || locale !== undefined || usage !== undefined) ? null : validateUsername(username);
    if (invalid) throw badRequest(invalid);
    try {
      const reply = await updateMe(ctx, 'username = coalesce(?, username), hidden = coalesce(?, hidden), usage_off = coalesce(?, usage_off), locale = CASE WHEN ? THEN ? ELSE locale END',
        username === undefined ? null : normalizeUsername(username as string), hidden === undefined ? null : Number(hidden),
        usage === undefined ? null : Number(!usage), locale === undefined ? 0 : 1, locale ?? null);
      if (usage === false) await forgetUsage(ctx.db, user.id);
      return reply;
    } catch (err) {
      if (isUniqueViolation(err)) throw usernameTaken();
      throw err;
    }
  });

  router.add('PUT', '/api/me/avatar', async (ctx) => {
    const user = requireUser(ctx);
    const data = await readWebp(ctx.req);
    const files = requireFiles(ctx);
    const { avatar_bytes } = (await first<{ avatar_bytes: number }>(ctx.db, 'SELECT avatar_bytes FROM users WHERE id = ?', user.id))!;
    await requireStorage(ctx, user.id, data.length, avatar_bytes);
    await files.put(avatarKey(user.id), data, { httpMetadata: { contentType: 'image/webp' } });
    return updateMe(ctx, 'avatar = NULL, avatar_mime = NULL, avatar_updated_at = ?, avatar_bytes = ?',
      nextVersion(ctx.now(), user.avatar_updated_at), data.length);
  }, { accept: WEBP });

  router.add('DELETE', '/api/me/avatar', async (ctx) => {
    const user = requireUser(ctx);
    const reply = await updateMe(ctx, 'avatar = NULL, avatar_mime = NULL, avatar_updated_at = NULL, avatar_bytes = 0');
    await removeFiles(ctx, [avatarKey(user.id)]);
    return reply;
  });

  router.add('GET', '/api/users', async (ctx) => {
    const user = requireUser(ctx);
    // Regla 35: só o nome exacto, para que ninguén poida percorrer a lista de usuarios.
    const found = await findInvitable(ctx, ctx.url.searchParams.get('q'));
    const users = found && found.id !== user.id ? [found] : [];
    if (users.length === 0) ctx.usage.push({ names: ['fail:search:no_results'] });
    return { json: { users: users.map(toUserPublic) } satisfies UserSearchResponse };
  });

  router.add('GET', '/api/users/:id/avatar', async (ctx, { id }) => {
    requireUser(ctx);
    const row = await first<ImageRow>(
      // I7: los avatares de usuarios desactivados no se sirven (404 como si no hubiera).
      ctx.db, 'SELECT avatar AS data, avatar_mime AS mime, avatar_updated_at AS version FROM users WHERE id = ? AND disabled_at IS NULL', id!,
    );
    // Os que aínda non moveu o cron seguen en D1.
    if (row?.data != null || !row?.version) return imageReply(ctx.req, row);
    const files = requireFiles(ctx);
    return versionedReply(ctx.req, row.version, () => readFile(files, avatarKey(id!), 'image/webp'));
  });
}
