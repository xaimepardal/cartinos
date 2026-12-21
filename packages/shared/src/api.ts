/**
 * Contrato HTTP entre apps/api y apps/web. Todas las rutas cuelgan de /api.
 * Importes en céntimos; porcentajes en puntos básicos (10000 = 100 %); periodos 'YYYY-MM'.
 */
import type { Invitation, PendingShare } from './invitations.ts';
import type { CalendarSummary } from './meetups.ts';
import type { ShareKind } from './money.ts';
import type { Period } from './period.ts';
import type { PotSummary } from './pots.ts';

export type ApiError = { error: { code: string; message: string; field?: string } };

export type UserPublic = {
  id: number;
  username: string;
  /** null si no tiene foto. Cambia al actualizarla: usar como ?v= en /api/users/:id/avatar. */
  avatarVersion: string | null;
};

export type Totals = { owesCents: number; owedCents: number };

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
 * 401 invalid_code | code_expired (también tras 5 fallos) | link_expired; 403 registration_closed | account_disabled.
 */
export type EmailVerifyRequest = { challenge: string; code: string } | { token: string };
export type EmailVerifyResponse = { user: UserPublic } | { ticket: string; email: string };

/** POST /auth/register → 201 + cookie de sesión. `terms`: TERMS_VERSION aceptada (400 terms_required). 409 username_taken | email_taken; 401 ticket_expired; 403 registration_closed. */
export type RegisterRequest = { username: string; ticket: string; terms: string };
export type RegisterResponse = { user: UserPublic };

/** GET /me/account; POST /me/email/verify {challenge, code} (409 email_taken). */
export type MyAccountResponse = { email: string | null };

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

/** GET /me → 200 | 401 */
export type MeResponse = { user: UserPublic; totals: Totals; unreadNotifications: number; isAdmin: boolean; hasEmail: boolean; termsAccepted: boolean; hidden: boolean };

/** PATCH /me → 200 | 409 username_taken. `hidden`: no sale en las búsquedas ni se le puede invitar (regla 35). */
export type UpdateMeRequest = { username?: string; hidden?: boolean };
export type UpdateMeResponse = { user: UserPublic };

/** PUT /me/avatar (body binario image/webp, máx. 100 KB) → UpdateMeResponse. DELETE /me/avatar → UpdateMeResponse. */
/** GET /users/:id/avatar → imagen | 404 */

/** GET /users?q=nombre exacto → 0 o 1; excluye al usuario actual y a quien no quiere invitaciones */
export type UserSearchResponse = { users: UserPublic[] };

// ---- Productos ----

/** `username`: obligatorio para invitar a alguien nuevo (regla 35: sin su nombre exacto, 400 unknown_user). */
export type ShareInput = { userId: number; username?: string; kind: ShareKind; value: number };

/** POST /products, PATCH /products/:id (solo propietario) */
export type ProductInput = {
  name: string;
  /** Precio que entra en vigor en `priceFrom` (regla 25). */
  monthlyCostCents: number;
  /**
   * Mes M desde el que rige `monthlyCostCents` (solo PATCH; en POST se ignora): el mes en curso (el del último día de
   * pago ya llegado) o uno futuro; uno anterior → 400 invalid_period (field priceFrom).
   * El nuevo precio rige desde M en adelante y SUSTITUYE cualquier tramo programado posterior a M (se borran); los
   * tramos iguales consecutivos se fusionan, así que guardar el precio anterior desde M cancela un cambio programado en M.
   * "No cambia" (no-op sin aviso) = el historial resultante es el mismo: el precio vigente en M es igual y no hay tramos
   * posteriores distintos.
   * Sin `priceFrom`: si `monthlyCostCents` es el precio vigente hoy no se toca el historial (ni un cambio programado);
   * si es otro, rige desde el próximo mes con día de pago pendiente (el siguiente al último día de pago ya llegado).
   * Σ partes ≤ precio en el tramo vigente y en todos los posteriores (400 over_assigned).
   */
  priceFrom?: Period;
  /** 1–31; en meses más cortos se usa el último día. */
  billingDay: number;
  shares: ShareInput[];
};

