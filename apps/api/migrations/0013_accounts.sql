-- Regla 27: cuentas con email (código o enlace) y passkeys. Se retiran los enlaces de acceso fijos y el PIN de registro.

ALTER TABLE users ADD COLUMN email TEXT;
CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
-- Regla 34: cuenta eliminada (fila anonimizada, para no romper el historial de los demás).
ALTER TABLE users ADD COLUMN deleted_at TEXT;
-- La columna es UNIQUE y SQLite no deja borrarla: pasa a ser el identificador opaco de la cuenta en las passkeys.
ALTER TABLE users DROP COLUMN access_key_enc;
ALTER TABLE users RENAME COLUMN access_key_lookup TO handle;
UPDATE users SET handle = lower(hex(randomblob(16)));

-- user_id: añadir o cambiar el email de esa cuenta (NULL: entrar o registrarse). ticket_hash: email ya verificado, falta
-- elegir el nombre de usuario. Las filas se guardan 24 h porque también cuentan para los límites de envío.
CREATE TABLE login_codes (
  id INTEGER PRIMARY KEY,
  challenge_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  link_hash TEXT UNIQUE,
  ip_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  ticket_hash TEXT UNIQUE
) STRICT;
CREATE INDEX login_codes_created ON login_codes(created_at);

-- public_key: SPKI. alg: COSE (-7 ES256, -257 RS256).
CREATE TABLE passkeys (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key BLOB NOT NULL,
  alg INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
) STRICT;
CREATE INDEX passkeys_user ON passkeys(user_id);

CREATE TABLE passkey_challenges (
  challenge_hash TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;

DELETE FROM settings WHERE key IN ('open_registration', 'registration_pin', 'pin_failures', 'registration_locked_until');
DELETE FROM notifications WHERE kind = 'registration_locked';
