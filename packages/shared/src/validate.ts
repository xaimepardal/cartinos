import { PERCENT_SCALE, shareAmountCents } from './money.ts';
import { addMonths, comparePeriods, isPeriod, type Period } from './period.ts';
import type { AddChargesRequest, AdminMessageRequest, AdminVpnExtrasRequest, GroupInput, ProductInput, ShareInput, VpnLink } from './api.ts';

export const USERNAME_RE = /^[a-z0-9_.-]{3,24}$/;
export const MAX_COST_CENTS = 10_000_000;
export const MAX_NAME_LENGTH = 60;
export const MAX_GROUP_NAME_LENGTH = 40;
export const MAX_IMAGE_BYTES = 100 * 1024;
/** Participantes por producto y miembros por grupo (además del creador). Acotan avisos y cuerpos (auditoría H3). */
export const MAX_SHARES = 50;
export const MAX_GROUP_MEMBERS = 50;
/** Regla 23: meses por petición de cargos atrasados y antigüedad máxima del primero (respecto al mes en curso). */
export const MAX_BACKFILL_MONTHS = 36;
export const MAX_BACKFILL_AGE_MONTHS = 120;
/** Regla 27: PIN de registro. */
export const PIN_RE = /^\d{4}$/;

export type ValidationError = { field: string; code: string; message: string };

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsername(raw: unknown): ValidationError | null {
  if (typeof raw !== 'string' || !USERNAME_RE.test(normalizeUsername(raw))) {
    return { field: 'username', code: 'invalid_username', message: '3–24 caracteres: letras minúsculas, números, "_", "." ou "-".' };
  }
  return null;
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function validateShare(s: unknown, i: number, ownerId: number): ValidationError | null {
  const field = `shares[${i}]`;
  if (typeof s !== 'object' || s === null) return { field, code: 'invalid_share', message: 'Participante non válido.' };
  const { userId, kind, value } = s as Partial<ShareInput>;
  if (!isPositiveInt(userId)) return { field, code: 'invalid_share', message: 'Usuario non válido.' };
  if (userId === ownerId) return { field, code: 'owner_share', message: 'O propietario non pode ser participante.' };
  if (kind !== 'fixed' && kind !== 'percent') return { field, code: 'invalid_share', message: 'Tipo de reparto non válido.' };
  if (!isPositiveInt(value)) return { field, code: 'invalid_share', message: 'A parte debe ser maior que 0.' };
  if (kind === 'percent' && value > PERCENT_SCALE) return { field, code: 'invalid_share', message: 'Máximo 100 %.' };
  return null;
}

/** Valida un producto completo. Devuelve el input normalizado o la lista de errores. */
export function validateProductInput(
  raw: unknown,
  ownerId: number,
): { ok: true; value: ProductInput } | { ok: false; errors: ValidationError[] } {
  const errors: ValidationError[] = [];
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<ProductInput>;

  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    errors.push({ field: 'name', code: 'invalid_name', message: `Nome de 1 a ${MAX_NAME_LENGTH} caracteres.` });
  }

  const cost = r.monthlyCostCents;
  if (!isPositiveInt(cost) || cost > MAX_COST_CENTS) {
    errors.push({ field: 'monthlyCostCents', code: 'invalid_cost', message: 'Prezo mensual non válido.' });
  }

  const billingDay = r.billingDay ?? 1;
  if (!isPositiveInt(billingDay) || billingDay > 31) {
    errors.push({ field: 'billingDay', code: 'invalid_billing_day', message: 'Día de pagamento entre 1 e 31.' });
  }

  const priceFrom = r.priceFrom;
  if (priceFrom !== undefined && !isPeriod(priceFrom)) {
    errors.push({ field: 'priceFrom', code: 'invalid_period', message: 'Mes non válido (AAAA-MM).' });
  }

  const groupId = r.groupId ?? null;
  if (groupId !== null && !isPositiveInt(groupId)) {
    errors.push({ field: 'groupId', code: 'invalid_group', message: 'Grupo non válido.' });
  }

  const shares = Array.isArray(r.shares) ? r.shares : [];
  if (r.shares !== undefined && !Array.isArray(r.shares)) {
    errors.push({ field: 'shares', code: 'invalid_shares', message: 'Participantes non válidos.' });
  }
  if (shares.length > MAX_SHARES) {
    errors.push({ field: 'shares', code: 'too_many_shares', message: `Máximo ${MAX_SHARES} participantes.` });
  }
  shares.forEach((s, i) => {
    const e = validateShare(s, i, ownerId);
    if (e) errors.push(e);
  });
  const ids = shares.map((s) => s.userId);
  if (new Set(ids).size !== ids.length) {
    errors.push({ field: 'shares', code: 'duplicate_user', message: 'Un usuario aparece dúas veces.' });
  }

  if (errors.length === 0 && isPositiveInt(cost)) {
    const assigned = shares.reduce((sum, s) => sum + shareAmountCents(cost, s.kind, s.value), 0);
    if (assigned > cost) {
      errors.push({ field: 'shares', code: 'over_assigned', message: 'As partes superan o prezo mensual.' });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      monthlyCostCents: cost as number,
      billingDay: billingDay as number,
      groupId,
      shares: shares.map(({ userId, kind, value }) => ({ userId, kind, value })),
      ...(priceFrom !== undefined ? { priceFrom } : {}),
    },
  };
}

