import type { Text } from '../core/i18n.ts';
import { charCount, type ValidationError } from '../core/validate.ts';
import { msg } from './i18n.ts';

// ---- VPN WireGuard (regla 29) ----

/** Metadatos del .conf de un usuario (nunca incluye el contenido). `updatedAt`: última subida del .conf. */
export type VpnInfo = { fileName: string; updatedAt: string; sizeBytes: number };

/** Enlace que un administrador deja junto a la VPN: solo https://, sin credenciales. */
export type VpnLink = { label: string; url: string };

/**
 * GET /products/:id/vpn (la propia) y GET /products/:id/members/:userId/vpn (administradores) → metadatos del .conf (null si no hay), notas (texto plano, '' si no hay)
 * y enlaces. Notas y enlaces pueden existir sin .conf. Todo se guarda cifrado.
 */
export type MyVpnResponse = { vpn: VpnInfo | null; notes: string; links: VpnLink[] };
/** GET /products/:id/vpn/config → text/plain del .conf (Cache-Control: no-store). Para el QR y la descarga. 404 si no hay. */

/**
 * PUT /products/:id/members/:userId/vpn {fileName, config} → MyVpnResponse (crea o sustituye el .conf; aviso 'vpn_updated').
 * DELETE /products/:id/members/:userId/vpn → 204: elimina el .conf, no las notas ni los enlaces (aviso 'vpn_removed'; 404 si no hay .conf).
 * El contenido se valida como configuración WireGuard de cliente. El admin no puede leer el .conf de otro usuario.
 */
export type AdminVpnRequest = { fileName: string; config: string };

/**
 * PATCH /products/:id/members/:userId/vpn {notes?, links?} → MyVpnResponse. Independiente del .conf. Notas ≤ 2000 caracteres
 * (texto plano); como mucho 10 enlaces {label 1–60, url https://}. Lo que se omite no cambia; notes '' y links []
 * los vacían. Si algo cambia, un aviso 'vpn_updated' por petición.
 */
export type AdminVpnExtrasRequest = { notes?: string; links?: VpnLink[] };

// ---- VPN WireGuard (regla 29) ----

/** Tamaño máximo del .conf en bytes UTF-8. */
export const MAX_VPN_CONFIG_BYTES = 8 * 1024;
export const MAX_VPN_FILE_NAME = 64;
export const DEFAULT_VPN_FILE_NAME = 'colegas.conf';

/** Clave WireGuard: base64 estándar de 32 bytes (43 caracteres + "="; el último solo puede llevar 4 bits). */
export const WG_KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

/** Nombre de archivo seguro (cabecera Content-Disposition, nombre del túnel): si no lo es, "colegas.conf". */
export function sanitizeVpnFileName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  return name.length <= MAX_VPN_FILE_NAME && /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.conf$/.test(name) ? name : DEFAULT_VPN_FILE_NAME;
}

/** host:porto con host = nome DNS, IPv4 ou [IPv6]; porto 1–65535. */
export function isWgEndpoint(raw: string): boolean {
  const m = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/.exec(raw);
  if (!m) return false;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return false;
  const host = m[1]!;
  if (host.startsWith('[')) return host.includes(':');
  return host.split('.').every((label) => /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}

type WgSection = { name: string; keys: Map<string, string> };

const vpnError = (message: Text): ValidationError => ({ field: 'config', code: 'invalid_vpn_config', message });

/**
 * Valida una configuración de cliente WireGuard: UTF-8 ≤ 8 KB, sin bytes nulos, una [Interface] con PrivateKey
 * (base64 de 32 bytes) y Address, y al menos un [Peer], cada un con PublicKey e Endpoint (host:porto).
 * Devuelve el texto con los saltos de línea normalizados (LF) y el nombre de archivo saneado.
 */
export function validateVpnConfig(raw: unknown): { ok: true; value: { fileName: string; config: string } } | { ok: false; error: ValidationError } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as { fileName?: unknown; config?: unknown };
  if (typeof r.config !== 'string' || r.config.trim() === '') return { ok: false, error: vpnError(msg('Falta o contido do ficheiro .conf.')) };
  if (r.config.includes('\0')) return { ok: false, error: vpnError(msg('O ficheiro contén bytes nulos: non é un .conf de texto.')) };
  if (/[\uD800-\uDFFF]/.test(r.config.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))) {
    return { ok: false, error: vpnError(msg('O ficheiro non é texto UTF-8 válido.')) };
  }
  const config = r.config.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (new TextEncoder().encode(config).length > MAX_VPN_CONFIG_BYTES) {
    return { ok: false, error: vpnError(msg('O ficheiro supera os {n} KB.', { n: MAX_VPN_CONFIG_BYTES / 1024 })) };
  }

  const sections: WgSection[] = [];
  for (const [i, line] of config.split('\n').entries()) {
    const text = line.replace(/#.*$/, '').trim();
    if (text === '') continue;
    const header = /^\[([A-Za-z]+)\]$/.exec(text);
    if (header) {
      sections.push({ name: header[1]!.toLowerCase(), keys: new Map() });
      continue;
    }
    const eq = text.indexOf('=');
    const current = sections.at(-1);
    if (eq <= 0 || !current) return { ok: false, error: vpnError(msg('Liña {i} non válida: agardábase [Sección] ou Chave = valor.', { i: i + 1 })) };
    current.keys.set(text.slice(0, eq).trim().toLowerCase(), text.slice(eq + 1).trim());
  }

  const unknown = sections.find((s) => s.name !== 'interface' && s.name !== 'peer');
  if (unknown) return { ok: false, error: vpnError(msg('Sección descoñecida [{name}]: só se admiten [Interface] e [Peer].', { name: unknown.name })) };
  const ifaces = sections.filter((s) => s.name === 'interface');
  if (ifaces.length === 0) return { ok: false, error: vpnError(msg('Falta a sección [Interface].')) };
  if (ifaces.length > 1) return { ok: false, error: vpnError(msg('Só pode haber unha sección [Interface].')) };
  const iface = ifaces[0]!;
  const privateKey = iface.keys.get('privatekey');
  if (!privateKey) return { ok: false, error: vpnError(msg('Falta PrivateKey en [Interface].')) };
  if (!WG_KEY_RE.test(privateKey)) return { ok: false, error: vpnError(msg('A PrivateKey de [Interface] non é unha chave WireGuard (base64 de 32 bytes).')) };
  if (!iface.keys.get('address')) return { ok: false, error: vpnError(msg('Falta Address en [Interface].')) };
  const peers = sections.filter((s) => s.name === 'peer');
  if (peers.length === 0) return { ok: false, error: vpnError(msg('Falta polo menos unha sección [Peer].')) };
  for (const [i, peer] of peers.entries()) {
    const which = peers.length === 1 ? '[Peer]' : `[Peer] n.º ${i + 1}`;
    const publicKey = peer.keys.get('publickey');
    if (!publicKey) return { ok: false, error: vpnError(msg('Falta PublicKey en {which}.', { which })) };
    if (!WG_KEY_RE.test(publicKey)) return { ok: false, error: vpnError(msg('A PublicKey de {which} non é unha chave WireGuard (base64 de 32 bytes).', { which })) };
    const endpoint = peer.keys.get('endpoint');
    if (!endpoint) return { ok: false, error: vpnError(msg('Falta Endpoint en {which}.', { which })) };
    if (!isWgEndpoint(endpoint)) return { ok: false, error: vpnError(msg('O Endpoint de {which} non é válido (host:porto).', { which })) };
  }
  return { ok: true, value: { fileName: sanitizeVpnFileName(r.fileName), config } };
}

