-- Cola de avisos de pagos agrupados (regla 16). La llena cada marca/desmarca, en el mismo batch del cambio;
-- el cron (cada 5 min) agrupa por (recipient_id, actor_id), crea un aviso y borra los eventos.
-- Sin FK en charge_id: el evento lleva importe y periodo, y el aviso no debe perderse si el cargo
-- pendiente se borra después (editar el producto). No va en las copias de seguridad.

CREATE TABLE payment_events (
  id INTEGER PRIMARY KEY,
  recipient_id INTEGER NOT NULL REFERENCES users(id),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  charge_id INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('pay', 'unpay')),
  amount_cents INTEGER NOT NULL,
  period TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX payment_events_group ON payment_events(recipient_id, actor_id);
