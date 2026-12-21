-- Regla 35: ninguén entra nun produto, calendario ou bote sen aceptar. Aceptar ou rexeitar borra a invitación.

-- 1: non sae nas buscas nin se pode invitar.
ALTER TABLE users ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1));

CREATE TABLE invitations (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
  calendar_id INTEGER REFERENCES calendars(id) ON DELETE CASCADE,
  pot_id INTEGER REFERENCES pots(id) ON DELETE CASCADE,
  share_kind TEXT CHECK (share_kind IN ('fixed', 'percent')),
  share_value INTEGER CHECK (share_value > 0),
  created_at TEXT NOT NULL,
  CHECK ((product_id IS NOT NULL) + (calendar_id IS NOT NULL) + (pot_id IS NOT NULL) = 1),
  CHECK ((product_id IS NOT NULL) = (share_kind IS NOT NULL) AND (product_id IS NOT NULL) = (share_value IS NOT NULL)),
  UNIQUE (product_id, user_id),
  UNIQUE (calendar_id, user_id),
  UNIQUE (pot_id, user_id)
) STRICT;
CREATE INDEX invitations_user ON invitations(user_id);
