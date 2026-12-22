// Migraciones con datos: lo que cambia el esquema de tablas con hijas no debe perder filas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DIR = join(import.meta.dirname, '..', 'migrations');
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const sql = (f: string) => readFileSync(join(DIR, f), 'utf8');

const SEED = `
INSERT INTO users (id, username, access_key_lookup, access_key_enc, avatar, avatar_mime, avatar_updated_at, created_at, is_admin) VALUES
  (1, 'xaime', 'l1', x'0102', x'52494646', 'image/webp', 'v1', '2026-01-01', 1),
  (2, 'andrea', 'l2', x'0304', NULL, NULL, NULL, '2026-01-02', 0),
  (3, 'juan', 'l3', x'0506', NULL, NULL, NULL, '2026-01-03', 0);
INSERT INTO groups VALUES (1, 1, 'Piso', 'x'), (2, 2, 'Familia', 'x');
INSERT INTO group_members VALUES (1, 1, 'x'), (1, 2, 'x'), (2, 2, 'x'), (2, 3, 'x');
INSERT INTO products (id, owner_id, name, monthly_cost_cents, image, image_mime, image_updated_at, start_period, archived_at, created_at, billing_day, group_id) VALUES
  (1, 1, 'Netflix', 1200, x'52494646AABB', 'image/webp', 'v2', '2026-03', NULL, '2026-03-01', 15, 1),
  (2, 1, 'Spotify', 1000, NULL, NULL, NULL, '2026-03', NULL, '2026-03-01', 1, NULL),
  (5, 2, 'Disney', 900, NULL, NULL, NULL, '2026-04', '2026-09-01T00:00:00Z', '2026-04-01', 31, 2);
INSERT INTO product_prices VALUES (1, '2026-03', 1200), (2, '2026-03', 1000), (2, '2026-10', 1100), (5, '2026-04', 900);
INSERT INTO product_pauses VALUES (5, '2026-06', '2026-07');
INSERT INTO shares VALUES (1, 1, 2, 'fixed', 400, '2026-03', NULL), (2, 1, 3, 'percent', 2500, '2026-03', NULL),
  (3, 2, 2, 'fixed', 500, '2026-03', '2026-08'), (4, 5, 1, 'fixed', 300, '2026-04', NULL);
INSERT INTO charges (id, share_id, period, amount_cents, paid_at, paid_marked_by, notified_at, adjusted_at) VALUES
  (1, 1, '2026-03', 400, '2026-03-20', 2, 'n', NULL), (2, 1, '2026-04', 400, NULL, NULL, 'n', NULL),
  (3, 2, '2026-03', 300, NULL, NULL, NULL, 'a'), (4, 3, '2026-03', 500, '2026-03-02', 1, NULL, NULL), (5, 4, '2026-04', 0, NULL, NULL, NULL, 'a');
INSERT INTO payment_events VALUES (1, 1, 2, 1, 1, 'pay', 400, '2026-03', 'x');
INSERT INTO push_subscriptions VALUES (1, 2, 'https://fcm.googleapis.com/x', 'p', 'a', 'x');
INSERT INTO notifications (id, user_id, kind, title, body, url, created_at) VALUES
  (1, 2, 'group_added', 't', 'b', '/group?id=1', 'c'), (2, 3, 'group_removed', 't', 'b', '/groups', 'c'),
  (3, 2, 'share_added', 't', 'b', '/product?id=1', 'c'), (4, 1, 'admin_message', 't', 'b', '/notificaciones', 'c');
INSERT INTO backups VALUES ('1700000000000', 'manual', 'x', 10, 3);
INSERT INTO vpn_configs (user_id, file_name, config_enc, size_bytes, config_updated_at, extras_enc, updated_at, updated_by)
  VALUES (2, 'a.conf', x'AA', 10, 'd', NULL, 'd', 1);
`;

const TABLES = ['users', 'settings', 'products', 'product_prices', 'product_pauses', 'shares', 'charges', 'payment_events',
  'push_subscriptions', 'notifications', 'backups', 'vpn_configs'];

