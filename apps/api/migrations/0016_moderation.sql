-- Regla 37: condicións de uso, bloqueos e denuncias.

-- NULL ou unha versión anterior a TERMS_VERSION: pídese aceptalas antes de seguir.
ALTER TABLE users ADD COLUMN terms_version TEXT;
ALTER TABLE users ADD COLUMN terms_accepted_at TEXT;

CREATE TABLE blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id != blocked_id)
) STRICT;
CREATE INDEX blocks_blocked ON blocks(blocked_id);

-- label: o texto denunciado tal como estaba (target_id pode desaparecer). author_id: de quen é.
CREATE TABLE reports (
  id INTEGER PRIMARY KEY,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('user', 'product', 'calendar', 'meetup', 'pot', 'expense')),
  target_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES users(id),
  outcome TEXT CHECK (outcome IN ('dismissed', 'removed', 'actioned')),
  CHECK ((resolved_at IS NULL) = (outcome IS NULL))
) STRICT;
CREATE UNIQUE INDEX reports_open ON reports(reporter_id, type, target_id) WHERE resolved_at IS NULL;
