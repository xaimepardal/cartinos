-- Regla 36: administradores nomeados en cada subscrición (o propietario, que a creou, éo sempre e non ten fila) e VPN por
-- persoa e subscrición, cifrada como vpn_configs (0008). vpn_configs queda sen uso: non se borra, para non perder datos.
CREATE TABLE product_admins (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (product_id, user_id)
) STRICT;
CREATE INDEX product_admins_user ON product_admins(user_id);

CREATE TABLE product_vpns (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name TEXT,
  config_enc BLOB,
  size_bytes INTEGER CHECK (size_bytes > 0),
  config_updated_at TEXT,
  extras_enc BLOB,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (product_id, user_id),
  CHECK ((file_name IS NULL) = (config_enc IS NULL) AND (config_enc IS NULL) = (size_bytes IS NULL)
         AND (size_bytes IS NULL) = (config_updated_at IS NULL)),
  CHECK (config_enc IS NOT NULL OR extras_enc IS NOT NULL)
) STRICT;
CREATE INDEX product_vpns_user ON product_vpns(user_id);