export const MAX_VPN_NOTES = 2000;
export const MAX_VPN_LINKS = 10;
export const MAX_VPN_LINK_LABEL = 60;
export const MAX_VPN_LINK_URL = 2048;

/** Enlace seguro para mostrar: https:// absoluto, con host y sin credenciales. Devuelve la URL normalizada o null. */
export function safeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_VPN_LINK_URL || /[\s\0]/.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname === '' || u.username !== '' || u.password !== '') return null;
  return u.href;
}

/**
 * Notas y enlaces de la VPN (regla 29). Lo que se omite no cambia. Notas: texto plano ≤ 2000 caracteres, sin bytes
 * nulos, CRLF → LF y sin espacios al principio ni al final. Enlaces: ≤ 10, etiqueta 1–60 y url https:// sin credenciales.
 */
export function validateVpnExtras(raw: unknown): { ok: true; value: AdminVpnExtrasRequest } | { ok: false; error: ValidationError } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as { notes?: unknown; links?: unknown };
  if (r.notes === undefined && r.links === undefined) {
    return { ok: false, error: { field: 'notes', code: 'invalid_vpn_notes', message: msg('Non hai nada que gardar (notas ou ligazóns).') } };
  }
  const value: AdminVpnExtrasRequest = {};
  if (r.notes !== undefined) {
    if (typeof r.notes !== 'string' || r.notes.includes('\0')) {
      return { ok: false, error: { field: 'notes', code: 'invalid_vpn_notes', message: msg('As notas teñen que ser texto.') } };
    }
    const notes = r.notes.replace(/\r\n?/g, '\n').trim();
    if (charCount(notes) > MAX_VPN_NOTES) {
      return { ok: false, error: { field: 'notes', code: 'invalid_vpn_notes', message: msg('As notas non poden pasar de {n} caracteres.', { n: MAX_VPN_NOTES }) } };
    }
    value.notes = notes;
  }
  if (r.links !== undefined) {
    if (!Array.isArray(r.links)) return { ok: false, error: { field: 'links', code: 'invalid_vpn_links', message: msg('Ligazóns non válidas.') } };
    if (r.links.length > MAX_VPN_LINKS) {
      return { ok: false, error: { field: 'links', code: 'invalid_vpn_links', message: msg('Como moito {n} ligazóns.', { n: MAX_VPN_LINKS }) } };
    }
    const links: VpnLink[] = [];
    for (const [i, l] of (r.links as unknown[]).entries()) {
      const { label, url } = (typeof l === 'object' && l !== null ? l : {}) as { label?: unknown; url?: unknown };
      const text = typeof label === 'string' ? label.trim() : '';
      if (text === '' || charCount(text) > MAX_VPN_LINK_LABEL || /[\0\n\r]/.test(text)) {
        return { ok: false, error: { field: `links[${i}].label`, code: 'invalid_vpn_links', message: msg('Ligazón {i}: o texto ten que ter de 1 a {n} caracteres.', { i: i + 1, n: MAX_VPN_LINK_LABEL }) } };
      }
      const href = safeHttpsUrl(typeof url === 'string' ? url.trim() : url);
      if (!href) {
        return { ok: false, error: { field: `links[${i}].url`, code: 'invalid_vpn_links', message: msg('Ligazón {i}: o enderezo ten que empezar por https:// e non levar usuario nin contrasinal.', { i: i + 1 }) } };
      }
      links.push({ label: text, url: href });
    }
    value.links = links;
  }
  return { ok: true, value };
}
