/**
 * Contrato HTTP entre apps/api y apps/web. Todas las rutas cuelgan de /api.
 * Importes en céntimos; porcentajes en puntos básicos (10000 = 100 %); periodos 'YYYY-MM'.
 */
import type { Lang } from './i18n.ts';
import type { Invitation } from './invitations.ts';

export type ApiError = { error: { code: string; message: string; field?: string } };

export type UserPublic = {
  id: number;
  username: string;
  /** null si no tiene foto. Cambia al actualizarla: usar como ?v= en /api/users/:id/avatar. */
  avatarVersion: string | null;
};

// ---- Auth y perfil ----

// Regla 27. Entrar o registrarse: /auth/email/start → /auth/email/verify → (si no hay cuenta) /auth/register.

/**
 * POST /auth/email/start (y /me/email/start, con sesión: añadir o cambiar el email). Envía código y enlace. Responde lo
 * mismo tenga cuenta o no. 429 too_many_emails, 502 email_failed, 503 email_unavailable.
 */
export type EmailStartRequest = { email: string };
export type EmailStartResponse = { challenge: string; expiresAt: string };
/** POST /auth/email/check: de quién es el enlace, sin gastarlo. `user` null si aún no tiene cuenta. 401 link_expired. */
export type EmailCheckResponse = { email: string; user: UserPublic | null };
/**
 * POST /auth/email/verify. Con cuenta: `user` + cookie de sesión. Sin cuenta: `ticket` para /auth/register (30 min).
 * 401 invalid_code | code_expired (también tras 5 fallos) | link_expired; 403 registration_closed | users_full | account_disabled.
 */
export type EmailVerifyRequest = { challenge: string; code: string } | { token: string };
export type EmailVerifyResponse = { user: UserPublic } | { ticket: string; email: string };

/** POST /auth/register → 201 + cookie de sesión. `terms`: TERMS_VERSION aceptada (400 terms_required). 409 username_taken | email_taken; 401 ticket_expired; 403 registration_closed | users_full. */
export type RegisterRequest = { username: string; ticket: string; terms: string };
export type RegisterResponse = { user: UserPublic };

/** Regla 39: lo que ocupa un usuario con foto, imágenes de producto y tickets. 413 storage_full si no le cabe; app_storage_full si no cabe en la app. */
export type StorageUsage = { usedBytes: number; limitBytes: number };

/** GET /me/account */
export type MyAccountResponse = { email: string | null; storage: StorageUsage };
/** POST /me/email/verify {challenge, code} (409 email_taken). */
export type ChangeEmailResponse = { email: string | null };

export const MAX_PASSKEYS = 10;
export type Passkey = { id: number; name: string; createdAt: string; lastUsedAt: string | null };
/** GET /me/passkeys. DELETE /me/passkeys/:id → 204 */
export type PasskeyListResponse = { passkeys: Passkey[] };
/** POST /auth/passkey/options */
export type PasskeyChallengeResponse = { challenge: string };
/** POST /me/passkeys/options. `handle`: user.id de WebAuthn (hex); `exclude`: ids de credencial que ya tiene la cuenta. */
export type PasskeyOptionsResponse = PasskeyChallengeResponse & { handle: string; exclude: string[] };
/** POST /me/passkeys → 201 Passkey. Binarios en base64url; publicKey en SPKI; alg COSE (-7 o -257). */
export type PasskeyCreateRequest = {
  credentialId: string; publicKey: string; alg: number; clientDataJSON: string; authenticatorData: string; name: string;
};
/** POST /auth/passkey/login → LoginResponse + cookie de sesión. */
export type PasskeyLoginRequest = { credentialId: string; clientDataJSON: string; authenticatorData: string; signature: string };

export type LoginResponse = { user: UserPublic };

/** POST /auth/logout → 204. POST /auth/logout-others → 204 (cierra las demás sesiones de la cuenta). */

/** POST /me/delete → 204. 400 name_mismatch; 409 last_admin (regla 34). */
export type DeleteAccountRequest = { username: string };

/** GET /me → 200 | 401. `locale`: idioma elegido en el perfil; null, el del dispositivo (regla 38). `newRelease`: hay novedades sin ver (regla 44). Cada módulo puede añadir campos suyos (p. ej. SubsMe). */
export type MeResponse = { user: UserPublic; unreadNotifications: number; isAdmin: boolean; hasEmail: boolean; termsAccepted: boolean; hidden: boolean; locale: Lang | null; usage: boolean; newRelease: boolean };

