-- Regla 45: un enlace para invitar por destino. En claro: quien lo gestiona tiene que poder volver a verlo.
CREATE TABLE invite_links (
  kind TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (kind, target_id)
) STRICT;