function snapshot(db: DatabaseSync): Record<string, unknown[]> {
  return Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all().map((r) => ({ ...r }))]));
}

test('0009 quita los grupos sin perder productos, cargos, precios, pausas, eventos ni VPN', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of FILES.filter((f) => f < '0009')) db.exec(sql(f));
  db.exec(SEED);
  const before = snapshot(db);
  // Como D1: toda la migración en una transacción.
  db.exec('BEGIN');
  db.exec(sql('0009_drop_groups.sql'));
  db.exec('COMMIT');
  const after = snapshot(db);

  const expected = {
    ...before,
    products: before.products!.map((r) => { const { group_id: _, ...rest } = r as Record<string, unknown>; return rest; }),
    notifications: before.notifications!.filter((n) => ![1, 2].includes((n as { id: number }).id)),
  };
  assert.deepEqual(after, expected);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  const schema = db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all() as { type: string; name: string; sql: string | null }[];
  assert.deepEqual(schema.filter((s) => /\bgroups?\b|group_id|group_members|m0009_/.test(`${s.name} ${s.sql}`)).map((s) => s.name), [],
    'sin tablas, columnas ni índices de grupos ni auxiliares');
  assert.ok(schema.some((s) => s.name === 'products_owner'));

  // Restricciones y FK de la tabla nueva: CHECK, DEFAULT, owner_id → users y cascada hacia las hijas.
  assert.throws(() => db.exec("INSERT INTO products (owner_id, name, monthly_cost_cents, start_period, created_at) VALUES (1, 'x', 0, '2026-01', 'c')"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO products (owner_id, name, monthly_cost_cents, start_period, created_at, billing_day) VALUES (1, 'x', 1, '2026-01', 'c', 32)"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO products (owner_id, name, monthly_cost_cents, start_period, created_at) VALUES (99, 'x', 1, '2026-01', 'c')"), /FOREIGN KEY/);
  assert.throws(() => db.exec("INSERT INTO shares VALUES (9, 77, 2, 'fixed', 1, '2026-01', NULL)"), /FOREIGN KEY/);
  db.exec("INSERT INTO products (id, owner_id, name, monthly_cost_cents, start_period, created_at) VALUES (8, 1, 'def', 1, '2026-01', 'c')");
  assert.equal((db.prepare('SELECT billing_day FROM products WHERE id = 8').get() as { billing_day: number }).billing_day, 1);
  db.exec('DELETE FROM products WHERE id = 1');
  const count = (t: string) => (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
  assert.deepEqual(['shares', 'charges', 'product_prices', 'payment_events'].map(count), [2, 2, 3, 0], 'la cascada sigue apuntando a products');
  db.close();
});

test('0010 conserva todo: pagados con paid_cents = amount_cents, saldo 0 y payment_events con el CHECK ampliado', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of FILES.filter((f) => f < '0009')) db.exec(sql(f));
  db.exec(SEED);
  db.exec(sql('0009_drop_groups.sql'));
  const before = snapshot(db);
  db.exec('BEGIN');
  db.exec(sql('0010_advance_payments.sql'));
  db.exec('COMMIT');
  const after = snapshot(db);
  type Ch = { paid_at: string | null; amount_cents: number };
  assert.deepEqual(after, {
    ...before,
    shares: before.shares!.map((r) => ({ ...(r as object), credit_cents: 0 })),
    charges: before.charges!.map((r) => ({ ...(r as object), paid_cents: (r as Ch).paid_at === null ? 0 : (r as Ch).amount_cents, from_credit_cents: 0 })),
  });
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  db.exec("INSERT INTO payment_events (recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at) VALUES (1, 2, 1, 0, 'credit', 5, '2026-12', 'x')");
  assert.throws(() => db.exec("INSERT INTO payment_events (recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at) VALUES (1, 2, 1, 0, 'nope', 5, '2026-12', 'x')"), /CHECK/);
  assert.throws(() => db.exec('UPDATE shares SET credit_cents = -1 WHERE id = 1'), /CHECK/);
  assert.ok((db.prepare("SELECT name FROM sqlite_schema WHERE name = 'payment_events_group'").get()), 'índice recreado');
  // La cascada desde products sigue llegando a payment_events.
  db.exec('DELETE FROM products WHERE id = 1');
  assert.equal((db.prepare('SELECT count(*) AS n FROM payment_events').get() as { n: number }).n, 0);
  db.close();
});

