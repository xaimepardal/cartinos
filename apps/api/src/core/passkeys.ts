// Regla 27: passkeys (WebAuthn) sin atestación. La clave pública llega ya en SPKI (getPublicKey()), así que no hay que
// interpretar CBOR.
import { MAX_PASSKEYS, type LoginResponse, type Passkey, type PasskeyChallengeResponse, type PasskeyListResponse, type PasskeyOptionsResponse } from '@colegas/shared';
import { clientIp, disabledError, openSession } from './auth.ts';
import { requireUser, type Ctx } from './context.ts';
import { base64url, fromBase64, randomToken, sha256 } from './crypto.ts';
import { all, first, run, toBytes } from './d1.ts';
import { HttpError, isUniqueViolation, notFound, readJson, type Router } from './http.ts';
import { toUserPublic, type UserRow } from './model.ts';
import { msg } from './i18n.ts';

export const CHALLENGE_TTL_MS = 5 * 60_000;

type Bytes = Uint8Array<ArrayBuffer>;
const ES256 = -7;
const RS256 = -257;
const EC = { name: 'ECDSA', namedCurve: 'P-256' };
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

const invalid = () => new HttpError(400, 'invalid_passkey', msg('Passkey non válida.'));
const rejected = () => new HttpError(401, 'passkey_rejected', msg('Non se puido entrar con esa passkey.'));

const importKey = (alg: number, spki: Bytes): Promise<CryptoKey> =>
  crypto.subtle.importKey('spki', spki, alg === ES256 ? EC : RSA, false, ['verify']);

/** Firma ECDSA en DER (WebAuthn) → r|s de 64 bytes (WebCrypto). null si no es válida. */
export function derToRaw(der: Uint8Array): Bytes | null {
  if (der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  const out = new Uint8Array(64);
  let i = 2;
  for (let part = 0; part < 2; part++) {
    const len = der[i + 1];
    if (der[i] !== 0x02 || !len || i + 2 + len > der.length) return null;
    let n = der.subarray(i + 2, i + 2 + len);
    while (n.length > 1 && n[0] === 0) n = n.subarray(1);
    if (n.length > 32) return null;
    out.set(n, 32 * (part + 1) - n.length);
    i += 2 + len;
  }
  return i === der.length ? out : null;
}

function field(body: Record<string, unknown>, name: string, max = 4096): Bytes | null {
  const v = body[name];
  const bytes = typeof v === 'string' && v.length <= max ? fromBase64(v) : null;
  return bytes && bytes.length > 0 ? bytes : null;
}

async function newChallenge(ctx: Ctx, userId: number | null): Promise<string> {
  const challenge = randomToken();
  await run(ctx.db, 'INSERT INTO passkey_challenges (challenge_hash, user_id, expires_at) VALUES (?, ?, ?)',
    await sha256(challenge), userId, new Date(ctx.now().getTime() + CHALLENGE_TTL_MS).toISOString());
  return challenge;
}

/** Comprueba tipo, origen, dominio, presencia y verificación del usuario, y gasta el reto. */
async function checkCeremony(ctx: Ctx, type: 'webauthn.create' | 'webauthn.get', clientData: Bytes, authData: Bytes, userId: number | null): Promise<boolean> {
  let c: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    c = JSON.parse(new TextDecoder().decode(clientData)) ?? {};
  } catch {
    return false;
  }
  if (c.type !== type || typeof c.challenge !== 'string' || c.origin !== ctx.url.origin || c.crossOrigin === true) return false;
  const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ctx.url.hostname)));
  const UP_UV = 0x05;
  if (authData.length < 37 || !rpIdHash.every((b, i) => b === authData[i]) || (authData[32]! & UP_UV) !== UP_UV) return false;
  const { changes } = await run(ctx.db, 'DELETE FROM passkey_challenges WHERE challenge_hash = ? AND user_id IS ? AND expires_at > ?',
    await sha256(c.challenge), userId, ctx.now().toISOString());
  return changes === 1;
}

/** Id de credencial de los datos del autenticador (flag AT): rpIdHash 32 | flags 1 | contador 4 | aaguid 16 | longitud 2 | id. */
function attestedId(authData: Uint8Array): string | null {
  if ((authData[32]! & 0x40) === 0 || authData.length < 55) return null;
  const len = (authData[53]! << 8) | authData[54]!;
  return authData.length >= 55 + len ? base64url(authData.subarray(55, 55 + len)) : null;
}

export type PasskeyRow = { id: number; name: string; created_at: string; last_used_at: string | null };
export const toPasskey = (r: PasskeyRow): Passkey => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at });
const COLS = 'id, name, created_at, last_used_at';

