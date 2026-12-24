import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createGame, RANKED_BLOCK_FRAMES, stepRanked } from '../src/game.js';
import { fixture, finish, token } from './replay-block-fixture.js';

test('block verification pins input, survives retries and completes only once', async () => {
  const { sql, db, submit, replay } = await fixture();
  db.raceNextReads();
  const initial = await Promise.all([submit(replay), submit(replay)]);
  assert.ok(initial.every(response => response.status === 202));
  const progress = sql.prepare('SELECT verified_frames FROM runs').get().verified_frames;
  assert.equal(progress, RANKED_BLOCK_FRAMES);
  assert.equal((await submit('1' + replay.slice(1))).status, 409);
  const { response, body } = await finish(submit, replay);
  assert.equal(response.status, 200);
  assert.equal(body.classification, 'server-replayed');
  assert.equal(body.outcome.frames, replay.length);
  assert.deepEqual((await finish(submit, replay)).body, body);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 1);
});

test('failed final transaction rolls back and campaign progress is applied once on retry', async () => {
  const { sql, db, submit, replay } = await fixture('campaign');
  while (sql.prepare('SELECT verified_frames FROM runs').get().verified_frames + RANKED_BLOCK_FRAMES < replay.length) {
    assert.equal((await submit(replay)).status, 202);
  }
  db.failNextBatch();
  assert.equal((await submit(replay)).status, 500);
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 0);
  assert.equal(sql.prepare('SELECT completed_at FROM runs').get().completed_at, null);
  const result = await finish(submit, replay);
  assert.equal(result.response.status, 200);
  assert.equal((await finish(submit, replay)).response.status, 200);
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 1);
  assert.equal(JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json).runs, 1);
});

test('incomplete and extended replays are never ranked', async () => {
  for (const modify of [replay => replay.slice(0, -1), replay => replay + '0']) {
    const { sql, submit, replay } = await fixture();
    const { response, body } = await finish(submit, modify(replay));
    assert.equal(response.status, 422);
    assert.ok(['replay_incomplete', 'replay_after_game_over'].includes(body.error));
    assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 0);
    assert.equal(sql.prepare('SELECT completed_at FROM runs').get().completed_at, null);
    assert.equal((await finish(submit, replay)).response.status, 200, 'a corrected replay can be retried');
  }
});

test('conflicting concurrent replays cannot replace the winning input', async () => {
  const { sql, db, submit, replay } = await fixture();
  db.raceNextReads();
  const alternate = '1' + replay.slice(1);
  const replies = await Promise.all([submit(replay), submit(alternate)]);
  assert.deepEqual(replies.map(response => response.status).sort(), [202, 409]);
  const pinned = sql.prepare('SELECT inputs FROM replay_segment_receipts WHERE frame_offset = 0').get().inputs;
  assert.ok(pinned === replay.slice(0, RANKED_BLOCK_FRAMES) || pinned === alternate.slice(0, RANKED_BLOCK_FRAMES));
  assert.equal((await submit(pinned === replay.slice(0, RANKED_BLOCK_FRAMES) ? alternate : replay)).status, 409);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 0);
});

test('concurrent final retries commit the campaign and leaderboard exactly once', async () => {
  const { sql, db, submit, replay } = await fixture('campaign');
  while (sql.prepare('SELECT verified_frames FROM runs').get().verified_frames + RANKED_BLOCK_FRAMES < replay.length) {
    assert.equal((await submit(replay)).status, 202);
  }
  db.raceNextReads();
  const responses = await Promise.all([submit(replay), submit(replay)]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 1);
  assert.equal(JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json).runs, 1);
});

test('campaign completion merges into newer progress without overwriting it', async () => {
  const { sql, submit, replay } = await fixture('campaign');
  while (sql.prepare('SELECT verified_frames FROM runs').get().verified_frames + RANKED_BLOCK_FRAMES < replay.length) {
    assert.equal((await submit(replay)).status, 202);
  }
  const state = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json);
  state.minerals[0] = 50;
  state.lastDay = '2026-01-03';
  sql.prepare('UPDATE accounts SET state_revision = 1, server_state_json = ?').run(JSON.stringify(state));
  const response = await submit(replay);
  assert.equal(response.status, 200);
  const outcome = (await response.json()).outcome;
  const updated = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json);
  assert.equal(updated.minerals[0], 50 + outcome.minerals[0]);
  assert.equal(updated.lastDay, '2026-01-03');
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 2);
});