test('0017: invitacións xenéricas, denuncias iguais e cargos dos botes con held_by', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of FILES.filter((f) => f < '0017')) db.exec(sql(f));
  db.exec(`
    INSERT INTO users (id, username, handle, created_at) VALUES (1, 'xaime', 'h1', 'x'), (2, 'andrea', 'h2', 'x');
    INSERT INTO products (id, owner_id, name, monthly_cost_cents, start_period, created_at) VALUES (7, 1, 'Netflix', 1200, '2026-10', 'x');
    INSERT INTO shares (id, product_id, user_id, kind, value, start_period) VALUES (1, 7, 2, 'fixed', 400, '2026-10');
    INSERT INTO charges (id, share_id, period, amount_cents, paid_cents, paid_at) VALUES (1, 1, '2026-10', 400, 400, 'x'), (2, 1, '2026-11', 400, 400, 'x'), (3, 1, '2026-12', 400, 0, NULL);
    INSERT INTO pots (id, name, visibility, created_by, created_at) VALUES (8, 'Piso', 'public', 1, 'x');
    INSERT INTO pot_expenses (id, pot_id, kind, title, day, amount_cents, paid_by, created_by, created_at, charge_id) VALUES (1, 8, 'expense', 'Netflix', '2026-12-01', 400, 1, 1, 'x', 2);
    INSERT INTO calendars (id, name, created_by, created_at) VALUES (9, 'Nadal', 1, 'x');
    INSERT INTO invitations (id, user_id, invited_by, product_id, share_kind, share_value, created_at) VALUES (1, 2, 1, 7, 'percent', 2500, 'a');
    INSERT INTO invitations (id, user_id, invited_by, calendar_id, created_at) VALUES (2, 2, 1, 9, 'b');
    INSERT INTO invitations (id, user_id, invited_by, pot_id, created_at) VALUES (3, 2, 1, 8, 'c');
    INSERT INTO reports (id, reporter_id, type, target_id, author_id, label, reason, details, created_at) VALUES (1, 2, 'pot', 8, 1, 'Piso', 'other', '', 'x');
  `);
  const rows = (q: string) => db.prepare(q).all().map((r) => ({ ...r }));
  const reports = rows('SELECT * FROM reports');
  db.exec('BEGIN');
  db.exec(sql('0017_modules.sql'));
  db.exec('COMMIT');
  assert.deepEqual(rows('SELECT id, held_by FROM charges ORDER BY id'), [{ id: 1, held_by: null }, { id: 2, held_by: 'pots' }, { id: 3, held_by: null }]);
  const base = { user_id: 2, invited_by: 1 };
  assert.deepEqual(rows('SELECT * FROM invitations ORDER BY id'), [
    { id: 1, ...base, kind: 'product', target_id: 7, data: '{"kind":"percent","value":2500}', created_at: 'a' },
    { id: 2, ...base, kind: 'calendar', target_id: 9, data: '{}', created_at: 'b' },
    { id: 3, ...base, kind: 'pot', target_id: 8, data: '{}', created_at: 'c' },
  ]);
  assert.deepEqual(rows('SELECT * FROM reports'), reports);
  assert.throws(() => db.exec("UPDATE charges SET held_by = 'pots' WHERE id = 3"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO invitations (user_id, invited_by, kind, target_id, created_at) VALUES (2, 1, 'pot', 8, 'x')"), /UNIQUE/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
