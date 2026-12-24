import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migration = name => readFileSync(new URL(`../worker/migrations/${name}`, import.meta.url), 'utf8');

test('country migration preserves existing accounts and rankings and shows country by default', () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const name of [
      '0001_init.sql', '0002_campaign_state_cas.sql', '0003_account_creation_rate_limit.sql',
      '0004_replay_checkpoints.sql', '0005_segmented_replay.sql', '0006_credential_generation.sql',
    ]) db.exec(migration(name));
    db.exec(`
      INSERT INTO accounts (id, public_id, alias, token_hash, created_at)
      VALUES ('a', 'pa', 'MinerA', 'ha', '2026-01-01'),
             ('b', 'pb', 'MinerB', 'hb', '2026-01-01');
      INSERT INTO leaderboard (user_id, mode, day_utc, depth, updated_at)
      VALUES ('a', 'daily', '2026-01-01', 100, '2026-01-01'),
             ('b', 'daily', '2026-01-01', 200, '2026-01-01');
    `);
    db.exec(migration('0007_leaderboard_country.sql'));

    const accounts = db.prepare('SELECT alias, country, show_country FROM accounts ORDER BY id').all();
    assert.deepEqual(accounts.map(row => ({ ...row })), [
      { alias: 'MinerA', country: null, show_country: 1 },
      { alias: 'MinerB', country: null, show_country: 1 },
    ]);
    assert.deepEqual(
      db.prepare('SELECT accounts.alias FROM leaderboard JOIN accounts ON accounts.id = leaderboard.user_id ORDER BY depth DESC, updated_at ASC, public_id ASC').all().map(row => row.alias),
      ['MinerB', 'MinerA'],
    );

    // Existing account creation still works without specifying the new fields.
    db.exec("INSERT INTO accounts (id, public_id, alias, token_hash, created_at) VALUES ('c', 'pc', 'MinerC', 'hc', '2026-01-01')");
    const created = db.prepare("SELECT country, show_country FROM accounts WHERE id = 'c'").get();
    assert.deepEqual({ ...created }, { country: null, show_country: 1 });

    db.exec("UPDATE accounts SET country = 'ES', show_country = 1 WHERE id = 'a'");
    db.exec("UPDATE accounts SET show_country = 0 WHERE id = 'a'");
    assert.deepEqual({ ...db.prepare("SELECT country, show_country FROM accounts WHERE id = 'a'").get() },
      { country: 'ES', show_country: 0 });
    db.exec("UPDATE accounts SET country = NULL, show_country = 1 WHERE id = 'a'");
    assert.deepEqual({ ...db.prepare("SELECT country, show_country FROM accounts WHERE id = 'a'").get() },
      { country: null, show_country: 1 });

    for (const value of ['XX', 'T1', 'es', 'ESP', '', 'E1']) {
      assert.throws(() => db.prepare("UPDATE accounts SET country = ? WHERE id = 'a'").run(value), /CHECK constraint failed/);
    }
    for (const value of [-1, 2, null, 'yes']) {
      assert.throws(() => db.prepare("UPDATE accounts SET show_country = ? WHERE id = 'a'").run(value), /constraint failed/);
    }
    const columns = db.prepare('PRAGMA table_info(accounts)').all().map(row => row.name);
    assert.equal(columns.some(name => /(^|_)ip($|_)/i.test(name)), false);
  } finally {
    db.close();
  }
});