export type Charge = {
  id: number;
  period: Period;
  /** Importe debido (con el precio vigente en su mes). */
  amountCents: number;
  /**
   * Lo pagado (regla 31): igual a amountCents si está liquidado. Menor en un mes pagado por adelantado cuyo precio subió
   * (diferencia "pendente de axuste" mientras es futuro; al llegar su día de pago pasa a deuda: paidAt null) o en uno
   * cubierto en parte con saldo a favor. Deuda de un cargo = amountCents − paidCents.
   */
  paidCents: number;
  /** Parte de paidCents que salió del saldo a favor. */
  fromCreditCents: number;
  paidAt: string | null;
  /** Quién lo marcó como pagado (null si no está pagado). */
  paidBy: UserPublic | null;
  /** ¿Puedo desmarcarlo? (propietario/admin, o el deudor si lo marcó él; nunca uno pagado solo con saldo a favor). */
  canUnpay: boolean;
};

export type ProductSummary = {
  id: number;
  name: string;
  monthlyCostCents: number;
  billingDay: number;
  imageVersion: string | null;
  owner: UserPublic;
  isOwner: boolean;
  /** Regla 36: administro esta suscripción (soy el propietario o me nombraron). */
  isAdmin: boolean;
  archived: boolean;
  /** Solo si isOwner: coste − Σ partes. Informativo, no es deuda. */
  ownerPartCents: number | null;
  /** Solo si participo: lo que debo en este producto. */
  myDebtCents: number | null;
  /** Solo si participo y debo: mes del cargo pendiente más antiguo y nº de meses pendientes. */
  myDebtSince: Period | null;
  myDebtMonths: number;
  /** Solo si participo (regla 31): saldo a favor; `myCreditToRefund` si es "a devolver" (archivado o ya no participo). */
  myCreditCents: number;
  myCreditToRefund: boolean;
  /** Solo si participo: último mes pagado por adelantado (null si no hay) y nº de meses futuros pagados. */
  myAheadUntil: Period | null;
  myAheadMonths: number;
  /**
   * Solo si isOwner: lo que me debe cada participante (incluye los que deben 0 y los que ya no participan pero deben algo
   * o tienen saldo), con su saldo a favor y lo pagado por adelantado (regla 31).
   */
  owedBy: {
    user: UserPublic; cents: number; since: Period | null; months: number;
    creditCents: number; creditToRefund: boolean; aheadUntil: Period | null; aheadMonths: number;
  }[];
};

/** GET /products → productos propios y en los que participo. Los archivados solo si tienen deuda pendiente. */
export type ProductListResponse = { products: ProductSummary[]; totals: Totals };

export type ShareDetail = {
  id: number;
  user: UserPublic;
  kind: ShareKind;
  value: number;
  /** false si ya no participa (se le muestra al propietario mientras deba algo o tenga saldo). */
  active: boolean;
  /** Administrador nombrado (regla 36). */
  isAdmin: boolean;
  monthlyCents: number;
  /** Deuda: Σ (importe − pagado) de los cargos pendientes. */
  unpaidCents: number;
  /** Cargos pendientes (importe > pagado), del más antiguo al más reciente (los condonados no son deuda). */
  unpaid: Charge[];
  /** Regla 31: saldo a favor; `creditToRefund` si es "a devolver" (archivado o ya no participa). */
  creditCents: number;
  creditToRefund: boolean;
  /** Meses futuros pagados por adelantado, del más antiguo al más reciente. */
  ahead: Charge[];
  /** Σ pagado en `ahead` y Σ diferencias por subida de precio aún no vencidas (no son deuda). */
  aheadCents: number;
  adjustCents: number;
  /** Mes del cargo pendiente más antiguo ("no paga desde"), o null si está al día. */
  unpaidSince: Period | null;
  /**
   * Últimos 12 cargos liquidados, del más reciente al más antiguo por periodo: los pagados y los condonados
   * (amountCents 0, paidAt null, paidBy null, canUnpay false; siguen sin pagar y se pueden revertir con PATCH /charges/:id).
   */
  paid: Charge[];
};

