import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker/index.js';
import { createDaily, createGame, stepRanked, UPGRADES, RANKED_BLOCK_FRAMES } from '../src/game.js';
import { parseSave } from '../src/save.js';

export const token = 'block-test-token';
export const runId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const levels = Object.fromEntries(Object.keys(UPGRADES).map(id => [id, 0]));
const hash = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');

export async function fixture(mode = 'daily') {
  const sql = new DatabaseSync(':memory:');
  for (const migration of ['0001_init.sql', '0002_campaign_state_cas.sql', '0003_account_creation_rate_limit.sql', '0004_replay_checkpoints.sql', '0005_segmented_replay.sql', '0006_credential_generation.sql', '0007_leaderboard_country.sql', '0008_attempts_reset.sql', '0009_progress_reset_receipts.sql']) {
    sql.exec(readFileSync(new URL(`../worker/migrations/${migration}`, import.meta.url), 'utf8'));
  }
  const state = parseSave(null);
  const config = mode === 'daily' ? { seed: 1234 } : {
    seed: 1234, levels, relics: [], round: 0, seal: false, open: false, gifts: [], lift: false,
  };
  sql.prepare('INSERT INTO accounts (id, public_id, alias, token_hash, server_state_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('a', 'public-a', 'Miner', await hash(token), JSON.stringify(state), '2026-01-01');
  sql.prepare('INSERT INTO runs (id, user_id, mode, day_utc, seed, config_json, state_revision, created_at, protocol_version) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 2)')
    .run(runId, 'a', mode, '2026-01-01', config.seed, JSON.stringify(config), '2026-01-01');
  let failBatch = false;
  let raceReads = null;
  const db = {
    failNextBatch() { failBatch = true; },
    raceNextReads() {
      let release;
      raceReads = { remaining: 2, done: new Promise(resolve => { release = resolve; }), release: () => release() };
    },
    prepare(query) {
      return { bind(...args) {
        const execute = () => sql.prepare(query).run(...args);
        return {
          async first() {
            const result = sql.prepare(query).get(...args) ?? null;
            if (raceReads && query.includes('FROM runs WHERE id = ? AND user_id = ?')) {
              const race = raceReads;
              if (!--race.remaining) { raceReads = null; race.release(); }
              await race.done;
            }
            return result;
          },
          async run() { return { meta: { changes: Number(execute().changes) } }; },
          async all() { return { results: sql.prepare(query).all(...args) }; },
          execute,
        };
      } };
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = statements.map((statement, index) => {
          const result = statement.execute();
          if (failBatch && index === 0) { failBatch = false; throw new Error('injected failure'); }
          return { meta: { changes: Number(result.changes) } };
        });
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const game = mode === 'daily' ? createDaily(config.seed) : createGame(config.seed, levels);
  let replay = '';
  while (!game.over) { replay += '0'; stepRanked(game, {}); }
  const submit = async (text, id = runId) => {
    const run = sql.prepare('SELECT verified_frames, completed_at FROM runs WHERE id = ?').get(id);
    let offset = Number(run.verified_frames);
    const receipts = sql.prepare('SELECT frame_offset, inputs, is_final FROM replay_segment_receipts WHERE run_id = ? ORDER BY frame_offset').all(id);
    const mismatch = receipts.find(row => text.slice(row.frame_offset, row.frame_offset + row.inputs.length) !== row.inputs
      || (row.is_final && text.length !== row.frame_offset + row.inputs.length));
    if (mismatch) offset = mismatch.frame_offset;
    else if (run.completed_at) offset = receipts.at(-1).frame_offset;
    const inputs = text.slice(offset, offset + RANKED_BLOCK_FRAMES);
    const response = await worker.fetch(new Request(`https://api.test/api/runs/${id}/segments`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ offset, inputs, final: offset + inputs.length === text.length }),
    }), { DB: db, RANKED_ENABLED: 'true' });
    if (!response.ok) return response;
    const body = await response.json();
    return body.classification === 'segment-verified'
      ? new Response(JSON.stringify({ mode: body.mode, day: body.day, classification: 'replay-verifying',
        verifiedFrames: body.nextOffset, totalFrames: text.length }), { status: 202 })
      : new Response(JSON.stringify({ mode: body.mode, day: body.day, outcome: body.outcome,
        classification: body.classification }), { status: 200 });
  };
  return { sql, db, submit, replay };
}

export async function finish(submit, replay) {
  for (let n = 0; n < 181; n++) {
    const response = await submit(replay);
    const body = await response.json();
    if (response.status !== 202) return { response, body };
  }
  throw new Error('verification did not finish');
}
