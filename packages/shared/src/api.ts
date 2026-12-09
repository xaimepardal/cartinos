/**
 * Contrato HTTP entre apps/api y apps/web. Todas las rutas cuelgan de /api.
 * Importes en céntimos; porcentajes en puntos básicos (10000 = 100 %); periodos 'YYYY-MM'.
 */
import type { ShareKind } from './money.ts';
import type { Period } from './period.ts';

export type ApiError = { error: { code: string; message: string; field?: string } };

export type UserPublic = {
  id: number;
  username: string;
  /** null si no tiene foto. Cambia al actualizarla: usar como ?v= en /api/users/:id/avatar. */
  avatarVersion: string | null;
};

export type Totals = { owesCents: number; owedCents: number };

// ---- Auth y perfil ----

/** POST /auth/register */
export type RegisterRequest = { username: string };
/** POST /auth/register → 201. También fija la cookie de sesión. */
export type RegisterResponse = { user: UserPublic; accessLink: string };

/** POST /auth/key → 200 + cookie de sesión. 401 si la clave no es válida. */
export type KeyLoginRequest = { key: string };
export type KeyLoginResponse = { user: UserPublic };

/** POST /auth/key/rotate → nueva clave; cierra el resto de sesiones del usuario. */
export type RotateKeyResponse = { accessLink: string };

/** POST /auth/logout → 204 */

/** GET /me → 200 | 401 */
export type MeResponse = { user: UserPublic; totals: Totals };

/** PATCH /me → 200 | 409 username_taken */
export type UpdateMeRequest = { username: string };
export type UpdateMeResponse = { user: UserPublic };

/** GET /me/access-link */
export type AccessLinkResponse = { accessLink: string };

/** PUT /me/avatar (body binario image/webp, máx. 100 KB) → UpdateMeResponse. DELETE /me/avatar → UpdateMeResponse. */
/** GET /users/:id/avatar → imagen | 404 */

/** GET /users?q=prefijo → como mucho 10, excluye al usuario actual */
export type UserSearchResponse = { users: UserPublic[] };

// ---- Productos ----

export type ShareInput = { userId: number; kind: ShareKind; value: number };

/** POST /products, PATCH /products/:id (solo propietario) */
export type ProductInput = { name: string; monthlyCostCents: number; shares: ShareInput[] };

export type Charge = { id: number; period: Period; amountCents: number; paidAt: string | null };

export type ProductSummary = {
  id: number;
  name: string;
  monthlyCostCents: number;
  imageVersion: string | null;
  owner: UserPublic;
  isOwner: boolean;
  archived: boolean;
  /** Solo si isOwner: coste − Σ partes. Informativo, no es deuda. */
  ownerPartCents: number | null;
  /** Solo si participo: lo que debo en este producto. */
  myDebtCents: number | null;
  /** Solo si isOwner: lo que me debe cada participante (incluye los que deben 0). */
  owedBy: { user: UserPublic; cents: number }[];
};

/** GET /products → productos propios y en los que participo. Los archivados solo si tienen deuda pendiente. */
export type ProductListResponse = { products: ProductSummary[]; totals: Totals };

export type ShareDetail = {
  id: number;
  user: UserPublic;
  kind: ShareKind;
  value: number;
  monthlyCents: number;
  unpaidCents: number;
  /** Cargos no pagados, del más antiguo al más reciente. */
  unpaid: Charge[];
};

/** GET /products/:id → 404 si no soy propietario ni participante. El participante solo ve su share. */
export type ProductDetail = Omit<ProductSummary, 'owedBy'> & { shares: ShareDetail[] };

/** POST /products → 201 ProductDetail; PATCH /products/:id → ProductDetail; DELETE /products/:id → 204 (archiva) */
/** PUT /products/:id/image (image/webp, máx. 100 KB) → ProductDetail; DELETE → ProductDetail; GET → imagen | 404 */

// ---- Cargos ----

/** POST /charges/:id/pay (deudor o propietario), POST /charges/:id/unpay (solo propietario) */
export type ChargeResponse = { charge: Charge };

/** POST /shares/:id/pay-all (deudor o propietario) */
export type PayAllResponse = { paid: number };
