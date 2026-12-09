import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';

export type Keys = { enc: Buffer; mac: Buffer };

/** CARTINOS_SECRET: 32 bytes en hex (64 caracteres) o base64/base64url. */
export function parseSecret(raw: string | undefined): Buffer {
  if (!raw) throw new Error('CARTINOS_SECRET no está definido');
  const s = raw.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  if (buf.length !== 32) throw new Error('CARTINOS_SECRET debe tener 32 bytes (hex o base64)');
  return buf;
}

/** Subclaves independientes para cifrado y lookup a partir del secreto. */
export function deriveKeys(secret: Buffer): Keys {
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));
  return { enc: derive('cartinos/access-key/enc'), mac: derive('cartinos/access-key/mac') };
}

export const randomToken = (): string => randomBytes(32).toString('base64url');

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export const keyLookup = (keys: Keys, key: string): string => createHmac('sha256', keys.mac).update(key).digest('hex');

export function encryptKey(keys: Keys, key: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys.enc, iv);
  const ct = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

export function decryptKey(keys: Keys, blob: Uint8Array): string {
  const buf = Buffer.from(blob);
  const decipher = createDecipheriv('aes-256-gcm', keys.enc, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

/** Genera una clave de acceso nueva y lo que hay que guardar de ella. */
export function newAccessKey(keys: Keys): { key: string; lookup: string; enc: Buffer } {
  const key = randomToken();
  return { key, lookup: keyLookup(keys, key), enc: encryptKey(keys, key) };
}

export const accessLink = (publicUrl: string, key: string): string => `${publicUrl.replace(/\/+$/, '')}/acceso#k=${key}`;
