-- Regla 42: avisos de actividad agrupados y tipos de aviso que cada uno desactiva.

-- Cola: el cron agrupa por (actor_id, scope, target_id), avisa y la vacía. No va en las copias.
CREATE TABLE activity_events (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  verb TEXT NOT NULL,
  -- Lo que cambia dentro del grupo (quedada, gasto).
  ref INTEGER,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX activity_events_group ON activity_events(actor_id, scope, target_id);

CREATE TABLE notification_mutes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  PRIMARY KEY (user_id, topic)
) STRICT, WITHOUT ROWID;

-- Los administradores de la suscripción también reciben los pagos: hay que saber de quién son. NULL en los que ya estaban en cola.
ALTER TABLE payment_events ADD COLUMN debtor_id INTEGER REFERENCES users(id);
