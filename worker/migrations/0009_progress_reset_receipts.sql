CREATE TABLE progress_reset_receipts (
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  PRIMARY KEY (user_id, request_id)
);
