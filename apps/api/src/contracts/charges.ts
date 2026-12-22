import type { Period } from '@colegas/shared';
import type { ModuleEnv } from '../core/module.ts';
import type { Stmt } from '../core/d1.ts';

/** `product`: nombre del producto, para mostrarlo. */
export type PendingCharge = { id: number; product: string; period: Period; debtorId: number; amountCents: number };

/** SELECT de una columna con ids de cargos y sus parámetros. */
export type ChargeSelection = { sql: string; params?: unknown[] };

/**
 * Cargos que otro módulo puede asumir. Las escrituras son sentencias para el batch de quien llama: o se aplica todo o nada.
 * `holder` es el id del módulo que asume el cargo; mientras lo tenga, solo él puede devolverlo a pendiente.
 */
export interface ChargesPort {
  /** Vencidos y sin pagar de los productos de `ownerId` que deben `debtorIds`. */
  pending(env: ModuleEnv, ownerId: number, debtorIds: number[]): Promise<PendingCharge[]>;
  /** Los da por pagados. Si alguno ya no debe exactamente `amountCents`, el batch entero falla (isConstraintViolation). */
  settle(env: ModuleEnv, holder: string, userId: number, charges: { id: number; amountCents: number }[]): Stmt[];
  /** Vuelven a pendiente. */
  release(env: ModuleEnv, holder: string, charges: ChargeSelection): Stmt[];
}
