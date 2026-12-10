-- Historial de precios, correcciones de cargos y desarchivar (reglas 23–25).

-- Regla 25: precio por tramos. Cada cargo usa el precio del tramo vigente en su mes.
-- products.monthly_cost_cents se mantiene como caché del último tramo (el precio más reciente programado).
CREATE TABLE product_prices (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  from_period TEXT NOT NULL,
  monthly_cost_cents INTEGER NOT NULL CHECK (monthly_cost_cents > 0),
  PRIMARY KEY (product_id, from_period)
) STRICT, WITHOUT ROWID;

-- Tramo inicial de cada producto existente: su precio actual desde que empezó.
INSERT INTO product_prices (product_id, from_period, monthly_cost_cents)
  SELECT id, start_period, monthly_cost_cents FROM products;

-- Regla 24: meses en los que el producto estuvo archivado y se desarchivó después (no se facturan ni cuentan como
-- coste del propietario en el resumen, regla 26). Ambos incluidos.
CREATE TABLE product_pauses (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  from_period TEXT NOT NULL,
  to_period TEXT NOT NULL,
  PRIMARY KEY (product_id, from_period)
) STRICT, WITHOUT ROWID;

-- Regla 23: cargo dado de alta o corregido a mano. Editar el producto o su precio no lo recalcula (regla 6).
ALTER TABLE charges ADD COLUMN adjusted_at TEXT;
