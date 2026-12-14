-- Regla 32: quedadas. Calendarios compartidos con marcas de día (libre/ocupado) por membro e propostas con votos.

CREATE TABLE calendars (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE calendar_members (
  calendar_id INTEGER NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  added_at TEXT NOT NULL,
  PRIMARY KEY (calendar_id, user_id)
) STRICT;
CREATE INDEX calendar_members_user ON calendar_members(user_id);

-- Sen fila = sen marcar. Sae co membro (FK composta).
CREATE TABLE calendar_marks (
  calendar_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('free', 'busy')),
  PRIMARY KEY (calendar_id, user_id, day),
  FOREIGN KEY (calendar_id, user_id) REFERENCES calendar_members(calendar_id, user_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE meetups (
  id INTEGER PRIMARY KEY,
  calendar_id INTEGER NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  title TEXT NOT NULL,
  proposed_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX meetups_calendar_day ON meetups(calendar_id, day);

CREATE TABLE meetup_votes (
  meetup_id INTEGER NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  answer TEXT NOT NULL CHECK (answer IN ('yes', 'no')),
  PRIMARY KEY (meetup_id, user_id)
) STRICT;
