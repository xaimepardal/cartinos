-- Regla 41: cada cosa que hace un usuario, con su hora.
CREATE TABLE usage_events (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  name TEXT NOT NULL
) STRICT;
CREATE INDEX usage_events_user ON usage_events(user_id, at);

-- Totales por día, para que los informes no lean todos los eventos. Sin sesión (entrar, registrarse), user_id 0.
CREATE TABLE usage_days (
  day TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, user_id, name)
) STRICT, WITHOUT ROWID;

ALTER TABLE users ADD COLUMN usage_off INTEGER NOT NULL DEFAULT 0 CHECK (usage_off IN (0, 1));

-- Totales sin usuario, para siempre. `active` son las personas que entraron ese día.
CREATE TABLE usage_totals (
  day TEXT NOT NULL,
  name TEXT NOT NULL,
  n INTEGER NOT NULL,
  people INTEGER NOT NULL,
  PRIMARY KEY (day, name)
) STRICT, WITHOUT ROWID;
