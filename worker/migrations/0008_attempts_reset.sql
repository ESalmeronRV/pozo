-- Keep both generations and historical runs: receipts refer to their original run.
ALTER TABLE accounts ADD COLUMN progress_generation INTEGER NOT NULL DEFAULT 0;

-- Rename the parent first so the existing receipt FK follows it. Copy receipts
-- to a new child of the new parent before dropping either original table.
ALTER TABLE runs RENAME TO runs_0008_old;

CREATE TABLE runs (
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
  verified_frames INTEGER NOT NULL DEFAULT 0,
  checkpoint_json TEXT,
  completion_id TEXT,
  replay_version INTEGER NOT NULL DEFAULT 1,
  protocol_version INTEGER NOT NULL DEFAULT 1,
  progress_generation INTEGER NOT NULL DEFAULT 0
);

INSERT INTO runs (
  id, user_id, mode, day_utc, seed, config_json, state_revision, replay,
  outcome_json, replay_hash, created_at, completed_at, verified_frames,
  checkpoint_json, completion_id, replay_version, protocol_version
)
SELECT id, user_id, mode, day_utc, seed, config_json, state_revision, replay,
  outcome_json, replay_hash, created_at, completed_at, verified_frames,
  checkpoint_json, completion_id, replay_version, protocol_version
FROM runs_0008_old;

CREATE TABLE replay_segment_receipts_0008_new (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  frame_offset INTEGER NOT NULL,
  inputs TEXT NOT NULL,
  is_final INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  PRIMARY KEY (run_id, frame_offset)
);

INSERT INTO replay_segment_receipts_0008_new
  SELECT run_id, frame_offset, inputs, is_final, response_json
  FROM replay_segment_receipts;
DROP TABLE replay_segment_receipts;
ALTER TABLE replay_segment_receipts_0008_new RENAME TO replay_segment_receipts;
DROP TABLE runs_0008_old;

CREATE UNIQUE INDEX runs_daily_attempt
  ON runs (user_id, day_utc, progress_generation) WHERE mode = 'daily';

CREATE INDEX runs_campaign_attempts
  ON runs (user_id, day_utc, progress_generation) WHERE mode = 'campaign';

-- IGNORE preserves INSERT ... ON CONFLICT DO NOTHING retry semantics.
CREATE TRIGGER runs_campaign_limit_insert
BEFORE INSERT ON runs
WHEN NEW.mode = 'campaign' AND (
  SELECT COUNT(*) FROM runs
  WHERE mode = 'campaign' AND user_id = NEW.user_id
    AND day_utc = NEW.day_utc AND progress_generation = NEW.progress_generation
) >= 3
BEGIN
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER runs_campaign_limit_update
BEFORE UPDATE OF mode, user_id, day_utc, progress_generation ON runs
WHEN NEW.mode = 'campaign' AND (
  SELECT COUNT(*) FROM runs
  WHERE mode = 'campaign' AND user_id = NEW.user_id
    AND day_utc = NEW.day_utc AND progress_generation = NEW.progress_generation
    AND id != OLD.id
) >= 3
BEGIN
  SELECT RAISE(ABORT, 'campaign_daily_limit');
END;
