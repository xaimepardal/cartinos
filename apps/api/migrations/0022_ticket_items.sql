-- Regla 43: gastos por productos (cada uno elige lo suyo) y cuota diaria de la lectura de tickets con IA.

-- Un gasto con filas aquí se reparte por productos. pot_splits se recalcula con cada cambio: lo que nadie eligió es de quien pagó.
CREATE TABLE pot_items (
  id INTEGER PRIMARY KEY,
  expense_id INTEGER NOT NULL REFERENCES pot_expenses(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0)
) STRICT;
CREATE INDEX pot_items_expense ON pot_items(expense_id, position);

CREATE TABLE pot_item_claims (
  item_id INTEGER NOT NULL REFERENCES pot_items(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (item_id, user_id)
) STRICT, WITHOUT ROWID;

-- Pago (kind 'transfer') de la parte de un ticket.
ALTER TABLE pot_expenses ADD COLUMN settles_id INTEGER REFERENCES pot_expenses(id) ON DELETE SET NULL;
CREATE INDEX pot_expenses_settles ON pot_expenses(settles_id) WHERE settles_id IS NOT NULL;

-- Lecturas por usuario y día (UTC, como la cuota de Workers AI). No va en las copias.
CREATE TABLE ai_usage (
  day TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, user_id)
) STRICT, WITHOUT ROWID;
