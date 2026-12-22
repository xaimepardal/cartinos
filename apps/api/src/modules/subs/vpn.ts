// VPN WireGuard (regla 29): por persona y suscripción, un .conf de cliente y notas y enlaces, todo cifrado en reposo.
// Los escriben los administradores de la suscripción (regla 36; el admin de la app, si no lo es, no). El .conf solo lo
// lee su usuario: no hay ruta para que un administrador lea el de otro. Nunca se registra el contenido en logs.
import { sentences } from '@colegas/shared';
import { safeHttpsUrl, sanitizeVpnFileName, validateVpnConfig, validateVpnExtras, type MyVpnResponse, type VpnLink } from '@colegas/shared/subs';
import { requireUser, type Ctx } from '../../core/context.ts';
import { first, stmt, toBytes, type Stmt } from '../../core/d1.ts';
import { decryptText, encryptText, type Keys } from '../../core/crypto.ts';
import { badRequest, forbidden, HttpError, notFound, readJson, type Router } from '../../core/http.ts';
import { findVisibleProduct, isProductAdmin, type LoadedProduct } from './ledger.ts';
import type { UserRow } from '../../core/model.ts';
import { compact, notificationsInsert } from '../../core/notify.ts';
import { vpnUrl } from './urls.ts';
import { msg } from './i18n.ts';

type VpnRow = { file_name: string | null; size_bytes: number | null; config_updated_at: string | null; extras_enc: unknown };
type Extras = { notes: string; links: VpnLink[] };

const VPN_COLS = 'file_name, size_bytes, config_updated_at, extras_enc';
const NO_STORE = { 'cache-control': 'no-store' };
const EMPTY: Extras = { notes: '', links: [] };
const te = new TextEncoder();

/** Notas y enlaces descifrados; los enlaces se vuelven a filtrar (una copia restaurada podría traer otros). */
async function readExtras(keys: Keys, blob: unknown): Promise<Extras> {
  if (blob === null || blob === undefined) return EMPTY;
  const raw = JSON.parse(await decryptText(keys.vpn, toBytes(blob))) as Partial<Extras>;
  const links = (Array.isArray(raw.links) ? raw.links : []).flatMap((l) => {
    const url = safeHttpsUrl(l?.url);
    return url && typeof l.label === 'string' ? [{ label: l.label, url }] : [];
  });
  return { notes: typeof raw.notes === 'string' ? raw.notes : '', links };
}

async function vpnResponse(keys: Keys, r: VpnRow | null | undefined): Promise<MyVpnResponse> {
  if (!r) return { vpn: null, ...EMPTY };
  const vpn = r.file_name !== null && r.config_updated_at !== null && r.size_bytes !== null
    ? { fileName: sanitizeVpnFileName(r.file_name), updatedAt: r.config_updated_at, sizeBytes: r.size_bytes }
    : null;
  return { vpn, ...(await readExtras(keys, r.extras_enc)) };
}

const selectVpn = (ctx: Ctx, productId: number, userId: number): Stmt =>
  stmt(ctx.db, `SELECT ${VPN_COLS} FROM product_vpns WHERE product_id = ? AND user_id = ?`, productId, userId);

/** Miembro actual (?1 producto, ?2 usuario): el propietario o un participante activo. */
const MEMBER = `(EXISTS (SELECT 1 FROM products WHERE id = ?1 AND owner_id = ?2)
  OR EXISTS (SELECT 1 FROM shares WHERE product_id = ?1 AND user_id = ?2 AND end_period IS NULL))`;

/** MEMBER para notificationsInsert, cuyos parámetros empiezan en ?3. */
const MEMBER_NOTICE = MEMBER.replaceAll('?2', '?4').replaceAll('?1', '?3');

const isMember = async (ctx: Ctx, productId: number, userId: number): Promise<boolean> =>
  (await first(ctx.db, `SELECT 1 WHERE ${MEMBER}`, productId, userId)) !== null;

/** Suscripción de la que quien llama es miembro; 404 si no. */
async function requireMember(ctx: Ctx, productId: number): Promise<UserRow> {
  const user = requireUser(ctx);
  if (!(await isMember(ctx, productId, user.id))) throw notFound(msg('Produto non atopado.'));
  return user;
}

type Target = { actor: UserRow; product: LoadedProduct; row: VpnRow | null };

