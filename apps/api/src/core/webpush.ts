// Web Push con WebCrypto, sin librerías: VAPID (RFC 8292) y cifrado aes128gcm (RFC 8291 + RFC 8188).
import { base64url, fromBase64 } from './crypto.ts';

const te = new TextEncoder();
export const RECORD_SIZE = 4096;
/** Cabe en un único registro: rs − tag(16) − delimitador(1). */
export const MAX_PLAINTEXT = RECORD_SIZE - 17;

type Bytes = Uint8Array<ArrayBuffer>;

export function b64uDecode(s: string): Bytes {
  const out = fromBase64(s.replace(/\s+/g, ''));
  if (!out) throw new Error('base64url no válido');
  return out;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Punto P-256 sin comprimir (65 bytes, 0x04|x|y) → JWK con x/y (y d opcional). */
type Jwk = { kty: 'EC'; crv: 'P-256'; x: string; y: string; d?: string; ext: boolean };

function p256Jwk(publicRaw: Uint8Array, d?: Uint8Array): Jwk {
  if (publicRaw.length !== 65 || publicRaw[0] !== 4) throw new Error('Clave pública P-256 no válida');
  const jwk: Jwk = { kty: 'EC', crv: 'P-256', x: base64url(publicRaw.subarray(1, 33)), y: base64url(publicRaw.subarray(33)), ext: true };
  if (d) jwk.d = base64url(d);
  return jwk;
}

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// ---- VAPID (RFC 8292) ----

export type Vapid = { publicKey: string; privateKey: CryptoKey; subject: string };

/** Importa el par VAPID: pública = punto sin comprimir en base64url, privada = escalar d en base64url. */
export async function importVapid(publicKey: string, privateKey: string, subject: string): Promise<Vapid> {
  const d = b64uDecode(privateKey);
  if (d.length !== 32) throw new Error('VAPID_PRIVATE_KEY debe ser el escalar d de 32 bytes en base64url');
  const jwk = p256Jwk(b64uDecode(publicKey), d);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { publicKey, privateKey: key, subject };
}

/** Cabecera Authorization `vapid t=<JWT ES256>, k=<clave pública>` para el origen del endpoint. */
export async function vapidAuthorization(vapid: Vapid, endpoint: string, now: Date, ttlSeconds = 12 * 3600): Promise<string> {
  const enc = (o: object) => base64url(te.encode(JSON.stringify(o)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + ttlSeconds, sub: vapid.subject };
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc(claims)}`;
  // WebCrypto firma ECDSA en formato r|s (IEEE P1363), que es justo lo que pide JWS.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapid.privateKey, te.encode(unsigned)));
  return `vapid t=${unsigned}.${base64url(sig)}, k=${vapid.publicKey}`;
}

// ---- Cifrado aes128gcm (RFC 8291) ----

export type EncryptOptions = {
  /** Solo tests (vector del apéndice A): par efímero del servidor y salt fijos. */
  serverKeys?: { publicRaw: Bytes; privateD: Bytes };
  salt?: Bytes;
};

/** Cifra `plaintext` para una suscripción (p256dh y auth en base64url). Devuelve el cuerpo completo (cabecera + registro). */
export async function encryptPayload(plaintext: Uint8Array, p256dh: string, auth: string, opts: EncryptOptions = {}): Promise<Bytes> {
  if (plaintext.length > MAX_PLAINTEXT) throw new Error('Payload demasiado grande');
  const uaPublic = b64uDecode(p256dh);
  const authSecret = b64uDecode(auth);
  if (authSecret.length !== 16) throw new Error('auth debe tener 16 bytes');

  const ecdh = { name: 'ECDH', namedCurve: 'P-256' } as const;
  let asPrivate: CryptoKey;
  let asPublic: Bytes;
  if (opts.serverKeys) {
    asPublic = opts.serverKeys.publicRaw;
    asPrivate = await crypto.subtle.importKey('jwk', p256Jwk(asPublic, opts.serverKeys.privateD), ecdh, false, ['deriveBits']);
  } else {
    const pair = (await crypto.subtle.generateKey(ecdh, true, ['deriveBits'])) as { publicKey: CryptoKey; privateKey: CryptoKey };
    asPrivate = pair.privateKey;
    asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  }
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, ecdh, false, []);
  // `public` es el nombre del parámetro en WebCrypto (workers-types lo tipa como `$public`).
  const ecdhParams = { name: 'ECDH', public: uaKey } as unknown as Parameters<SubtleCrypto['deriveBits']>[0];
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdhParams, asPrivate, 256));

  // §3.4: IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" 0x00 ua_public as_public, 32)
  const keyInfo = concat(te.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  // RFC 8188 §2.2–2.3
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);

  // Un único registro: plaintext + delimitador 0x02 (último registro), sin relleno adicional.
  const padded = concat(plaintext, new Uint8Array([2]));
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, padded));

  const header = new Uint8Array(16 + 4 + 1);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  return concat(header, asPublic, ciphertext);
}

// ---- Envío ----

/** Tiempo máximo de un envío (H4): un servicio que no responde no debe colgar la invocación. */
export const PUSH_TIMEOUT_MS = 10_000;

/** Servicios push de los navegadores (H2): el Worker solo hace fetch a estos hosts. */
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
const PUSH_HOST_SUFFIXES = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

/** https, puerto 443, sin credenciales, sin IP literal y con host de un servicio push conocido. */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return false;
  const host = url.hostname;
  // IPv6 entre corchetes o IPv4 (el parser normaliza 0x7f.1, 2130706433, etc. a decimal con puntos).
  if (host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

export type PushSubscriptionRow = { endpoint: string; p256dh: string; auth: string };
/** ok: aceptado · gone: 404/410, borrar suscripción · failed: error definitivo · retry: error transitorio. */
export type PushResult = 'ok' | 'gone' | 'failed' | 'retry';
export type FetchFn = (input: Request) => Promise<Response>;

export async function sendPush(
  fetchFn: FetchFn,
  sub: PushSubscriptionRow,
  payload: string,
  authorization: string,
  ttl = 86_400,
  timeoutMs = PUSH_TIMEOUT_MS,
): Promise<PushResult> {
  // Un endpoint fuera de la lista (p. ej. de una copia antigua) no va a valer nunca: se borra.
  if (!isAllowedPushEndpoint(sub.endpoint)) return 'gone';
  let body: Bytes;
  try {
    body = await encryptPayload(te.encode(payload), sub.p256dh, sub.auth);
  } catch (err) {
    // H3: un error local (payload demasiado grande, clave rara) no prueba que la suscripción haya caducado: no se borra.
    console.error('push: no se pudo cifrar:', (err as Error).message);
    return 'failed';
  }
  let res: Response;
  try {
    res = await fetchFn(new Request(sub.endpoint, {
      method: 'POST',
      // H2/H4: sin seguir redirecciones y con tiempo máximo.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        authorization,
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(ttl),
        urgency: 'normal',
      },
      body,
    }));
  } catch {
    return 'retry';
  }
  await res.body?.cancel().catch(() => {});
  if (res.status >= 300 && res.status < 400) return 'failed';
  if (res.ok) return 'ok';
  if (res.status === 404 || res.status === 410) return 'gone';
  if (res.status === 429 || res.status >= 500) return 'retry';
  console.error('push: respuesta', res.status, new URL(sub.endpoint).host);
  return 'failed';
}

/** Par VAPID nuevo: pública (punto sin comprimir) y privada (escalar d), ambas en base64url. */
export async function generateVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as {
    publicKey: CryptoKey; privateKey: CryptoKey;
  };
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as { d?: string };
  return { publicKey: base64url(raw), privateKey: jwk.d! };
}
