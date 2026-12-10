-- Regla 31: pagos por adelantado, diferencias por cambio de precio y saldo a favor.

-- Lo pagado de cada cargo, aparte del importe debido (amount_cents): un mes pagado por adelantado conserva lo pagado
-- aunque cambie su precio. from_credit_cents es la parte de paid_cents que salió del saldo a favor.
-- Invariantes (las mantiene el código): from_credit_cents ≤ paid_cents ≤ amount_cents.
ALTER TABLE charges ADD COLUMN paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0);
ALTER TABLE charges ADD COLUMN from_credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (from_credit_cents >= 0);
UPDATE charges SET paid_cents = amount_cents WHERE paid_at IS NOT NULL;

-- Abonos a favor de la share (resto de un adelanto por importe, bajadas de precio, adelantos anulados al archivar o
-- quitar al participante) menos lo devuelto. Saldo a favor = credit_cents − Σ charges.from_credit_cents.
ALTER TABLE shares ADD COLUMN credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_cents >= 0);

-- payment_events admite los adelantos ('advance', 'unadvance') y el resto a favor ('credit', charge_id 0).
-- Nadie la referencia y no va en las copias: se reconstruye para cambiar el CHECK.
CREATE TABLE payment_events_new (
  id INTEGER PRIMARY KEY,
  recipient_id INTEGER NOT NULL REFERENCES users(id),
  actor_id INTEGER NOT NULL REFERENCES users(id),
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  charge_id INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('pay', 'unpay', 'advance', 'unadvance', 'credit')),
  amount_cents INTEGER NOT NULL,
  period TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
INSERT INTO payment_events_new (id, recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at)
  SELECT id, recipient_id, actor_id, product_id, charge_id, action, amount_cents, period, created_at FROM payment_events;
DROP TABLE payment_events;
ALTER TABLE payment_events_new RENAME TO payment_events;
CREATE INDEX payment_events_group ON payment_events(recipient_id, actor_id);