test('a descent from an earlier round does not grant minerals to the new round', async () => {
  const { sql, submit, replay } = await fixture('campaign');
  const state = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json);
  state.round = 1;
  state.minerals[0] = 50;
  sql.prepare('UPDATE accounts SET state_revision = 1, server_state_json = ?').run(JSON.stringify(state));
  assert.equal((await finish(submit, replay)).response.status, 200);
  const updated = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json);
  assert.equal(updated.round, 1);
  assert.equal(updated.minerals[0], 50);
  assert.equal(updated.sealed, false);
});

test('a different simulation version is rejected before advancing a checkpoint', async () => {
  const { sql, submit, replay } = await fixture();
  sql.prepare('UPDATE runs SET replay_version = 999').run();
  const response = await submit(replay);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'replay_version_unavailable');
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
});

test('client-supplied checkpoint or outcome is rejected before any progress', async () => {
  const { db, sql, replay } = await fixture();
  for (const extra of [{ checkpoint: '{}' }, { outcome: { depth: 9999 } }, { state: {} }]) {
    const response = await worker.fetch(new Request('https://api.test/api/runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/segments', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ offset: 0, inputs: replay.slice(0, RANKED_BLOCK_FRAMES), final: false, ...extra }),
    }), { DB: db, RANKED_ENABLED: 'true' });
    assert.equal(response.status, 422);
    assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
  }
});

test('a retried run start returns the original server-minted configuration', async () => {
  const { sql, db } = await fixture();
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const start = () => worker.fetch(new Request('https://api.test/api/runs', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'campaign', requestId: id, protocol: 2 }),
  }), { DB: db, RANKED_ENABLED: 'true' });
  const first = await start();
  const again = await start();
  assert.equal(first.status, 201);
  assert.equal(again.status, 201);
  const response = await first.json();
  assert.equal(response.runId, id);
  assert.deepEqual(await again.json(), response);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 1);
});

test('a start without an idempotency key cannot consume an attempt', async () => {
  const { sql, db } = await fixture();
  const response = await worker.fetch(new Request('https://api.test/api/runs', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'campaign' }),
  }), { DB: db, RANKED_ENABLED: 'true' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_request_id');
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 0);
});

test('a retry across UTC midnight requires explicit recovery and keeps the original day', async () => {
  const { sql, db, submit } = await fixture();
  const RealDate = globalThis.Date;
  let now = '2026-12-23T23:59:59.999Z';
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return new RealDate(now).getTime(); }
  };
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const start = (requestId, resume = false) => worker.fetch(new Request('https://api.test/api/runs', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'campaign', requestId, protocol: 2, ...(resume ? { resume } : {}) }),
  }), { DB: db, RANKED_ENABLED: 'true' });
  try {
    const first = await (await start(id)).json();
    assert.equal(first.day, '2026-12-23');
    now = '2026-12-24T00:00:00.001Z';
    const denied = await start(id);
    assert.equal(denied.status, 409);
    assert.deepEqual(await denied.json(), {
      error: 'run_day_mismatch', details: { day: '2026-12-23', currentDay: '2026-12-24' },
    });
    const recovered = await start(id, true);
    assert.equal(recovered.status, 201);
    assert.deepEqual(await recovered.json(), first);
    const status = await worker.fetch(new Request('https://api.test/api/runs/status?mode=campaign', {
      headers: { Authorization: `Bearer ${token}` },
    }), { DB: db, RANKED_ENABLED: 'true' });
    assert.deepEqual(await status.json(), { mode: 'campaign', day: '2026-12-24', used: false, attempts: 0, limit: 3, generation: 0 });
    const today = await start('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    assert.equal(today.status, 201);
    assert.equal((await today.json()).day, '2026-12-24');
    assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 2);
    const game = createGame(first.config.seed, first.config.levels, first.config.relics, first.config);
    let replay = '';
    while (!game.over && replay.length < 18000) { replay += '0'; stepRanked(game, {}); }
    assert.ok(game.over);
    const completed = await finish(text => submit(text, id), replay);
    assert.equal(completed.response.status, 200);
    assert.equal(completed.body.day, '2026-12-23');
    assert.equal(sql.prepare('SELECT day_utc FROM leaderboard').get().day_utc, '2026-12-23');
  } finally {
    globalThis.Date = RealDate;
  }
});
