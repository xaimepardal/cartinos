-- Módulos independientes: el núcleo y cada módulo solo conocen sus tablas (docs/arquitectura.md).

-- Id del módulo que asumió la deuda (p. ej. 'pots'): mientras lo tenga, el cargo solo se desmarca desde él.
ALTER TABLE charges ADD COLUMN held_by TEXT CHECK (held_by IS NULL OR paid_at IS NOT NULL);
UPDATE charges SET held_by = 'pots' WHERE paid_at IS NOT NULL AND id IN (SELECT charge_id FROM pot_expenses);

-- kind: el destino que declara cada módulo; data: lo suyo (en un producto, la parte ofrecida). Sin FK al destino:
-- quien lo borra, borra sus invitaciones en el mismo batch.
CREATE TABLE invitations_new (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  data TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
  created_at TEXT NOT NULL,
  UNIQUE (kind, target_id, user_id)
) STRICT;
INSERT INTO invitations_new (id, user_id, invited_by, kind, target_id, data, created_at)
  SELECT id, user_id, invited_by,
         CASE WHEN product_id IS NOT NULL THEN 'product' WHEN calendar_id IS NOT NULL THEN 'calendar' ELSE 'pot' END,
         coalesce(product_id, calendar_id, pot_id),
         CASE WHEN product_id IS NOT NULL THEN json_object('kind', share_kind, 'value', share_value) ELSE '{}' END,
         created_at
  FROM invitations;
DROP TABLE invitations;
ALTER TABLE invitations_new RENAME TO invitations;
CREATE INDEX invitations_user ON invitations(user_id);

-- Sin CHECK en `type`: los tipos los declaran los módulos.
CREATE TABLE reports_new (
  id INTEGER PRIMARY KEY,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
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
INSERT INTO reports_new SELECT id, reporter_id, type, target_id, author_id, label, reason, details, created_at, resolved_at, resolved_by, outcome FROM reports;
DROP TABLE reports;
ALTER TABLE reports_new RENAME TO reports;
CREATE UNIQUE INDEX reports_open ON reports(reporter_id, type, target_id) WHERE resolved_at IS NULL;
