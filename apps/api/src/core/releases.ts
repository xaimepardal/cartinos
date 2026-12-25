// Regla 44: el admin anuncia la última release de GitHub; se guarda una copia y cada usuario la ve una vez.
import { MAX_RELEASE_CHARS, type AdminReleaseResponse, type Release } from '@colegas/shared';
import { requireAdmin, requireUser, type AppEnv, type Ctx } from './context.ts';
import { sha256 } from './crypto.ts';
import { first, run } from './d1.ts';
import { HttpError, notFound, readJson, type Router } from './http.ts';
import { msg } from './i18n.ts';
import { putSetting } from './settings.ts';

type FetchFn = (req: Request) => Promise<Response>;
type Published = { release: Release; url: string };
export type ReadRelease = () => Promise<Published>;
type GithubRelease = { tag_name: string; body: string | null; html_url: string; published_at: string };
type Announced = Release & { announcedAt: string };

const KEY = 'release';
const ANNOUNCED = `(SELECT value FROM settings WHERE key = '${KEY}')`;
/** Sobre `users u`. Quien se registró después del anuncio no lo ve. */
export const NEW_RELEASE_SQL =
  `coalesce(${ANNOUNCED} ->> '$.announcedAt' > u.created_at AND ${ANNOUNCED} ->> '$.tag' IS NOT u.release_seen, 0)`;

// La lista y no /releases/latest, que no incluye las marcadas como «pre-release».
const RELEASES_URL = 'https://api.github.com/repos/xaimepardal/colegas-app/releases?per_page=10';
const TIMEOUT_MS = 10_000;

/** GITHUB_RELEASES_URL solo se usa en local (scripts/dev.ts). */
export const releaseReader = (env: AppEnv, fetchFn: FetchFn): ReadRelease => async () => {
  let list: GithubRelease[];
  let status = 0;
  try {
    const res = await fetchFn(new Request(env.GITHUB_RELEASES_URL || RELEASES_URL, {
      headers: {
        accept: 'application/vnd.github+json', 'user-agent': 'colegas-app',
        ...(env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN.trim()}` } : {}),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }));
    status = res.status;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    list = await res.json() as GithubRelease[];
  } catch (err) {
    console.error('github:', String(err));
    if (status === 401) throw new HttpError(502, 'github_failed', msg('GitHub rexeitou o token: caducou ou non é válido.'));
    throw new HttpError(502, 'github_failed', msg('GitHub non responde ou limitou as consultas. Téntao de novo nuns minutos.'));
  }
  const last = list.reduce<GithubRelease | null>((a, b) => (a && a.published_at >= b.published_at ? a : b), null);
  if (!last) throw new HttpError(404, 'no_release', msg('Non hai ningunha versión publicada en GitHub.'));
  const body = last.body ?? '';
  if (body.length > MAX_RELEASE_CHARS) {
    throw new HttpError(422, 'release_too_long', msg('O texto da versión supera os {n} caracteres.', { n: MAX_RELEASE_CHARS }));
  }
  return { release: { tag: last.tag_name, body }, url: last.html_url };
};

async function announced(ctx: Ctx): Promise<Announced | null> {
  const row = await first<{ value: string }>(ctx.db, 'SELECT value FROM settings WHERE key = ?', KEY);
  return row && JSON.parse(row.value) as Announced;
}

const versionOf = ({ tag, body }: Release) => sha256(JSON.stringify([tag, body]));

export function releaseRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/release', async (ctx) => {
    requireUser(ctx);
    const release = await announced(ctx);
    if (!release) throw notFound();
    return { json: { tag: release.tag, body: release.body } satisfies Release };
  });

  router.add('POST', '/api/me/release', async (ctx) => {
    const user = requireUser(ctx);
    const { tag } = await readJson(ctx.req);
    // Si mientras la leía se anunció otra, esa sigue sin ver.
    await run(ctx.db, `UPDATE users SET release_seen = ?1 WHERE id = ?2 AND ${ANNOUNCED} ->> '$.tag' = ?1`, String(tag), user.id);
    return { status: 204 };
  });

  router.add('GET', '/api/admin/release', async (ctx) => {
    requireAdmin(ctx);
    const { release, url } = await ctx.readRelease();
    const [version, current] = [await versionOf(release), await announced(ctx)];
    const status = current?.tag !== release.tag ? 'new' : await versionOf(current) === version ? 'announced' : 'changed';
    return { json: { release, url, version, status } satisfies AdminReleaseResponse };
  });

  router.add('POST', '/api/admin/release', async (ctx) => {
    requireAdmin(ctx);
    const { version } = await readJson(ctx.req);
    const { release } = await ctx.readRelease();
    if (await versionOf(release) !== version) {
      throw new HttpError(409, 'release_changed', msg('O texto cambiou en GitHub. Revísao antes de anuncialo.'));
    }
    const current = await announced(ctx);
    // Corregir el texto no la convierte en una versión nueva.
    const announcedAt = current?.tag === release.tag ? current.announcedAt : ctx.now().toISOString();
    await putSetting(ctx.db, KEY, JSON.stringify({ ...release, announcedAt } satisfies Announced)).run();
    return { status: 204 };
  });
}
