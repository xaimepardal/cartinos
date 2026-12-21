-- Regla 33: botes de gastos compartidos. Os saldos calcúlanse ao ler (Σ pagado − Σ partes).

CREATE TABLE pots (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'public')),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE pot_members (
  pot_id INTEGER NOT NULL REFERENCES pots(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  added_at TEXT NOT NULL,
  PRIMARY KEY (pot_id, user_id)
) STRICT;
CREATE INDEX pot_members_user ON pot_members(user_id);

-- kind 'transfer': paid_by paga ao único beneficiario (pot_splits). charge_id: cargo de subscrición traído ao bote
-- (o cargo queda pagado; ao borrar o gasto vólvese a pendente). ticket_type: hai ficheiro en R2 (tickets/<id>).
CREATE TABLE pot_expenses (
  id INTEGER PRIMARY KEY,
  pot_id INTEGER NOT NULL REFERENCES pots(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'transfer')),
  title TEXT NOT NULL,
  day TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_by INTEGER NOT NULL REFERENCES users(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  charge_id INTEGER UNIQUE REFERENCES charges(id) ON DELETE SET NULL,
  ticket_type TEXT CHECK (ticket_type IN ('application/pdf', 'image/jpeg', 'image/png'))
) STRICT;
CREATE INDEX pot_expenses_pot ON pot_expenses(pot_id, day);

CREATE TABLE pot_splits (
  expense_id INTEGER NOT NULL REFERENCES pot_expenses(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  PRIMARY KEY (expense_id, user_id)
) STRICT;
CREATE INDEX pot_splits_user ON pot_splits(user_id);
