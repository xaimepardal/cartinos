// Historia del esquema: qué copias antiguas se pueden restaurar y cómo se convierten.
import { newHandle } from './core/crypto.ts';

/** Última migración: una copia solo se restaura sobre el mismo esquema (backup.test.ts comprueba que coincide). */
export const SCHEMA_MIGRATION = '0023';
const OLDEST = '0003';

export const isCompatible = (migration: unknown): migration is string =>
  typeof migration === 'string' && /^\d{4}$/.test(migration) && migration >= OLDEST && migration <= SCHEMA_MIGRATION;

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

/** Tablas retiradas y la migración que las borró. */
const DROPPED: Record<string, string> = { groups: '0009', group_members: '0009', vpn_configs: '0015' };
const OLD_REGISTRATION_SETTINGS = ['open_registration', 'registration_pin', 'pin_failures', 'registration_locked_until'];
const isGroupNotice = (n: Row) =>
  n.kind === 'group_added' || n.kind === 'group_removed' || (typeof n.url === 'string' && /^\/groups?(?:[/?#]|$)/.test(n.url));

export function dropOldTables(migration: string, tables: Record<string, unknown>): void {
  for (const [name, dropped] of Object.entries(DROPPED)) if (migration < dropped) delete tables[name];
}

/**
 * Convierte en el mismo sitio una copia de `migration` a este esquema, igual que lo hicieron las migraciones con los datos. Las tablas
 * posteriores a la copia (TableSpec.since) ya llegan vacías. Las columnas que ya no existen no se leen al restaurar.
 */
export function upgradeBackup(migration: string, t: Tables): void {
  const before = (m: string) => migration < m;
  if (before('0006')) {
    t.product_prices = t.products!.map((p) => ({ product_id: p.id, from_period: p.start_period, monthly_cost_cents: p.monthly_cost_cents }));
  }
  if (before('0009')) t.notifications = t.notifications!.filter((n) => !isGroupNotice(n));
  if (before('0010')) {
    for (const s of t.shares!) s.credit_cents = 0;
    for (const c of t.charges!) {
      c.paid_cents = c.paid_at === null || c.paid_at === undefined ? 0 : c.amount_cents;
      c.from_credit_cents = 0;
    }
  }
  if (before('0013')) {
    for (const u of t.users!) u.handle = newHandle();
    t.settings = t.settings!.filter((r) => !OLD_REGISTRATION_SETTINGS.includes(r.key as string));
    t.notifications = t.notifications!.filter((n) => n.kind !== 'registration_locked');
  }
  if (before('0014')) for (const u of t.users!) u.hidden = 0;
  if (before('0017')) {
    const held = new Set(t.pot_expenses!.map((e) => e.charge_id));
    for (const c of t.charges!) c.held_by = held.has(c.id) && c.paid_at ? 'pots' : null;
    t.invitations = t.invitations!.map(({ product_id, calendar_id, pot_id, share_kind, share_value, ...i }) => ({
      ...i,
      ...(product_id ? { kind: 'product', target_id: product_id, data: JSON.stringify({ kind: share_kind, value: share_value }) }
        : calendar_id ? { kind: 'calendar', target_id: calendar_id, data: '{}' } : { kind: 'pot', target_id: pot_id, data: '{}' }),
    }));
  }
  if (before('0019')) {
    for (const e of t.pot_expenses!) {
      e.ticket_bytes = 0;
      e.ticket_by = e.ticket_type ? e.created_by : null;
    }
  }
  if (before('0020')) for (const u of t.users!) u.usage_off = 0;
  if (before('0023')) for (const u of t.users!) u.release_seen = null;
}
