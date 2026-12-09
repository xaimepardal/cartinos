-- Administración (reglas 18–21).

ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1));
ALTER TABLE users ADD COLUMN disabled_at TEXT;

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
INSERT INTO settings (key, value) VALUES ('open_registration', '1');

-- En un despliegue con usuarios, el más antiguo pasa a ser admin.
UPDATE users SET is_admin = 1 WHERE id = (SELECT min(id) FROM users);
