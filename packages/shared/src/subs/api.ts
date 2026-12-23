// Contrato HTTP de subscripciones (productos, cargos, resumen).
import type { UserPublic } from '../core/api.ts';
import type { Invitation, PendingInvite } from '../core/invitations.ts';
import type { Period } from '../core/period.ts';
import type { ShareKind } from './shares.ts';

export type Totals = { owesCents: number; owedCents: number };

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

// ---- Lo que añade a las respuestas del núcleo ----

export type NotificationKind =
  | 'billing_due' | 'payment_marked' | 'payment_confirmed' | 'payment_unmarked' | 'share_added' | 'share_changed' | 'share_removed'
  | 'product_archived' | 'charges_added' | 'charge_changed' | 'product_unarchived' | 'price_changed' | 'vpn_updated' | 'vpn_removed'
  | 'credit_refunded' | 'product_changed' | 'product_deleted' | 'product_admin';
export const TOPICS = {
  billing: ['billing_due'],
  payments: ['payment_marked', 'payment_confirmed', 'payment_unmarked', 'credit_refunded'],
  products: ['share_added', 'share_changed', 'share_removed', 'price_changed', 'charges_added', 'charge_changed', 'product_archived', 'product_unarchived',
    'product_changed', 'product_deleted', 'product_admin'],
  vpn: ['vpn_updated', 'vpn_removed'],
} as const satisfies Record<string, readonly NotificationKind[]>;
/** GET /me */
export type SubsMe = { totals: Totals };
/** GET /admin/users */
export type SubsAdminUser = { ownedProducts: number; participations: number; totals: Totals };
/** GET /admin/users/:id */
export type SubsAdminDetail = { summary: SummaryResponse };
/** Invitación a un producto: la parte que se acepta. */
export type ProductInvitation = Invitation & { share: { monthlyCents: number; billingDay: number } };
export type PendingShare = PendingInvite & { kind: ShareKind; value: number; monthlyCents: number };
export type AdminCharge = Charge & { product: { id: number; name: string; imageVersion: string | null; archived: boolean }; owner: UserPublic };
/** GET /admin/users/:id/charges?pending=1&offset=N → 50 por página: primero los pendientes y luego del más reciente al más antiguo. */
export type AdminChargeListResponse = { charges: AdminCharge[]; hasMore: boolean };
