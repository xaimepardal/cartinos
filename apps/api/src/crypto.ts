// WebCrypto: funciona igual en Workers y en Node (tests y CLI de admin).
/**
 * `pin`: HMAC del PIN de registro (regla 27), subclave propia para no mezclarlo con las claves de acceso.
 * `vpn`: AES-256-GCM de las configuraciones WireGuard (regla 29), también con subclave propia.
 */
export type Keys = { enc: CryptoKey; mac: CryptoKey; pin: CryptoKey; vpn: CryptoKey };

const te = new TextEncoder();

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function fromBase64(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(s.replaceAll('-', '+').replaceAll('_', '/'));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export const base64url = (b: Uint8Array): string =>
  btoa(Array.from(b, (x) => String.fromCharCode(x)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

/** COLEGAS_SECRET: 32 bytes en hex (64 caracteres) o base64/base64url. */
export function parseSecret(raw: string | undefined): Uint8Array<ArrayBuffer> {
  if (!raw) throw new Error('COLEGAS_SECRET no está definido.');
  const s = raw.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(s) ? Uint8Array.from(s.match(/../g)!, (h) => parseInt(h, 16)) : fromBase64(s);
  if (buf?.length !== 32) throw new Error('COLEGAS_SECRET debe tener 32 bytes (hex o base64).');
  return buf;
}

/** Subclaves independientes (HKDF-SHA256) para cifrado y lookup. `prefix` distinto solo para scripts/rekey.ts. */
export async function deriveKeys(secret: Uint8Array<ArrayBuffer>, prefix = 'colegas'): Promise<Keys> {
  const ikm = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const params = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode(info) });
  return {
    enc: await crypto.subtle.deriveKey(params(`${prefix}/access-key/enc`), ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    mac: await crypto.subtle.deriveKey(params(`${prefix}/access-key/mac`), ikm, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
    pin: await crypto.subtle.deriveKey(params(`${prefix}/registration-pin/mac`), ikm, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
    vpn: await crypto.subtle.deriveKey(params(`${prefix}/vpn/enc`), ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  };
}

export const randomToken = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));

export const sha256 = async (value: string): Promise<string> =>
  toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(value))));

export const keyLookup = async (keys: Keys, key: string): Promise<string> =>
  toHex(new Uint8Array(await crypto.subtle.sign('HMAC', keys.mac, te.encode(key))));

/** Regla 27: el PIN nunca se guarda en claro; solo su HMAC (sin el secreto, 4 dígitos no se pueden probar offline). */
export const pinHash = async (keys: Keys, pin: string): Promise<string> =>
  toHex(new Uint8Array(await crypto.subtle.sign('HMAC', keys.pin, te.encode(`pin:${pin}`))));

const TAG = 16;

/** AES-256-GCM. Formato guardado: iv(12) | tag(16) | ct. WebCrypto devuelve ct|tag. */
export async function encryptText(key: CryptoKey, text: string): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(text)));
  const blob = new Uint8Array(out.length + 12);
  blob.set(iv);
  blob.set(out.subarray(out.length - TAG), 12);
  blob.set(out.subarray(0, out.length - TAG), 12 + TAG);
  return blob;
}

export async function decryptText(key: CryptoKey, blob: Uint8Array): Promise<string> {
  const ctTag = new Uint8Array(blob.length - 12);
  ctTag.set(blob.subarray(12 + TAG));
  ctTag.set(blob.subarray(12, 12 + TAG), blob.length - 12 - TAG);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(0, 12) }, key, ctTag);
  return new TextDecoder().decode(plain);
}

export const encryptKey = (keys: Keys, key: string): Promise<Uint8Array> => encryptText(keys.enc, key);
export const decryptKey = (keys: Keys, blob: Uint8Array): Promise<string> => decryptText(keys.enc, blob);

/** Genera una clave de acceso nueva y lo que hay que guardar de ella. */
export async function newAccessKey(keys: Keys): Promise<{ key: string; lookup: string; enc: Uint8Array }> {
  const key = randomToken();
  return { key, lookup: await keyLookup(keys, key), enc: await encryptKey(keys, key) };
}

export const accessLink = (origin: string, key: string): string => `${origin.replace(/\/+$/, '')}/acceso#k=${key}`;