/** PATCH /me → 200 | 409 username_taken. `hidden`: no sale en las búsquedas ni se le puede invitar (regla 35). `usage`: se registra su uso; al apagarlo se borra (regla 41). */
export type UpdateMeRequest = { username?: string; hidden?: boolean; usage?: boolean; locale?: Lang | null };
export type UpdateMeResponse = { user: UserPublic };

/** PUT /me/avatar (body binario image/webp, máx. 100 KB) → UpdateMeResponse. DELETE /me/avatar → UpdateMeResponse. */
/** GET /users/:id/avatar → imagen | 404 */

/** GET /users?q=nombre exacto → 0 o 1; excluye al usuario actual y a quien no quiere invitaciones */
export type UserSearchResponse = { users: UserPublic[] };

// ---- Avisos del admin (regla 30) ----

/**
 * POST /admin/messages → { sent } (nº de destinatarios). Aviso 'admin_message' (historial + push) con url
 * '/notificaciones', texto plano. 'all' = todos los usuarios activos salvo el admin que lo envía; una lista explícita
 * puede incluirlo a él. Los desactivados y los ids que no existen se omiten. Título 1–120 y texto 1–400 caracteres.
 */
export type AdminMessageRequest = { userIds: number[] | 'all'; title: string; body: string };
export type AdminMessageResponse = { sent: number };

// ---- Notificaciones ----

export type AppNotification = {
  id: number;
  /** Los de cada módulo, en su NotificationKind. */
  kind: string;
  title: string;
  body: string;
  /** Ruta de la web a abrir, p. ej. /product?id=3 */
  url: string;
  createdAt: string;
  read: boolean;
};

/** GET /notifications?before=<id> → 30 por página, de más reciente a más antigua. */
export type NotificationListResponse = { notifications: AppNotification[]; unread: number; hasMore: boolean };
/** POST /notifications/read → 204 (marca todas como leídas) */

/** Tipos de aviso que cada uno puede desactivar → sus `kind` (regla 42). Los de cada módulo, en su TOPICS. */
export type Topics = Record<string, readonly string[]>;
export const CORE_TOPICS = { invitations: ['invitation', 'invitation_accepted', 'invitation_rejected'] } as const satisfies Topics;

/** GET /me/notification-settings: por tipo, si está activado. PUT NotificationTopicRequest → 204. */
export type NotificationSettings = { topics: Record<string, boolean> };
export type NotificationTopicRequest = { topic: string; enabled: boolean };

/** Payload JSON que recibe el Service Worker en el evento push. */
export type PushPayload = { title: string; body: string; url: string; tag: string };

/** GET /push/public-key → clave VAPID pública (base64url, punto P-256 sin comprimir) */
export type PushPublicKeyResponse = { publicKey: string };
/** POST /push/subscriptions → 204. DELETE /push/subscriptions {endpoint} → 204 */
export type PushSubscriptionInput = { endpoint: string; keys: { p256dh: string; auth: string } };

// ---- Administración (todas bajo /admin, 403 not_admin si el usuario no es admin) ----
// Además, un admin pasa todas las comprobaciones de permisos de /products, /charges y /shares
// como si fuera el propietario.

/** Cada módulo puede añadir contadores suyos (p. ej. SubsAdminUser). */
export type AdminUser = UserPublic & {
  /** null: aún entra con su enlace. */
  email: string | null;
  isAdmin: boolean;
  disabled: boolean;
  /** No sale en las búsquedas ni se le puede invitar (regla 35). */
  hidden: boolean;
  createdAt: string;
  /** Última actividad de cualquiera de sus sesiones, o null. */
  lastSeenAt: string | null;
  /** Dispositivos con avisos push activados (suscripciones guardadas). */
  pushDevices: number;
};

/** GET /admin/users?q= → todos (incluidos desactivados), ordenados por username */
export type AdminUserListResponse = { users: AdminUser[] };

/** POST /admin/users → 201. `invited`: si salió el email de invitación. */
export type AdminCreateUserRequest = { username: string; email: string; isAdmin?: boolean };
export type AdminCreateUserResponse = { user: AdminUser; invited: boolean };

/**
 * PATCH /admin/users/:id → { user: AdminUser }. Desactivar cierra sus sesiones y lo saca del buscador.
 * 409 last_admin si dejaría el sistema sin admins activos; 409 self si un admin intenta desactivarse o quitarse el rol a sí mismo.
 * Cambiar el email de otra cuenta cierra sus sesiones y borra sus passkeys.
 */
