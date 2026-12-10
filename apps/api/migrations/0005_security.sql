-- Endurecimiento tras la auditoría de seguridad (docs/auditoria-seguridad.md).

-- H1: registro cerrado por defecto. Sin usuarios se permite igualmente el primer registro (será el admin).
INSERT INTO settings (key, value) VALUES ('open_registration', '0')
  ON CONFLICT (key) DO UPDATE SET value = '0';

-- H5/H10: las sesiones caducan a los 180 días sin uso y el cron purga las caducadas.
CREATE INDEX sessions_last_seen ON sessions(last_seen_at);