/** GET /products/:id → 404 si no soy propietario ni participante. El participante solo ve su share. */
/** Un tramo del historial de precios: rige desde `from` hasta el siguiente tramo. */
export type PricePoint = { from: Period; monthlyCostCents: number };

/**
 * `monthlyCostCents` es el precio vigente hoy. `prices`: historial completo, del más antiguo al más reciente
 * (puede incluir un tramo futuro ya programado). `ownerPartCents` se calcula con el precio vigente.
 */
export type ProductDetail = Omit<ProductSummary, 'owedBy'> & {
  shares: ShareDetail[];
  /** Invitaciones sin responder (solo propietario y admin). Aún no pagan: su parte sigue contando como del propietario. */
  invited: PendingShare[];
  prices: PricePoint[];
};

/** POST /products → 201 ProductDetail; PATCH /products/:id → ProductDetail; DELETE /products/:id → 204 (archiva) */
/** PATCH /products/:id/members/:userId {isAdmin} (administradores) → ProductDetail. 409 owner, 404 si no participa. */
/** PUT /products/:id/image (image/webp, máx. 100 KB) → ProductDetail; DELETE → ProductDetail; GET → imagen | 404 */

/**
 * Archivados (regla 24, propietario o admin):
 * POST /products/:id/unarchive → ProductDetail (409 not_archived). Vuelve a cobrar desde firstPeriod(hoy); los meses
 *   archivados no se cobran (ni cuentan como coste del propietario en /me/summary).
 * POST /products/:id/purge {name} → 204. Borrado definitivo con shares, cargos, precios y avisos del producto:
 *   409 not_archived, 409 has_debt (cargos con importe > pagado), 409 has_refund (saldo a favor por devolver, regla 31),
 *   400 name_mismatch (nombre exacto).
 * En un archivado no se añaden meses ni se corrigen importes (409 archived); pagar y desmarcar sí.
 */
export type PurgeProductRequest = { name: string };

// ---- Cargos ----

/** POST /charges/:id/pay (deudor o propietario), POST /charges/:id/unpay (propietario, admin o el deudor si lo marcó él) */
export type ChargeResponse = {
  charge: Charge;
  /** Regla 31: desmarcar un mes futuro (pagado por adelantado) lo borra: no hay cargos futuros sin pagar. */
  removed?: boolean;
};

/**
 * POST /shares/:id/charges (propietario o admin): da de alta meses anteriores sin pagar, de `from` a `to` ambos incluidos.
 * `to` ≤ mes en curso (calendario de Madrid); como mucho 36 meses por petición y `from` como mucho 10 años atrás.
 * `amountCents` > 0 (400 invalid_amount). Los meses que ya tienen cargo se omiten (no se sobrescriben).
 * → 201 si crea alguno, 200 con created [] si todos existían. Un único aviso al deudor ('charges_added').
 * 400 invalid_period, 409 archived (producto archivado), 409 conflict (carrera: reintentar), 404/403 como el resto.
 * La sincronización perezosa nunca rellena hacia atrás ni pisa estos cargos.
 */
export type AddChargesRequest = { from: Period; to: Period; amountCents: number };
export type AddChargesResponse = { created: Charge[]; skipped: Period[] };

/**
 * PATCH /charges/:id (propietario o admin) → ChargeResponse: corrige el importe de un cargo NO pagado
 * (409 already_paid si está pagado, 409 archived si el producto está archivado). 0 = condonado: deja de contar como
 * deuda y de salir en `unpaid`/since/months; un importe > 0 lo revierte. Aviso al deudor ('charge_changed'), salvo si
 * el importe no cambia. Editar el producto o su precio ya no recalcula un cargo corregido.
 */
