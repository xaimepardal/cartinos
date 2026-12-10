-- Regla 29: VPN WireGuard por usuario. Una fila por usuario con, cada parte opcional:
--   - la configuración de cliente (.conf): file_name, config_enc, size_bytes y config_updated_at, las cuatro a la vez;
--   - notas y enlaces que escribe el admin: extras_enc = JSON {notes, links}.
-- Todo lo cifrado usa AES-256-GCM con la subclave HKDF 'cartinos/vpn/enc' de CARTINOS_SECRET (formato iv | tag | ct).
-- Solo los admins escriben; el .conf solo lo lee su usuario. Si no queda ni .conf ni extras, la fila se borra.
CREATE TABLE vpn_configs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  file_name TEXT,
  config_enc BLOB,
  size_bytes INTEGER CHECK (size_bytes > 0),
  config_updated_at TEXT,
  extras_enc BLOB,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((file_name IS NULL) = (config_enc IS NULL) AND (config_enc IS NULL) = (size_bytes IS NULL)
         AND (size_bytes IS NULL) = (config_updated_at IS NULL)),
  CHECK (config_enc IS NOT NULL OR extras_enc IS NOT NULL)
) STRICT;
