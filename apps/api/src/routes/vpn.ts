// VPN WireGuard (regla 29): por usuario, un .conf de cliente y notas y enlaces del admin, todo cifrado en reposo.
// Los escriben los admins; el .conf solo lo lee su usuario (GET /me/vpn/config): no hay ruta para que un admin lea el
// de otro. Nunca se registra el contenido en logs.
import {
  safeHttpsUrl,
  sanitizeVpnFileName,
  validateVpnConfig,
  validateVpnExtras,
  type MyVpnResponse,
  type VpnLink,
} from '@colegas/shared';
import { requireAdmin, requireUser, type Ctx } from '../context.ts';
import { first, stmt, toBytes, type Stmt } from '../d1.ts';
import { decryptText, encryptText, type Keys } from '../crypto.ts';
import { badRequest, notFound, readJson, type Router } from '../http.ts';
import { compact, notificationsInsert, VPN_URL } from '../notify.ts';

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

const selectVpn = (ctx: Ctx, userId: number): Stmt => stmt(ctx.db, `SELECT ${VPN_COLS} FROM vpn_configs WHERE user_id = ?`, userId);

/** 404 si el usuario no existe; si existe, su fila de VPN (o null). */
async function requireTarget(ctx: Ctx, id: number): Promise<VpnRow | null> {
  const row = await first<VpnRow & { found: number; has_row: number }>(
    ctx.db,
    `SELECT 1 AS found, v.user_id IS NOT NULL AS has_row, v.file_name, v.size_bytes, v.config_updated_at, v.extras_enc
     FROM users u LEFT JOIN vpn_configs v ON v.user_id = u.id WHERE u.id = ? AND u.deleted_at IS NULL`,
    id,
  );
  if (!row) throw notFound('Usuario non atopado.');
  return row.has_row ? row : null;
}

const sameExtras = (a: Extras, b: Extras) => JSON.stringify(a) === JSON.stringify(b);

