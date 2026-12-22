import type { AdminMessageRequest } from './api.ts';
import type { Text } from './i18n.ts';
import { msg } from './texts.ts';

export const USERNAME_RE = /^[a-z0-9_.-]{3,24}$/;
export const MAX_NAME_LENGTH = 60;
export const MAX_IMAGE_BYTES = 100 * 1024;
export type ValidationError = { field: string; code: string; message: Text };

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsername(raw: unknown): ValidationError | null {
  if (typeof raw !== 'string' || !USERNAME_RE.test(normalizeUsername(raw))) {
    return { field: 'username', code: 'invalid_username', message: msg('3–24 caracteres: letras minúsculas, números, "_", "." ou "-".') };
  }
  return null;
}

export function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

/** Regla 27. La validación de verdad es recibir el código. */
export const normalizeEmail = (raw: string): string => raw.trim().toLowerCase();
export function validateEmail(raw: unknown): ValidationError | null {
  if (typeof raw !== 'string' || raw.length > 254 || !/^[^\s@<>",;:\\]+@[^\s@<>",;:\\.]+(\.[^\s@<>",;:\\.]+)+$/.test(normalizeEmail(raw))) {
    return { field: 'email', code: 'invalid_email', message: msg('Escribe un email válido.') };
  }
  return null;
}

export const charCount = (s: string) => Array.from(s).length;

// ---- Avisos del admin (regla 30) ----

export const MAX_MESSAGE_TITLE = 120;
export const MAX_MESSAGE_BODY = 400;
export const MAX_MESSAGE_USERS = 500;

/** Título 1–120 y texto 1–400 caracteres (texto plano), destinatarios 'all' o lista de ids (1–500, sin repetir). */
export function validateAdminMessage(raw: unknown): { ok: true; value: AdminMessageRequest } | { ok: false; error: ValidationError } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof AdminMessageRequest, unknown>>;
  const ids = r.userIds;
  if (ids !== 'all' && (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_MESSAGE_USERS || !ids.every(isPositiveInt) || new Set(ids).size !== ids.length)) {
    return { ok: false, error: { field: 'userIds', code: 'invalid_recipients', message: msg('Destinatarios non válidos.') } };
  }
  const title = typeof r.title === 'string' ? r.title.trim() : '';
  if (title === '' || charCount(title) > MAX_MESSAGE_TITLE || title.includes('\0')) {
    return { ok: false, error: { field: 'title', code: 'invalid_title', message: msg('O título ten que ter de 1 a {n} caracteres.', { n: MAX_MESSAGE_TITLE }) } };
  }
  const body = typeof r.body === 'string' ? r.body.replace(/\r\n?/g, '\n').trim() : '';
  if (body === '' || charCount(body) > MAX_MESSAGE_BODY || body.includes('\0')) {
    return { ok: false, error: { field: 'body', code: 'invalid_body', message: msg('O texto ten que ter de 1 a {n} caracteres.', { n: MAX_MESSAGE_BODY }) } };
  }
  return { ok: true, value: { userIds: ids as number[] | 'all', title, body } };
}
