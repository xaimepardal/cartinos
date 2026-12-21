// WebCrypto: funciona igual en Workers y en Node (tests).
/** `code`: HMAC de los códigos de acceso por email (regla 27). `vpn`: AES-256-GCM de las configuraciones WireGuard (regla 29). */
export type Keys = { code: CryptoKey; vpn: CryptoKey };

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

/** Subclaves independientes (HKDF-SHA256) por uso. */
export async function deriveKeys(secret: Uint8Array<ArrayBuffer>): Promise<Keys> {
  const ikm = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const params = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode(info) });
  return {
    code: await crypto.subtle.deriveKey(params('colegas/login-code/mac'), ikm, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
    vpn: await crypto.subtle.deriveKey(params('colegas/vpn/enc'), ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  };
}

export const randomToken = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** Identificador opaco de la cuenta (`users.handle`), el `user.id` de WebAuthn. */
export const newHandle = (): string => toHex(crypto.getRandomValues(new Uint8Array(16)));

export const sha256 = async (value: string): Promise<string> =>
  toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(value))));

/** Regla 27: HMAC, porque sin el secreto 6 cifras se probarían offline en nada. `scope`: el reto al que pertenece. */
export const codeHash = async (keys: Keys, scope: string, value: string): Promise<string> =>
  toHex(new Uint8Array(await crypto.subtle.sign('HMAC', keys.code, te.encode(`${scope}:${value}`))));

/** 6 cifras uniformes (se descarta el tramo que sesgaría el módulo). */
export function randomCode(): string {
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0]! >= 4_294_000_000);
  return String(buf[0]! % 1_000_000).padStart(6, '0');
}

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