/** Regla 25: Σ partes ≤ precio en cada uno de los tramos indicados (el vigente y los futuros). */
export function validateSharesWithinPrices(shares: readonly Pick<ShareInput, 'kind' | 'value'>[], prices: readonly number[]): ValidationError | null {
  for (const cost of prices) {
    const assigned = shares.reduce((sum, s) => sum + shareAmountCents(cost, s.kind, s.value), 0);
    if (assigned > cost) {
      return { field: 'shares', code: 'over_assigned', message: 'As partes superan o prezo mensual nalgún mes vixente ou programado.' };
    }
  }
  return null;
}

/**
 * Regla 23: alta de meses anteriores. `current` es el mes en curso (calendario de Madrid): `to` no puede pasarlo,
 * el rango tiene como mucho MAX_BACKFILL_MONTHS meses y `from` no puede ser anterior a MAX_BACKFILL_AGE_MONTHS meses atrás.
 */
export function validateAddCharges(raw: unknown, current: Period): { ok: true; value: AddChargesRequest } | { ok: false; errors: ValidationError[] } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<AddChargesRequest>;
  const errors: ValidationError[] = [];
  const { from, to, amountCents } = r;
  if (!isPeriod(from)) errors.push({ field: 'from', code: 'invalid_period', message: 'Mes inicial non válido (AAAA-MM).' });
  if (!isPeriod(to)) errors.push({ field: 'to', code: 'invalid_period', message: 'Mes final non válido (AAAA-MM).' });
  if (isPeriod(from) && isPeriod(to)) {
    if (comparePeriods(from, to) > 0) errors.push({ field: 'from', code: 'invalid_period', message: 'O mes inicial é posterior ao final.' });
    else if (comparePeriods(to, from) >= MAX_BACKFILL_MONTHS) {
      errors.push({ field: 'from', code: 'invalid_period', message: `Como moito ${MAX_BACKFILL_MONTHS} meses dunha vez.` });
    }
    if (comparePeriods(to, current) > 0) errors.push({ field: 'to', code: 'invalid_period', message: 'Non se poden dar de alta meses futuros.' });
    if (comparePeriods(from, addMonths(current, -MAX_BACKFILL_AGE_MONTHS)) < 0) {
      errors.push({ field: 'from', code: 'invalid_period', message: `Como moito ${MAX_BACKFILL_AGE_MONTHS / 12} anos atrás.` });
    }
  }
  if (!isPositiveInt(amountCents) || amountCents > MAX_COST_CENTS) {
    errors.push({ field: 'amountCents', code: 'invalid_amount', message: 'Importe non válido.' });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { from: from as Period, to: to as Period, amountCents: amountCents as number } };
}

/** Regla 23: importe corregido de un cargo no pagado (0 = condonado). */
export function validateChargeAmount(raw: unknown): ValidationError | null {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as { amountCents?: unknown };
  const a = v.amountCents;
  if (typeof a !== 'number' || !Number.isSafeInteger(a) || a < 0 || a > MAX_COST_CENTS) {
    return { field: 'amountCents', code: 'invalid_amount', message: 'Importe non válido (0 = condonado).' };
  }
  return null;
}

/** Regla 27: PIN de 4 dígitos (formato; sin PIN lo decide el servidor: 403 pin_required). Ningún error de formato cuenta como fallo. */
export const isPinMissing = (raw: unknown): boolean => raw === undefined || raw === null || raw === '';
export function validatePin(raw: unknown): ValidationError | null {
  if (isPinMissing(raw)) return { field: 'pin', code: 'pin_required', message: 'Fai falta o PIN de rexistro.' };
  if (typeof raw !== 'string' || !PIN_RE.test(raw)) return { field: 'pin', code: 'invalid_pin_format', message: 'O PIN son 4 díxitos.' };
  return null;
}

export function validateGroupName(raw: unknown): ValidationError | null {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (name.length < 1 || name.length > MAX_GROUP_NAME_LENGTH) {
    return { field: 'name', code: 'invalid_name', message: `Nome de 1 a ${MAX_GROUP_NAME_LENGTH} caracteres.` };
  }
  return null;
}

