-- Regla 39: tamaño de lo que cada usuario tiene en R2. Las imágenes de producto se miden en D1.
ALTER TABLE users ADD COLUMN avatar_bytes INTEGER NOT NULL DEFAULT 0;
UPDATE users SET avatar_bytes = length(avatar) WHERE avatar IS NOT NULL;

-- ticket_by: quien lo subió. De los tickets anteriores no se conoce el tamaño: cuentan 0.
ALTER TABLE pot_expenses ADD COLUMN ticket_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pot_expenses ADD COLUMN ticket_by INTEGER REFERENCES users(id);
UPDATE pot_expenses SET ticket_by = created_by WHERE ticket_type IS NOT NULL;
CREATE INDEX pot_expenses_ticket_by ON pot_expenses(ticket_by) WHERE ticket_by IS NOT NULL;