export function vpnRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/me/vpn', async (ctx) => {
    const user = requireUser(ctx);
    return { json: await vpnResponse(ctx.keys, await selectVpn(ctx, user.id).first<VpnRow>()), headers: NO_STORE };
  });

  /** El .conf en claro, solo para su usuario: descarga (attachment) y QR en el navegador. */
  router.add('GET', '/api/me/vpn/config', async (ctx) => {
    const user = requireUser(ctx);
    const row = await first<{ file_name: string; config_enc: unknown }>(
      ctx.db, 'SELECT file_name, config_enc FROM vpn_configs WHERE user_id = ? AND config_enc IS NOT NULL', user.id,
    );
    if (!row) throw notFound('Aínda non tes VPN configurada.');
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

  /** Metadatos del .conf, notas y enlaces (los escribe el propio admin); nunca el contenido del .conf. */
  router.add('GET', '/api/admin/users/:id/vpn', async (ctx, { id }) => {
    requireAdmin(ctx);
    return { json: await vpnResponse(ctx.keys, await requireTarget(ctx, id!)), headers: NO_STORE };
  });

  /** Crea o sustituye el .conf. Aviso 'vpn_updated' al usuario (no si el admin se lo sube a sí mismo). */
  router.add('PUT', '/api/admin/users/:id/vpn', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    const checked = validateVpnConfig(await readJson(ctx.req));
    if (!checked.ok) throw badRequest(checked.error);
    const { fileName, config } = checked.value;
    const had = (await requireTarget(ctx, id!))?.config_updated_at != null;
    const enc = await encryptText(ctx.keys.vpn, config);
    const now = ctx.now().toISOString();
    const notice = notificationsInsert(ctx, admin.id, [{
      userId: id!,
      kind: 'vpn_updated',
      title: 'Actualizouse a túa configuración VPN',
      body: `${admin.username} ${had ? 'substituíu' : 'subiu'} a túa configuración WireGuard (${fileName}). Descárgaa ou escanea o QR no teu perfil.`,
      url: VPN_URL,
    }]);
    const results = await ctx.db.batch(compact([
      stmt(
        ctx.db,
        `INSERT INTO vpn_configs (user_id, file_name, config_enc, size_bytes, config_updated_at, updated_at, updated_by)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)
         ON CONFLICT (user_id) DO UPDATE SET file_name = ?2, config_enc = ?3, size_bytes = ?4, config_updated_at = ?5, updated_at = ?5, updated_by = ?6`,
        id!, fileName, enc, te.encode(config).length, now, admin.id,
      ),
      notice,
      selectVpn(ctx, id!),
    ]));
    return { json: await vpnResponse(ctx.keys, results.at(-1)!.results[0] as VpnRow), headers: NO_STORE };
  });

  /** Elimina el .conf (no las notas ni los enlaces). Aviso 'vpn_removed' solo si había, en la misma transacción. */
  router.add('DELETE', '/api/admin/users/:id/vpn', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    await requireTarget(ctx, id!);
    const now = ctx.now().toISOString();
    const notice = notificationsInsert(ctx, admin.id, [{
      userId: id!,
      kind: 'vpn_removed',
      title: 'Eliminouse a túa VPN',
      body: `${admin.username} eliminou a túa configuración WireGuard de Colegas.`,
      url: VPN_URL,
    }], { where: 'EXISTS (SELECT 1 FROM vpn_configs WHERE user_id = ?3 AND config_enc IS NOT NULL)', params: [id!] });
    const results = await ctx.db.batch(compact([
      notice,
      // Sin notas ni enlaces, la fila sobra; con ellos, se quedan.
      stmt(ctx.db, 'DELETE FROM vpn_configs WHERE user_id = ? AND config_enc IS NOT NULL AND extras_enc IS NULL', id!),
      stmt(ctx.db, `UPDATE vpn_configs SET file_name = NULL, config_enc = NULL, size_bytes = NULL, config_updated_at = NULL, updated_at = ?2, updated_by = ?3
                    WHERE user_id = ?1 AND config_enc IS NOT NULL`, id!, now, admin.id),
    ]));
    if (results.at(-1)!.meta.changes + results.at(-2)!.meta.changes === 0) throw notFound('Este usuario non ten VPN.');
    return { status: 204 };
  });

  /** Notas y enlaces, independientes del .conf. Un aviso por petición si algo cambia. */
  router.add('PATCH', '/api/admin/users/:id/vpn', async (ctx, { id }) => {
    const admin = requireAdmin(ctx);
    const checked = validateVpnExtras(await readJson(ctx.req));
    if (!checked.ok) throw badRequest(checked.error);
    const row = await requireTarget(ctx, id!);
    const old = await readExtras(ctx.keys, row?.extras_enc);
    const next: Extras = { notes: checked.value.notes ?? old.notes, links: checked.value.links ?? old.links };
    if (sameExtras(old, next)) return { json: await vpnResponse(ctx.keys, row), headers: NO_STORE };

    const now = ctx.now().toISOString();
    const notesChanged = old.notes !== next.notes;
    const linksChanged = JSON.stringify(old.links) !== JSON.stringify(next.links);
    const what = notesChanged && linksChanged ? 'as notas e ligazóns' : notesChanged ? 'as notas' : 'as ligazóns';
    const notice = notificationsInsert(ctx, admin.id, [{
      userId: id!,
      kind: 'vpn_updated',
      title: `O administrador cambiou ${what} da túa VPN`,
      body: `${admin.username} cambiou ${what} da túa VPN. Consúltaas no teu perfil.`,
      url: VPN_URL,
    }]);
    const writes: Stmt[] = sameExtras(next, EMPTY)
      ? [
        stmt(ctx.db, 'UPDATE vpn_configs SET extras_enc = NULL, updated_at = ?2, updated_by = ?3 WHERE user_id = ?1 AND config_enc IS NOT NULL', id!, now, admin.id),
        stmt(ctx.db, 'DELETE FROM vpn_configs WHERE user_id = ? AND config_enc IS NULL', id!),
      ]
      : [stmt(
        ctx.db,
        `INSERT INTO vpn_configs (user_id, extras_enc, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (user_id) DO UPDATE SET extras_enc = ?2, updated_at = ?3, updated_by = ?4`,
        id!, await encryptText(ctx.keys.vpn, JSON.stringify(next)), now, admin.id,
      )];
    const results = await ctx.db.batch(compact([...writes, notice, selectVpn(ctx, id!)]));
    return { json: await vpnResponse(ctx.keys, results.at(-1)!.results[0] as VpnRow | undefined), headers: NO_STORE };
  });
}