export type UpdateChargeRequest = { amountCents: number };

/** POST /shares/:id/pay-all (deudor o propietario) */
export type PayAllResponse = { paid: number };

/**
 * POST /shares/:id/advance (regla 31; deudor, propietario o admin; 404 a cualquier otro). Exactamente uno de:
 * - `months` (1–24): los N primeros meses futuros sin pagar, consecutivos;
 * - `to`: todos los meses futuros sin pagar hasta ese mes (como mucho 24 después del mes en curso);
 * - `amountCents`: cubre la deuda más antigua (cargos completos, en orden), después meses futuros completos, y el resto
 *   queda como saldo a favor.
 * 400 invalid_advance / invalid_period / invalid_amount, 409 archived, 409 share_ended, 409 nothing_to_pay (no queda mes
 * libre), 409 conflict (carrera: reintentar). Un único batch; los avisos van en la agrupación de pagos (regla 16).
 */
export type AdvanceRequest = { months: number } | { to: Period } | { amountCents: number };
export type AdvanceResponse = { debtPeriods: Period[]; debtCents: number; months: Period[]; monthsCents: number; creditCents: number };

/** POST /shares/:id/refund (propietario o admin): marca como devuelto el saldo a favor de la share → { refundedCents }. */
export type RefundResponse = { refundedCents: number };

// ---- Resumen personal (regla 26) ----

export type SummaryItem = {
  product: { id: number; name: string; imageVersion: string | null; archived: boolean };
  role: 'participant' | 'owner';
  /**
   * Participante: lo que ha pagado (Σ pagado de sus cargos sin la parte de saldo a favor + saldo abonado, menos lo
   * devuelto; incluye lo pagado por adelantado). Propietario: lo que le ha costado a él (Σ por mes de precio − partes de
   * los demás, hasta el último día de pago).
   */
  paidCents: number;
  /** Participante: Σ (importe − pagado) de sus cargos pendientes. Propietario: 0. */
  owedCents: number;
  /** Solo propietario: lo que le deben en este producto. */
  receivableCents: number;
  /** Parte actual del precio vigente, en puntos básicos (10000 = 100 %). Propietario: su parte (coste − Σ partes). */
  shareBasisPoints: number;
  /** Peso de este servicio en el total pagado por el usuario, en puntos básicos. */
  spendBasisPoints: number;
  /** Meses facturados contados y desde cuándo. */
  months: number;
  since: Period | null;
  /** Regla 31. Participante: su saldo a favor. Propietario: Σ saldos a favor de sus participantes (lo que les debe). */
  creditCents: number;
};

/**
 * GET /me/summary → servicios propios y en los que participo (también archivados y pasados), ordenados por paidCents desc.
 * Solo datos del propio usuario (regla 9). Participante: `months`/`since` = sus cargos con importe > 0;
 * `shareBasisPoints` 0 si ya no participa o está archivado. Propietario: meses desde el inicio hasta el último día de pago
 * (sin los meses archivados de un desarchivado) más los meses con cargos; coste = Σ precio del mes − Σ cargos de los
 * demás. `spendBasisPoints` = paidCents / Σ paidCents (0 si el total es 0).
 */
export type SummaryResponse = {
  items: SummaryItem[];
  /** `creditCents`: solo el saldo a favor propio como participante. */
  totals: { paidCents: number; owedCents: number; receivableCents: number; creditCents: number };
};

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

// ---- Avisos del admin (regla 30) ----

/**
 * POST /admin/messages → { sent } (nº de destinatarios). Aviso 'admin_message' (historial + push) con url
 * '/notificaciones', texto plano. 'all' = todos los usuarios activos salvo el admin que lo envía; una lista explícita
 * puede incluirlo a él. Los desactivados y los ids que no existen se omiten. Título 1–120 y texto 1–400 caracteres.
 */