/** Administrador de la suscripción (404 si no la ve, 403 si no la administra) y VPN del miembro `userId` (404 si no lo es). */
async function requireTarget(ctx: Ctx, productId: number, userId: number, write: boolean): Promise<Target> {
  const actor = requireUser(ctx);
  const product = await findVisibleProduct(ctx.db, productId, actor.id, ctx.isAdmin);
  if (!product) throw notFound(msg('Produto non atopado.'));
  if (!isProductAdmin(product, actor.id)) throw forbidden(msg('Só os administradores da subscrición xestionan a VPN.'));
  if (write && product.archived_at !== null) throw new HttpError(409, 'archived', msg('O produto está arquivado.'));
  if (!(await isMember(ctx, productId, userId))) throw notFound(msg('Esa persoa non participa na subscrición.'));
  return { actor, product, row: await selectVpn(ctx, productId, userId).first<VpnRow>() };
}

const sameExtras = (a: Extras, b: Extras) => JSON.stringify(a) === JSON.stringify(b);

const PATH = '/api/products/:id/members/:userId/vpn';

export function vpnRoutes(router: Router<Ctx>): void {
  /** La propia. */
  router.add('GET', '/api/products/:id/vpn', async (ctx, { id }) => {
    const user = await requireMember(ctx, id!);
    return { json: await vpnResponse(ctx.keys, await selectVpn(ctx, id!, user.id).first<VpnRow>()), headers: NO_STORE };
  });

  /** El .conf en claro, solo para su usuario: descarga (attachment) y QR en el navegador. */
  router.add('GET', '/api/products/:id/vpn/config', async (ctx, { id }) => {
    const user = await requireMember(ctx, id!);
    const row = await first<{ file_name: string; config_enc: unknown }>(
      ctx.db, 'SELECT file_name, config_enc FROM product_vpns WHERE product_id = ? AND user_id = ? AND config_enc IS NOT NULL', id!, user.id,
    );
    if (!row) throw notFound(msg('Aínda non tes VPN configurada.'));
    const config = await decryptText(ctx.keys.vpn, toBytes(row.config_enc));
    return {
      body: te.encode(config),
      headers: {
        ...NO_STORE,
        'content-type': 'text/plain; charset=utf-8',
        // El nombre se sanea al guardar y otra vez aquí (una copia restaurada podría traer otro).
        'content-disposition': `attachment; filename="${sanitizeVpnFileName(row.file_name)}"`,
      },
    };
  });

  /** Metadatos del .conf, notas y enlaces; nunca el contenido del .conf. */
  router.add('GET', PATH, async (ctx, { id, userId }) => {
    const { row } = await requireTarget(ctx, id!, userId!, false);
    return { json: await vpnResponse(ctx.keys, row), headers: NO_STORE };
  });

  /** Crea o sustituye el .conf. Aviso 'vpn_updated' a su usuario (salvo si es quien lo sube). */
  router.add('PUT', PATH, async (ctx, { id, userId }) => {
    const { actor, product, row } = await requireTarget(ctx, id!, userId!, true);
    const checked = validateVpnConfig(await readJson(ctx.req));
    if (!checked.ok) throw badRequest(checked.error);
    const { fileName, config } = checked.value;
    const had = row?.config_updated_at != null;
    const enc = await encryptText(ctx.keys.vpn, config);
    const now = ctx.now().toISOString();
    const notice = notificationsInsert(ctx, actor.id, [{
      userId: userId!,
      kind: 'vpn_updated',
      title: msg('Actualizouse a túa VPN de {name}', { name: product.name }),
      body: sentences(
        had ? msg('{user} substituíu a túa configuración WireGuard ({fileName}).', { user: actor.username, fileName })
          : msg('{user} subiu a túa configuración WireGuard ({fileName}).', { user: actor.username, fileName }),
        msg('Descárgaa ou escanea o QR na subscrición.'),
      ),
      url: vpnUrl(id!),
    }], { where: MEMBER_NOTICE, params: [id!, userId!] });
    const results = await ctx.db.batch(compact([
      // MEMBER otra vez: si lo quitan de la suscripción entre medias, no queda una VPN huérfana.
      stmt(
        ctx.db,
        `INSERT INTO product_vpns (product_id, user_id, file_name, config_enc, size_bytes, config_updated_at, updated_at, updated_by)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7 WHERE ${MEMBER}
         ON CONFLICT (product_id, user_id) DO UPDATE SET file_name = ?3, config_enc = ?4, size_bytes = ?5, config_updated_at = ?6, updated_at = ?6, updated_by = ?7`,
        id!, userId!, fileName, enc, te.encode(config).length, now, actor.id,
      ),
      notice,
      selectVpn(ctx, id!, userId!),
    ]));
    return { json: await vpnResponse(ctx.keys, results.at(-1)!.results[0] as VpnRow | undefined), headers: NO_STORE };
  });

  /** Elimina el .conf (no las notas ni los enlaces). Aviso 'vpn_removed' solo si había, en la misma transacción. */
  router.add('DELETE', PATH, async (ctx, { id, userId }) => {
    const { actor, product } = await requireTarget(ctx, id!, userId!, true);
    const now = ctx.now().toISOString();
    const notice = notificationsInsert(ctx, actor.id, [{
      userId: userId!,
      kind: 'vpn_removed',
      title: msg('Eliminouse a túa VPN de {name}', { name: product.name }),
      body: msg('{user} eliminou a túa configuración WireGuard.', { user: actor.username }),
      url: vpnUrl(id!),
    }], { where: 'EXISTS (SELECT 1 FROM product_vpns WHERE product_id = ?3 AND user_id = ?4 AND config_enc IS NOT NULL)', params: [id!, userId!] });
    const results = await ctx.db.batch(compact([
      notice,
      // Sin notas ni enlaces, la fila sobra; con ellos, se quedan.
      stmt(ctx.db, 'DELETE FROM product_vpns WHERE product_id = ? AND user_id = ? AND config_enc IS NOT NULL AND extras_enc IS NULL', id!, userId!),
      stmt(ctx.db, `UPDATE product_vpns SET file_name = NULL, config_enc = NULL, size_bytes = NULL, config_updated_at = NULL, updated_at = ?3, updated_by = ?4
                    WHERE product_id = ?1 AND user_id = ?2 AND config_enc IS NOT NULL`, id!, userId!, now, actor.id),
    ]));
    if (results.at(-1)!.meta.changes + results.at(-2)!.meta.changes === 0) throw notFound(msg('Esta persoa non ten VPN.'));
    return { status: 204 };
  });

  /** Notas y enlaces, independientes del .conf. Un aviso por petición si algo cambia. */
  router.add('PATCH', PATH, async (ctx, { id, userId }) => {
    const { actor, product, row } = await requireTarget(ctx, id!, userId!, true);
    const checked = validateVpnExtras(await readJson(ctx.req));
    if (!checked.ok) throw badRequest(checked.error);
    const old = await readExtras(ctx.keys, row?.extras_enc);
    const next: Extras = { notes: checked.value.notes ?? old.notes, links: checked.value.links ?? old.links };
    if (sameExtras(old, next)) return { json: await vpnResponse(ctx.keys, row), headers: NO_STORE };

    const now = ctx.now().toISOString();
    const notesChanged = old.notes !== next.notes;
    const linksChanged = JSON.stringify(old.links) !== JSON.stringify(next.links);
    const what = notesChanged && linksChanged ? msg('as notas e ligazóns') : notesChanged ? msg('as notas') : msg('as ligazóns');
    const notice = notificationsInsert(ctx, actor.id, [{
      userId: userId!,
      kind: 'vpn_updated',
      title: msg('Cambiaron {what} da túa VPN de {name}', { what, name: product.name }),
      body: msg('{user} cambiou {what}. Consúltaas na subscrición.', { user: actor.username, what }),
      url: vpnUrl(id!),
    }], { where: MEMBER_NOTICE, params: [id!, userId!] });
    const writes: Stmt[] = sameExtras(next, EMPTY)
      ? [
        stmt(ctx.db, 'UPDATE product_vpns SET extras_enc = NULL, updated_at = ?3, updated_by = ?4 WHERE product_id = ?1 AND user_id = ?2 AND config_enc IS NOT NULL',
          id!, userId!, now, actor.id),
        stmt(ctx.db, 'DELETE FROM product_vpns WHERE product_id = ? AND user_id = ? AND config_enc IS NULL', id!, userId!),
      ]
      : [stmt(
        ctx.db,
        `INSERT INTO product_vpns (product_id, user_id, extras_enc, updated_at, updated_by) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ${MEMBER}
         ON CONFLICT (product_id, user_id) DO UPDATE SET extras_enc = ?3, updated_at = ?4, updated_by = ?5`,
        id!, userId!, await encryptText(ctx.keys.vpn, JSON.stringify(next)), now, actor.id,
      )];
    const results = await ctx.db.batch(compact([...writes, notice, selectVpn(ctx, id!, userId!)]));
    return { json: await vpnResponse(ctx.keys, results.at(-1)!.results[0] as VpnRow | undefined), headers: NO_STORE };
  });
}
