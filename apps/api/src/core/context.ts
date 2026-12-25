import type { Lang } from '@colegas/shared';
import type { Db } from './d1.ts';
import type { Keys } from './crypto.ts';
import type { RateLimiter } from './auth.ts';
import type { UserRow } from './model.ts';
import { HttpError } from './http.ts';
import type { Vapid } from './webpush.ts';
import type { Kv } from './backup.ts';
import type { FileStore } from './files.ts';
import type { SendMail } from './mail.ts';
import type { ReadRelease } from './releases.ts';
import type { UsageHit } from './usage.ts';
import type { Registry } from './module.ts';
import type { AiRunner } from './ai.ts';
import { msg } from './i18n.ts';

/** Bindings que necesita la app (worker.ts los tipa con D1Database/Fetcher). */
export type AppEnv = {
  DB: Db;
  ASSETS: { fetch(request: Request): Promise<Response> };
  COLEGAS_SECRET?: string;
  /** Punto P-256 sin comprimir en base64url (var). Sin las dos claves no se envía push. */
  VAPID_PUBLIC_KEY?: string;
  /** Escalar d en base64url (secret). */
  VAPID_PRIVATE_KEY?: string;
  /** mailto: o https: de contacto para los servicios push (var). */
  VAPID_SUBJECT?: string;
  /** Workers KV de copias de seguridad (regla 22). */
  BACKUPS?: Kv;
  /** R2: avatares e tickets. */
  FILES?: FileStore;
  /** Workers AI (regla 43) y su sustituto local. */
  AI?: AiRunner;
  AI_URL?: string;
  /** Emails de acceso (regla 27): clave de Resend (secret), remitente (var) y URL alternativa (solo local). */
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  RESEND_API_URL?: string;
  /** Token de GitHub para leer las releases (secret, opcional): sin él, el límite es por IP y las de Cloudflare son compartidas. */
  GITHUB_TOKEN?: string;
  /** Sustituto local de las releases de GitHub (regla 44). */
  GITHUB_RELEASES_URL?: string;
  /** Origen público, para los enlaces de los correos del cron (regla 40). Sin él no se envían. */
  APP_ORIGIN?: string;
  /** App Android (TWA): applicationId (var) e huellas SHA-256 do certificado separadas por comas (secret). */
  ANDROID_PACKAGE?: string;
  ANDROID_CERT_SHA256?: string;
};

export type Ctx = {
  db: Db;
  modules: Registry;
  keys: Keys;
  now: () => Date;
  limiter: RateLimiter;
  req: Request;
  url: URL;
  user: UserRow | null;
  /** El elegido en el perfil o, si no, el de Accept-Language (regla 38). */
  lang: Lang;
  /** Reglas 19, 32 y 33: el admin de la app pasa las comprobaciones de permisos de los módulos. */
  isAdmin: boolean;
  /** Aceptó las condiciones vigentes (regla 37). */
  termsAccepted: boolean;
  /** false: cuenta anterior a la regla 27, que aún no lo añadió. */
  hasEmail: boolean;
  sessionHash: string | null;
  /** Set-Cookie que renueva la sesión, como mucho una vez al día. */
  renewCookie: string | null;
  /** Lo activa notificationsInsert: tras responder se envían los push pendientes. */
  pushPending: boolean;
  /** Eventos de uso que añade la ruta a los que salen de su resultado (regla 41). */
  usage: UsageHit[];
  /** KV de copias (null si no hay binding). */
  backups: Kv | null;
  files: FileStore | null;
  ai: AiRunner | null;
  sendMail: SendMail;
  /** Última release publicada en GitHub (regla 44). */
  readRelease: ReadRelease;
  /** Claves VAPID, o null si no hay push configurado. */
  vapid: () => Promise<Vapid | null>;
};

export function requireUser(ctx: Ctx): UserRow {
  if (!ctx.user) throw new HttpError(401, 'unauthorized', msg('Inicia sesión.'));
  return ctx.user;
}

export function requireAdmin(ctx: Ctx): UserRow {
  const user = requireUser(ctx);
  if (!ctx.isAdmin) throw new HttpError(403, 'not_admin', msg('Só para administradores.'));
  return user;
}
