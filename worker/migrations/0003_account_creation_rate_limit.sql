CREATE TABLE IF NOT EXISTS account_creation_limits (
  day_utc TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts >= 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day_utc, ip_hash)
);

CREATE INDEX IF NOT EXISTS account_creation_limits_day
  ON account_creation_limits (day_utc);