export type AdminMessageRequest = { userIds: number[] | 'all'; title: string; body: string };
export type AdminMessageResponse = { sent: number };

// ---- Notificaciones ----

export type NotificationKind =
  | 'billing_due'
  | 'payment_marked'
  | 'payment_confirmed'
  | 'payment_unmarked'
  | 'share_added'
  | 'share_changed'
  | 'share_removed'
  | 'product_archived'
  | 'charges_added'
  | 'charge_changed'
  | 'product_unarchived'
  | 'price_changed'
  | 'vpn_updated'
  | 'vpn_removed'
  | 'admin_message'
  | 'credit_refunded'
  | 'meetup_proposed'
  | 'pot_expense'
  | 'pot_settled'
  | 'pot_unsettled'
  | 'pot_visibility'
  | 'invitation'
  | 'invitation_accepted'
  | 'invitation_rejected'
  | 'report_received'
  | 'report_resolved'
  | 'content_removed';

export type AppNotification = {
  id: number;
  kind: NotificationKind;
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

/** Payload JSON que recibe el Service Worker en el evento push. */
export type PushPayload = { title: string; body: string; url: string; tag: string };

/** GET /push/public-key → clave VAPID pública (base64url, punto P-256 sin comprimir) */
export type PushPublicKeyResponse = { publicKey: string };
/** POST /push/subscriptions → 204. DELETE /push/subscriptions {endpoint} → 204 */
export type PushSubscriptionInput = { endpoint: string; keys: { p256dh: string; auth: string } };

// ---- Administración (todas bajo /admin, 403 not_admin si el usuario no es admin) ----
// Además, un admin pasa todas las comprobaciones de permisos de /products, /charges y /shares
// como si fuera el propietario.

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
  ownedProducts: number;
  /** Dispositivos con avisos push activados (suscripciones guardadas). */
  pushDevices: number;
  participations: number;
  totals: Totals;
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
/** DELETE /admin/users/:id/avatar → { user: AdminUser } */

// Ficha de un usuario (regla 20). Productos, botes y calendarios se corrigen en sus propias rutas.

/** `current`: la sesión desde la que mira el admin. */
export type AdminSession = { id: number; createdAt: string; lastSeenAt: string; userAgent: string | null; current: boolean };
/** `service`: host del servicio push. */
export type AdminPushDevice = { id: number; service: string; createdAt: string };
export type AdminInvitation = Invitation & { to: UserPublic; createdAt: string };
/** GET /admin/users/:id. `pots` y `calendars`: `isAdmin` y saldo son los de ese usuario. */
export type AdminUserDetail = {
  user: AdminUser;
  sessions: AdminSession[];
  passkeys: Passkey[];
  pushDevices: AdminPushDevice[];
  summary: SummaryResponse;
  pots: PotSummary[];
  calendars: CalendarSummary[];
  /** Recibidas y enviadas sin responder. */
  invitations: AdminInvitation[];
};
export type AdminCharge = Charge & { product: { id: number; name: string; imageVersion: string | null; archived: boolean }; owner: UserPublic };
/** GET /admin/users/:id/charges?pending=1&offset=N → 50 por página: primero los pendientes y luego del más reciente al más antiguo. */
export type AdminChargeListResponse = { charges: AdminCharge[]; hasMore: boolean };
/** GET /admin/users/:id/notifications?before= → NotificationListResponse */
/** DELETE /admin/users/:id/sessions (todas menos la del propio admin) y /admin/users/:id/{sessions,passkeys,push,notifications}/:itemId → 204 */

/** GET/PATCH /admin/settings. Con el registro cerrado, solo el admin crea cuentas. */
export type AdminSettings = { openRegistration: boolean };
export type AdminSettingsUpdate = Partial<AdminSettings>;
/** GET /settings/public (sin sesión). Con la BD vacía siempre está abierto: el primero que se registra es el admin. */
export type PublicSettings = { openRegistration: boolean };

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
