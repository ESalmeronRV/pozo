PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  alias TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL DEFAULT 0,
  save_version INTEGER NOT NULL DEFAULT 1,
  legacy_save_json TEXT,
  server_state_json TEXT NOT NULL DEFAULT '{}',
  state_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('daily', 'campaign')),
  day_utc TEXT NOT NULL,
  seed INTEGER NOT NULL,
  config_json TEXT NOT NULL,
  state_revision INTEGER NOT NULL,
  replay TEXT,
  outcome_json TEXT,
  replay_hash TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (user_id, day_utc, mode)
);

CREATE TABLE IF NOT EXISTS leaderboard (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('daily', 'campaign')),
  day_utc TEXT NOT NULL,
  depth INTEGER NOT NULL CHECK (depth >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, mode, day_utc)
);

CREATE INDEX IF NOT EXISTS leaderboard_rank
  ON leaderboard (mode, day_utc, depth DESC, updated_at ASC);