export function passkeyRoutes(router: Router<Ctx>): void {
  router.add('GET', '/api/me/passkeys', async (ctx) => {
    const user = requireUser(ctx);
    const rows = await all<PasskeyRow>(ctx.db, `SELECT ${COLS} FROM passkeys WHERE user_id = ? ORDER BY id`, user.id);
    return { json: { passkeys: rows.map(toPasskey) } satisfies PasskeyListResponse };
  });

  router.add('POST', '/api/me/passkeys/options', async (ctx) => {
    const user = requireUser(ctx);
    const rows = await all<{ credential_id: string }>(ctx.db, 'SELECT credential_id FROM passkeys WHERE user_id = ?', user.id);
    const { handle } = (await first<{ handle: string }>(ctx.db, 'SELECT handle FROM users WHERE id = ?', user.id))!;
    return { json: { challenge: await newChallenge(ctx, user.id), handle, exclude: rows.map((r) => r.credential_id) } satisfies PasskeyOptionsResponse };
  });

  router.add('POST', '/api/me/passkeys', async (ctx) => {
    const user = requireUser(ctx);
    const body = await readJson(ctx.req);
    const clientData = field(body, 'clientDataJSON');
    const authData = field(body, 'authenticatorData');
    const publicKey = field(body, 'publicKey');
    const { credentialId, alg } = body;
    if (!clientData || !authData || !publicKey || typeof credentialId !== 'string' || (alg !== ES256 && alg !== RS256)) throw invalid();
    if (!await checkCeremony(ctx, 'webauthn.create', clientData, authData, user.id) || attestedId(authData) !== credentialId) throw invalid();
    try {
      await importKey(alg, publicKey);
    } catch {
      throw invalid();
    }
    const name = (typeof body.name === 'string' ? body.name.trim().slice(0, 40) : '') || 'Passkey';
    let row;
    try {
      row = await first<PasskeyRow>(ctx.db,
        `INSERT INTO passkeys (user_id, credential_id, public_key, alg, name, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT count(*) FROM passkeys WHERE user_id = ?1) < ?7 RETURNING ${COLS}`,
        user.id, credentialId, publicKey, alg, name, ctx.now().toISOString(), MAX_PASSKEYS);
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'passkey_exists', msg('Esa passkey xa está gardada.'));
      throw err;
    }
    if (!row) throw new HttpError(409, 'too_many_passkeys', msg('Podes ter como moito {n} passkeys.', { n: MAX_PASSKEYS }));
    return { status: 201, json: toPasskey(row) };
  });

  router.add('DELETE', '/api/me/passkeys/:id', async (ctx, { id }) => {
    const user = requireUser(ctx);
    const { changes } = await run(ctx.db, 'DELETE FROM passkeys WHERE id = ? AND user_id = ?', id!, user.id);
    if (changes === 0) throw notFound(msg('Passkey non atopada.'));
    return { status: 204 };
  });

  // ---- Entrar ----

  router.add('POST', '/api/auth/passkey/options', async (ctx) => {
    ctx.limiter.check(`passkey:${clientIp(ctx.req)}`);
    return { json: { challenge: await newChallenge(ctx, null) } satisfies PasskeyChallengeResponse };
  });

  router.add('POST', '/api/auth/passkey/login', async (ctx) => {
    ctx.limiter.check(`passkey-login:${clientIp(ctx.req)}`);
    const body = await readJson(ctx.req);
    const clientData = field(body, 'clientDataJSON');
    const authData = field(body, 'authenticatorData');
    const signature = field(body, 'signature');
    if (!clientData || !authData || !signature || typeof body.credentialId !== 'string') throw invalid();
    if (!await checkCeremony(ctx, 'webauthn.get', clientData, authData, null)) throw rejected();
    const row = await first<UserRow & { passkey_id: number; public_key: unknown; alg: number; disabled_at: string | null }>(ctx.db,
      `SELECT u.id, u.username, u.avatar_updated_at, u.disabled_at, p.id AS passkey_id, p.public_key, p.alg
       FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = ?`, body.credentialId);
    if (!row) throw new HttpError(401, 'unknown_passkey', msg('Esa passkey xa non está na túa conta. Entra co email.'));
    const signed = new Uint8Array(authData.length + 32);
    signed.set(authData);
    signed.set(new Uint8Array(await crypto.subtle.digest('SHA-256', clientData)), authData.length);
    const raw = row.alg === ES256 ? derToRaw(signature) : signature;
    const key = await importKey(row.alg, toBytes(row.public_key) as Bytes);
    if (!raw || !await crypto.subtle.verify(row.alg === ES256 ? { name: 'ECDSA', hash: 'SHA-256' } : RSA, key, raw, signed)) throw rejected();
    if (row.disabled_at !== null) throw disabledError();
    await run(ctx.db, 'UPDATE passkeys SET last_used_at = ? WHERE id = ?', ctx.now().toISOString(), row.passkey_id);
    return { json: { user: toUserPublic(row) } satisfies LoginResponse, headers: await openSession(ctx, row.id) };
  });
}