export function validateGroupInput(raw: unknown): { ok: true; value: GroupInput } | { ok: false; errors: ValidationError[] } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<GroupInput>;
  const errors: ValidationError[] = [];
  const nameError = validateGroupName(r.name);
  if (nameError) errors.push(nameError);
  const ids = r.memberIds ?? [];
  if (!Array.isArray(ids) || !ids.every(isPositiveInt) || new Set(ids).size !== ids.length) {
    errors.push({ field: 'memberIds', code: 'invalid_members', message: 'Membros non válidos.' });
  } else if (ids.length > MAX_GROUP_MEMBERS) {
    errors.push({ field: 'memberIds', code: 'too_many_members', message: `Máximo ${MAX_GROUP_MEMBERS} membros.` });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name: (r.name as string).trim(), memberIds: ids } };
}

// ---- VPN WireGuard (regla 29) ----

/** Tamaño máximo del .conf en bytes UTF-8. */
export const MAX_VPN_CONFIG_BYTES = 8 * 1024;
export const MAX_VPN_FILE_NAME = 64;
export const DEFAULT_VPN_FILE_NAME = 'cartinos.conf';

/** Clave WireGuard: base64 estándar de 32 bytes (43 caracteres + "="; el último solo puede llevar 4 bits). */
export const WG_KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

/** Nombre de archivo seguro (cabecera Content-Disposition, nombre del túnel): si no lo es, "cartinos.conf". */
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

const vpnError = (message: string): ValidationError => ({ field: 'config', code: 'invalid_vpn_config', message });

/**
 * Valida una configuración de cliente WireGuard: UTF-8 ≤ 8 KB, sin bytes nulos, una [Interface] con PrivateKey
 * (base64 de 32 bytes) y Address, y al menos un [Peer], cada un con PublicKey e Endpoint (host:porto).
 * Devuelve el texto con los saltos de línea normalizados (LF) y el nombre de archivo saneado.
 */
export function validateVpnConfig(raw: unknown): { ok: true; value: { fileName: string; config: string } } | { ok: false; error: ValidationError } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as { fileName?: unknown; config?: unknown };
  if (typeof r.config !== 'string' || r.config.trim() === '') return { ok: false, error: vpnError('Falta o contido do ficheiro .conf.') };
  if (r.config.includes('\0')) return { ok: false, error: vpnError('O ficheiro contén bytes nulos: non é un .conf de texto.') };
  if (/[\uD800-\uDFFF]/.test(r.config.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))) {
    return { ok: false, error: vpnError('O ficheiro non é texto UTF-8 válido.') };
  }
  const config = r.config.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (new TextEncoder().encode(config).length > MAX_VPN_CONFIG_BYTES) {
    return { ok: false, error: vpnError(`O ficheiro supera os ${MAX_VPN_CONFIG_BYTES / 1024} KB.`) };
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
    if (eq <= 0 || !current) return { ok: false, error: vpnError(`Liña ${i + 1} non válida: agardábase [Sección] ou Chave = valor.`) };
    current.keys.set(text.slice(0, eq).trim().toLowerCase(), text.slice(eq + 1).trim());
  }

  const unknown = sections.find((s) => s.name !== 'interface' && s.name !== 'peer');
  if (unknown) return { ok: false, error: vpnError(`Sección descoñecida [${unknown.name}]: só se admiten [Interface] e [Peer].`) };
  const ifaces = sections.filter((s) => s.name === 'interface');
  if (ifaces.length === 0) return { ok: false, error: vpnError('Falta a sección [Interface].') };
  if (ifaces.length > 1) return { ok: false, error: vpnError('Só pode haber unha sección [Interface].') };
  const iface = ifaces[0]!;
  const privateKey = iface.keys.get('privatekey');
  if (!privateKey) return { ok: false, error: vpnError('Falta PrivateKey en [Interface].') };
  if (!WG_KEY_RE.test(privateKey)) return { ok: false, error: vpnError('A PrivateKey de [Interface] non é unha chave WireGuard (base64 de 32 bytes).') };
  if (!iface.keys.get('address')) return { ok: false, error: vpnError('Falta Address en [Interface].') };
  const peers = sections.filter((s) => s.name === 'peer');
  if (peers.length === 0) return { ok: false, error: vpnError('Falta polo menos unha sección [Peer].') };
  for (const [i, peer] of peers.entries()) {
    const which = peers.length === 1 ? '[Peer]' : `[Peer] n.º ${i + 1}`;
    const publicKey = peer.keys.get('publickey');
    if (!publicKey) return { ok: false, error: vpnError(`Falta PublicKey en ${which}.`) };
    if (!WG_KEY_RE.test(publicKey)) return { ok: false, error: vpnError(`A PublicKey de ${which} non é unha chave WireGuard (base64 de 32 bytes).`) };
    const endpoint = peer.keys.get('endpoint');
    if (!endpoint) return { ok: false, error: vpnError(`Falta Endpoint en ${which}.`) };
    if (!isWgEndpoint(endpoint)) return { ok: false, error: vpnError(`O Endpoint de ${which} non é válido (host:porto).`) };
  }
  return { ok: true, value: { fileName: sanitizeVpnFileName(r.fileName), config } };
}