export type AdminUpdateUserRequest = { username?: string; email?: string | null; isAdmin?: boolean; disabled?: boolean; hidden?: boolean };
/** POST /admin/users/:id/welcome → 204: (re)envía el email de bienvenida. 409 no_email o user_disabled. */
/** DELETE /admin/users/:id/avatar → { user: AdminUser } */

// Ficha de un usuario (regla 20). Productos, botes y calendarios se corrigen en sus propias rutas.

/** `current`: la sesión desde la que mira el admin. */
export type AdminSession = { id: number; createdAt: string; lastSeenAt: string; userAgent: string | null; current: boolean };
/** `service`: host del servicio push. */
export type AdminPushDevice = { id: number; service: string; createdAt: string };
export type AdminInvitation = Invitation & { to: UserPublic; createdAt: string };
/** GET /admin/users/:id. Cada módulo añade lo suyo (SubsAdminDetail, PotsAdminDetail, MeetupsAdminDetail). */
export type AdminUserDetail = {
  user: AdminUser;
  sessions: AdminSession[];
  passkeys: Passkey[];
  pushDevices: AdminPushDevice[];
  storage: StorageUsage;
  /** Recibidas y enviadas sin responder. */
  invitations: AdminInvitation[];
};
/** GET /admin/users/:id/notifications?before= → NotificationListResponse */
/** DELETE /admin/users/:id/sessions (todas menos la del propio admin) y /admin/users/:id/{sessions,passkeys,push,notifications}/:itemId → 204 */

/** Límites de la app (reglas 21, 39 y 43): enteros positivos, ajustables por el admin. Los de tickets leídos con IA al día admiten 0 (desactivado). */
export type AppLimits = { maxUsers: number; userStorageBytes: number; totalStorageBytes: number; ticketsPerUser: number; ticketsPerDay: number };
/** Rigen mientras el admin no los cambie. El total deja margen con los 10 GB gratis de R2. */
export const DEFAULT_LIMITS: AppLimits = { maxUsers: 64, userStorageBytes: 128 * 1024 ** 2, totalStorageBytes: 9 * 1024 ** 3, ticketsPerUser: 5, ticketsPerDay: 100 };
export const minLimit = (limit: keyof AppLimits): number => (limit === 'ticketsPerUser' || limit === 'ticketsPerDay' ? 0 : 1);
/** Lecturas con IA que le quedan hoy a quien pregunta. `off`: límite de la app, cuota de Cloudflare o desactivado. */
export type AiQuota = { state: 'ok' | 'user_limit' | 'off'; left: number; perUser: number };

/** Con el registro cerrado o al llegar a `maxUsers`, solo el admin crea cuentas. */
export type AdminSettings = { openRegistration: boolean } & AppLimits;
/** GET/PATCH /admin/settings (AdminSettingsUpdate; 400 invalid_limit). `usage`: cuentas no eliminadas, bytes de todos y tickets leídos hoy. */
export type AdminSettingsResponse = AdminSettings & { usage: { users: number; storageBytes: number; ticketsToday: number } };
export type AdminSettingsUpdate = Partial<AdminSettings>;
/**
 * GET /settings/public (sin sesión). `openRegistration`: si ahora se puede crear cuenta; `usersFull`: no, por el máximo de usuarios.
 * Con la BD vacía siempre está abierto: el primero que se registra es el admin.
 */
export type PublicSettings = { openRegistration: boolean; usersFull: boolean };

// ---- Copias de seguridad (admin) ----
// Formato: JSON gzip { format: 'colegas-backup', version: 1, migration: '000N', createdAt, tables: { <tabla>: filas[] } },
// BLOB en base64. No incluye `sessions`: tras restaurar, todos (también el admin) vuelven a entrar.

export type BackupKind = 'auto' | 'manual' | 'pre-restore';
export type BackupInfo = { id: string; createdAt: string; kind: BackupKind; sizeBytes: number; rows: number };

/** GET /admin/backups → de más reciente a más antigua */
export type AdminBackupListResponse = { backups: BackupInfo[] };
/** POST /admin/backups → 201 BackupInfo (kind manual) */
/** GET /admin/backups/:id/download → application/gzip, Content-Disposition attachment colegas-<fecha>.json.gz */
/** DELETE /admin/backups/:id → 204 */
/** POST /admin/backups/:id/restore → 204. Antes crea una copia 'pre-restore'. Cierra todas las sesiones. */
/** POST /admin/backups/restore-upload (cuerpo application/gzip con un .json.gz descargado) → 204. Igual que restore. */
