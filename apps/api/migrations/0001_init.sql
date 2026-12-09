CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  access_key_lookup TEXT NOT NULL UNIQUE,
  access_key_enc BLOB NOT NULL,
  avatar BLOB,
  avatar_mime TEXT,
  avatar_updated_at TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  monthly_cost_cents INTEGER NOT NULL CHECK (monthly_cost_cents > 0),
  image BLOB,
  image_mime TEXT,
  image_updated_at TEXT,
  start_period TEXT NOT NULL,
  archived_at TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX products_owner ON products(owner_id);

CREATE TABLE shares (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('fixed', 'percent')),
  value INTEGER NOT NULL CHECK (value > 0),
  start_period TEXT NOT NULL,
  end_period TEXT,
  UNIQUE (product_id, user_id)
) STRICT;
CREATE INDEX shares_user ON shares(user_id);

CREATE TABLE charges (
  id INTEGER PRIMARY KEY,
  share_id INTEGER NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  paid_at TEXT,
  paid_marked_by INTEGER REFERENCES users(id),
  UNIQUE (share_id, period)
) STRICT;
CREATE INDEX charges_unpaid ON charges(share_id) WHERE paid_at IS NULL;