export const MAX_VPN_NOTES = 2000;
export const MAX_VPN_LINKS = 10;
export const MAX_VPN_LINK_LABEL = 60;
export const MAX_VPN_LINK_URL = 2048;

const charCount = (s: string) => Array.from(s).length;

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
    return { ok: false, error: { field: 'notes', code: 'invalid_vpn_notes', message: 'Non hai nada que gardar (notas ou ligazóns).' } };
  }
  const value: AdminVpnExtrasRequest = {};
  if (r.notes !== undefined) {
    if (typeof r.notes !== 'string' || r.notes.includes('\0')) {
      return { ok: false, error: { field: 'notes', code: 'invalid_vpn_notes', message: 'As notas teñen que ser texto.' } };
    }
    const notes = r.notes.replace(/\r\n?/g, '\n').trim();
    if (charCount(notes) > MAX_VPN_NOTES) {
      return { ok: false, error: { field: 'notes', code: 'invalid_vpn_notes', message: `As notas non poden pasar de ${MAX_VPN_NOTES} caracteres.` } };
    }
    value.notes = notes;
  }
  if (r.links !== undefined) {
    if (!Array.isArray(r.links)) return { ok: false, error: { field: 'links', code: 'invalid_vpn_links', message: 'Ligazóns non válidas.' } };
    if (r.links.length > MAX_VPN_LINKS) {
      return { ok: false, error: { field: 'links', code: 'invalid_vpn_links', message: `Como moito ${MAX_VPN_LINKS} ligazóns.` } };
    }
    const links: VpnLink[] = [];
    for (const [i, l] of (r.links as unknown[]).entries()) {
      const { label, url } = (typeof l === 'object' && l !== null ? l : {}) as { label?: unknown; url?: unknown };
      const text = typeof label === 'string' ? label.trim() : '';
      if (text === '' || charCount(text) > MAX_VPN_LINK_LABEL || /[\0\n\r]/.test(text)) {
        return { ok: false, error: { field: `links[${i}].label`, code: 'invalid_vpn_links', message: `Ligazón ${i + 1}: o texto ten que ter de 1 a ${MAX_VPN_LINK_LABEL} caracteres.` } };
      }
      const href = safeHttpsUrl(typeof url === 'string' ? url.trim() : url);
      if (!href) {
        return { ok: false, error: { field: `links[${i}].url`, code: 'invalid_vpn_links', message: `Ligazón ${i + 1}: o enderezo ten que empezar por https:// e non levar usuario nin contrasinal.` } };
      }
      links.push({ label: text, url: href });
    }
    value.links = links;
  }
  return { ok: true, value };
}

// ---- Avisos del admin (regla 30) ----

export const MAX_MESSAGE_TITLE = 120;
export const MAX_MESSAGE_BODY = 400;
export const MAX_MESSAGE_USERS = 500;

/** Título 1–120 y texto 1–400 caracteres (texto plano), destinatarios 'all' o lista de ids (1–500, sin repetir). */
export function validateAdminMessage(raw: unknown): { ok: true; value: AdminMessageRequest } | { ok: false; error: ValidationError } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof AdminMessageRequest, unknown>>;
  const ids = r.userIds;
  if (ids !== 'all' && (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_MESSAGE_USERS || !ids.every(isPositiveInt) || new Set(ids).size !== ids.length)) {
    return { ok: false, error: { field: 'userIds', code: 'invalid_recipients', message: 'Destinatarios non válidos.' } };
  }
  const title = typeof r.title === 'string' ? r.title.trim() : '';
  if (title === '' || charCount(title) > MAX_MESSAGE_TITLE || title.includes('\0')) {
    return { ok: false, error: { field: 'title', code: 'invalid_title', message: `O título ten que ter de 1 a ${MAX_MESSAGE_TITLE} caracteres.` } };
  }
  const body = typeof r.body === 'string' ? r.body.replace(/\r\n?/g, '\n').trim() : '';
  if (body === '' || charCount(body) > MAX_MESSAGE_BODY || body.includes('\0')) {
    return { ok: false, error: { field: 'body', code: 'invalid_body', message: `O texto ten que ter de 1 a ${MAX_MESSAGE_BODY} caracteres.` } };
  }
  return { ok: true, value: { userIds: ids as number[] | 'all', title, body } };
}
