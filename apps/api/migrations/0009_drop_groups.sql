-- Retirada de los grupos (2026-12-10): fuera las tablas groups y group_members, la columna products.group_id y los
-- avisos de grupo. Las reglas 10–14 de PLAN.md quedan eliminadas.
--
-- SQLite no permite DROP COLUMN de una columna con FOREIGN KEY, así que se reconstruye products. D1 no deja apagar las
-- FK (PRAGMA foreign_keys), y el DELETE implícito de DROP TABLE products SÍ dispara los ON DELETE CASCADE de sus hijas
-- (shares → charges, product_prices, product_pauses, payment_events), aunque las FK estén diferidas. Por eso:
--   1. Se copian products y todas las tablas que cuelgan de ella a tablas auxiliares sin restricciones.
--   2. DROP TABLE products (la cascada vacía las hijas; las copias auxiliares no se tocan).
--   3. Se crea products con el esquema vigente sin group_id (mismas columnas, CHECK y DEFAULT) y se vuelven a insertar,
--      padres antes que hijos, todas las filas con sus mismos id.
-- Las hijas referencian products por nombre, así que siguen apuntando a la tabla nueva sin tocar su definición.
-- Todo va en la transacción de la migración con las FK diferidas: si al final quedara alguna referencia rota, la
-- migración entera falla y no cambia nada.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE m0009_products AS SELECT
  id, owner_id, name, monthly_cost_cents, image, image_mime, image_updated_at, start_period, archived_at, created_at, billing_day
FROM products;
CREATE TABLE m0009_product_prices AS SELECT product_id, from_period, monthly_cost_cents FROM product_prices;
CREATE TABLE m0009_product_pauses AS SELECT product_id, from_period, to_period FROM product_pauses;
CREATE TABLE m0009_shares AS SELECT id, product_id, user_id, kind, value, start_period, end_period FROM shares;
CREATE TABLE m0009_charges AS SELECT
  id, share_id, period, amount_cents, paid_at, paid_marked_by, notified_at, adjusted_at
FROM charges;
CREATE TABLE m0009_payment_events AS SELECT
  id, recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at
FROM payment_events;

DROP INDEX IF EXISTS products_group;
DROP TABLE products;

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  monthly_cost_cents INTEGER NOT NULL CHECK (monthly_cost_cents > 0),
  image BLOB,
  image_mime TEXT,
  image_updated_at TEXT,
  start_period TEXT NOT NULL,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  billing_day INTEGER NOT NULL DEFAULT 1 CHECK (billing_day BETWEEN 1 AND 31)
) STRICT;
CREATE INDEX products_owner ON products(owner_id);

-- La cascada ya las ha vaciado; el DELETE deja claro que se reponen enteras desde las copias.
DELETE FROM payment_events;
DELETE FROM charges;
DELETE FROM shares;
DELETE FROM product_pauses;
DELETE FROM product_prices;

INSERT INTO products (id, owner_id, name, monthly_cost_cents, image, image_mime, image_updated_at, start_period, archived_at, created_at, billing_day)
  SELECT id, owner_id, name, monthly_cost_cents, image, image_mime, image_updated_at, start_period, archived_at, created_at, billing_day
  FROM m0009_products ORDER BY id;
INSERT INTO product_prices (product_id, from_period, monthly_cost_cents)
  SELECT product_id, from_period, monthly_cost_cents FROM m0009_product_prices;
INSERT INTO product_pauses (product_id, from_period, to_period)
  SELECT product_id, from_period, to_period FROM m0009_product_pauses;
INSERT INTO shares (id, product_id, user_id, kind, value, start_period, end_period)
  SELECT id, product_id, user_id, kind, value, start_period, end_period FROM m0009_shares ORDER BY id;
INSERT INTO charges (id, share_id, period, amount_cents, paid_at, paid_marked_by, notified_at, adjusted_at)
  SELECT id, share_id, period, amount_cents, paid_at, paid_marked_by, notified_at, adjusted_at FROM m0009_charges ORDER BY id;
INSERT INTO payment_events (id, recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at)
  SELECT id, recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at FROM m0009_payment_events ORDER BY id;

DROP TABLE m0009_payment_events;
DROP TABLE m0009_charges;
DROP TABLE m0009_shares;
DROP TABLE m0009_product_pauses;
DROP TABLE m0009_product_prices;
DROP TABLE m0009_products;

DROP TABLE group_members;
DROP TABLE groups;

-- Avisos de grupo: ya no hay a dónde enlazar.
DELETE FROM notifications
WHERE kind IN ('group_added', 'group_removed') OR url = '/groups' OR url LIKE '/groups?%' OR url LIKE '/groups#%'
   OR url = '/group' OR url LIKE '/group?%' OR url LIKE '/group#%' OR url LIKE '/group/%';
