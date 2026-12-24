import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migration = name => readFileSync(new URL(`../worker/migrations/${name}`, import.meta.url), 'utf8');
const rows = (db, sql) => db.prepare(sql).all().map(row => ({ ...row }));

function beforeMigration() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const name of [
    '0001_init.sql', '0002_campaign_state_cas.sql', '0003_account_creation_rate_limit.sql',
    '0004_replay_checkpoints.sql', '0005_segmented_replay.sql', '0006_credential_generation.sql',
    '0007_leaderboard_country.sql',
  ]) db.exec(migration(name));
  db.exec(`
    INSERT INTO accounts (id, public_id, alias, token_hash, revision, legacy_save_json,
      server_state_json, state_revision, campaign_state_run_id, credential_generation,
      created_at, country, show_country)
    VALUES ('a', 'pa', 'MinerA', 'secret-hash', 4, '{"old":1}', '{"new":2}', 7,
      'campaign-old', 2, '2026-01-01', 'ES', 0),
      ('b', 'pb', 'MinerB', 'other-hash', 0, NULL, '{}', 0, NULL, 0,
      '2026-01-01', NULL, 1);
    INSERT INTO runs (id, user_id, mode, day_utc, seed, config_json, state_revision,
      replay, outcome_json, replay_hash, created_at, completed_at, verified_frames,
      checkpoint_json, completion_id, replay_version, protocol_version)
    VALUES ('campaign-old', 'a', 'campaign', '2026-01-01', 123, '{"c":1}', 7,
      '123', '{"depth":5}', 'digest', 'start', 'end', 3, '{"f":3}', 'done', 2, 2),
      ('daily-old', 'a', 'daily', '2026-01-01', 456, '{}', 7,
      NULL, NULL, NULL, 'start', NULL, 1, '{"f":1}', NULL, 1, 2);
    INSERT INTO replay_segment_receipts VALUES
      ('campaign-old', 0, '123', 1, '{"ok":true}'),
      ('daily-old', 0, '1', 0, '{"next":1}');
    INSERT INTO leaderboard VALUES ('a', 'campaign', '2026-01-01', 500, 'end'),
      ('a', 'daily', '2026-01-01', 600, 'end');
  `);
  return db;
}

function migrate(db) {
  // D1 applies migrations with foreign keys enabled inside a transaction.
  db.exec('BEGIN');
  db.exec(migration('0008_attempts_reset.sql'));
  db.exec('COMMIT');
}

test('0008 preserves all existing records and receipt foreign keys', () => {
  const db = beforeMigration();
  try {
    const accounts = rows(db, 'SELECT * FROM accounts ORDER BY id');
    const runs = rows(db, 'SELECT * FROM runs ORDER BY id');
    const receipts = rows(db, 'SELECT * FROM replay_segment_receipts ORDER BY run_id');
    const leaderboard = rows(db, 'SELECT * FROM leaderboard ORDER BY mode');
    migrate(db);
    assert.deepEqual(rows(db, 'SELECT * FROM accounts ORDER BY id'),
      accounts.map(row => ({ ...row, progress_generation: 0 })));
    assert.deepEqual(rows(db, 'SELECT * FROM runs ORDER BY id'),
      runs.map(row => ({ ...row, progress_generation: 0 })));
    assert.deepEqual(rows(db, 'SELECT * FROM replay_segment_receipts ORDER BY run_id'), receipts);
    assert.deepEqual(rows(db, 'SELECT * FROM leaderboard ORDER BY mode'), leaderboard);
    assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
    assert.equal(rows(db, 'PRAGMA foreign_key_list(replay_segment_receipts)')[0].table, 'runs');
    assert.throws(() => db.exec("INSERT INTO replay_segment_receipts VALUES ('missing', 0, '', 0, '{}')"), /FOREIGN KEY/);
    db.exec("DELETE FROM runs WHERE id = 'campaign-old'");
    assert.deepEqual(rows(db, 'SELECT run_id FROM replay_segment_receipts'), [{ run_id: 'daily-old' }]);
    db.exec("DELETE FROM accounts WHERE id = 'a'");
    assert.deepEqual(rows(db, 'SELECT * FROM runs'), []);
    assert.deepEqual(rows(db, 'SELECT * FROM replay_segment_receipts'), []);
    assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
  } finally {
    db.close();
  }
});

test('0008 allows three campaign attempts and one daily per account, day and generation', () => {
  const db = beforeMigration();
  try {
    migrate(db);
    const insert = db.prepare(`INSERT INTO runs
      (id, user_id, mode, day_utc, seed, config_json, state_revision, created_at, progress_generation)
      VALUES (?, ?, ?, ?, 1, '{}', 0, 'start', ?) ON CONFLICT DO NOTHING RETURNING id`);
    const add = (id, user = 'a', mode = 'campaign', day = '2026-01-01', generation = 0) =>
      insert.get(id, user, mode, day, generation);
    assert.ok(add('c2'));
    assert.ok(add('c3'));
    assert.equal(add('c4'), undefined);
    assert.equal(add('c3'), undefined);
    assert.equal(add('d2', 'a', 'daily'), undefined);
    assert.ok(add('other-day', 'a', 'campaign', '2026-01-02'));
    assert.ok(add('other-account', 'b'));
    assert.ok(add('new-generation', 'a', 'campaign', '2026-01-01', 1));
    assert.ok(add('new-daily', 'a', 'daily', '2026-01-01', 1));
    assert.throws(() => db.exec("UPDATE runs SET day_utc = '2026-01-01' WHERE id = 'other-day'"),
      /campaign_daily_limit/);
    db.exec("UPDATE runs SET verified_frames = 10, checkpoint_json = '{}', mode = mode WHERE id = 'c3'");
    assert.equal(db.prepare("SELECT verified_frames FROM runs WHERE id = 'c3'").get().verified_frames, 10);
    assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
  } finally {
    db.close();
  }
});

test('a failed 0008 rolls back the rebuild without losing runs or receipts', () => {
  const db = beforeMigration();
  try {
    const runs = rows(db, 'SELECT * FROM runs ORDER BY id');
    const receipts = rows(db, 'SELECT * FROM replay_segment_receipts ORDER BY run_id');
    db.exec('CREATE TABLE replay_segment_receipts_0008_new (collision INTEGER)');
    db.exec('BEGIN');
    assert.throws(() => db.exec(migration('0008_attempts_reset.sql')), /already exists/);
    db.exec('ROLLBACK');
    assert.deepEqual(rows(db, 'SELECT * FROM runs ORDER BY id'), runs);
    assert.deepEqual(rows(db, 'SELECT * FROM replay_segment_receipts ORDER BY run_id'), receipts);
    assert.equal(rows(db, 'PRAGMA foreign_key_list(replay_segment_receipts)')[0].table, 'runs');
    assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
  } finally {
    db.close();
  }
});
