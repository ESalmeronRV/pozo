ALTER TABLE runs ADD COLUMN protocol_version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE replay_segment_receipts (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  frame_offset INTEGER NOT NULL,
  inputs TEXT NOT NULL,
  is_final INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  PRIMARY KEY (run_id, frame_offset)
);
