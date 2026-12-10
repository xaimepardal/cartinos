-- Índice de copias de seguridad en D1. La lista de Workers KV es eventualmente consistente (una copia recién creada
-- o borrada puede tardar hasta ~60 s en reflejarse en kv.list); D1 lee siempre lo último escrito. KV guarda solo el contenido.
CREATE TABLE backups (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('auto', 'manual', 'pre-restore')),
  created_at TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  rows INTEGER NOT NULL CHECK (rows >= 0)
) STRICT;
