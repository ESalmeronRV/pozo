import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createGame, replayRankedSegment, restoreRankedCheckpoint, stepRanked, UPGRADES, RANKED_BLOCK_FRAMES, TILE, HALF_H } from '../src/game.js';
import { fixture, token, runId } from './replay-block-fixture.js';

async function setup() {
  const f = await fixture('campaign');
  const request = async (id, method, body) => worker.fetch(new Request(`https://api.test/api/runs/${id}/segments`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), { DB: f.db, RANKED_ENABLED: 'true' });
  return { ...f, request };
}

function inputsFor(config, input = {}) {
  const game = createGame(config.seed, config.levels, config.relics, config);
  const mask = Number(Boolean(input.left)) | (Number(Boolean(input.right)) << 1) | (Number(Boolean(input.jet)) << 2);
  let inputs = '';
  while (!game.over) { inputs += mask; stepRanked(game, input); }
  return inputs;
}

function descendingInputs(config) {
  const game = createGame(config.seed, config.levels, config.relics, config);
  let inputs = '';
  while (!game.over && inputs.length < 100_000) {
    let nearest = Infinity, tiles = null;
    for (const [row, values] of game.rows) {
      if (row * TILE >= game.y + HALF_H && row * TILE < nearest) {
        nearest = row * TILE;
        tiles = values;
      }
    }
    const gaps = tiles?.flatMap((tile, column) => tile ? [] : [(column + 0.5) * TILE]) ?? [];
    const target = gaps.reduce((a, b) => Math.abs(a - game.x) < Math.abs(b - game.x) ? a : b, game.x + 1000);
    const input = { left: target < game.x - 2, right: target > game.x + 2 };
    inputs += Number(input.left) | (Number(input.right) << 1);
    stepRanked(game, input);
  }
  assert.ok(game.over, 'the generated descent must terminate');
  return { inputs, game };
}

async function sendAll(request, id, inputs) {
  let offset = 0, last;
  while (offset < inputs.length) {
    const text = inputs.slice(offset, offset + RANKED_BLOCK_FRAMES);
    const response = await request(id, 'POST', { offset, inputs: text, final: offset + text.length === inputs.length });
    assert.equal(response.status, 200, await response.clone().text());
    last = await response.json();
    offset += text.length;
  }
  return last;
}

test('more than 18000 frames verify incrementally, with old receipts and one final commit', async () => {
  const { sql, db, request } = await setup();
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  config.seed = 22;
  config.round = 100;
  config.open = true;
  config.levels = Object.fromEntries(Object.keys(UPGRADES).map(key => [key, 500]));
  sql.prepare('UPDATE runs SET seed = ?, config_json = ?').run(config.seed, JSON.stringify(config));
  const state = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json);
  Object.assign(state, { round: config.round, open: true, levels: config.levels });
  sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify(state));
  const { inputs, game: expected } = descendingInputs(config);
  assert.ok(inputs.length > 18000);
  assert.ok(expected.depth > 1000);
  const first = { offset: 0, inputs: inputs.slice(0, 125), final: false };
  db.raceNextReads();
  const raced = await Promise.all([request(runId, 'POST', first), request(runId, 'POST', first)]);
  assert.deepEqual(raced.map(r => r.status), [200, 200]);
  const receipt = await raced[0].json();
  assert.deepEqual(await raced[1].json(), receipt);
  const result = await sendAll(request, runId, inputs);
  assert.equal(result.outcome.frames, inputs.length);
  assert.deepEqual(result.outcome.minerals, expected.minerals);
  assert.deepEqual(result.outcome.relics, expected.relics);
  assert.equal(result.outcome.depth, expected.depth);
  assert.equal(result.outcome.won, expected.won);
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 1);
  assert.deepEqual(JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json).minerals, expected.minerals);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 1);
  assert.deepEqual(await (await request(runId, 'POST', first)).json(), receipt);
  const different = (first.inputs[0] === '3' ? '2' : '3') + first.inputs.slice(1);
  assert.equal((await request(runId, 'POST', { ...first, inputs: different })).status, 409);
  assert.equal((await request(runId, 'POST', { ...first, final: true })).status, 409);
  const lastOffset = Math.floor((inputs.length - 1) / 125) * 125;
  assert.deepEqual(await (await request(runId, 'POST', {
    offset: lastOffset, inputs: inputs.slice(lastOffset), final: true,
  })).json(), result);
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 1);
});

test('failed D1 transaction rolls back checkpoint and receipt before retry', async () => {
  const { sql, db, request } = await setup();
  const body = { offset: 0, inputs: '0'.repeat(125), final: false };
  db.failNextBatch();
  assert.equal((await request(runId, 'POST', body)).status, 500);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 0);
  assert.equal((await request(runId, 'POST', body)).status, 200);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 125);
});

test('conflicting devices cannot replace an accepted input, including after later segments', async () => {
  const { db, sql, request } = await setup();
  const a = { offset: 0, inputs: '0'.repeat(125), final: false };
  const b = { ...a, inputs: '3' + '0'.repeat(124) };
  db.raceNextReads();
  const answers = await Promise.all([request(runId, 'POST', a), request(runId, 'POST', b)]);
  assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
  const winner = answers[0].status === 200 ? a : b;
  const loser = answers[0].status === 200 ? b : a;
  const original = await answers.find(answer => answer.status === 200).json();
  assert.equal((await request(runId, 'POST', { offset: 125, inputs: '0'.repeat(125), final: false })).status, 200);
  assert.deepEqual(await (await request(runId, 'POST', winner)).json(), original);
  assert.equal((await request(runId, 'POST', loser)).status, 409);
  const current = await (await request(runId, 'GET')).json();
  assert.equal(current.offset, 250);
  assert.equal(current.checkpoint, sql.prepare('SELECT checkpoint_json FROM runs').get().checkpoint_json);
});

test('a lost response can be retried after another device advances', async () => {
  const { sql, request } = await setup();
  const first = { offset: 0, inputs: '0'.repeat(125), final: false };
  const dropped = async () => {
    const response = await request(runId, 'POST', first);
    assert.equal(response.status, 200);
    throw new Error('connection lost after commit');
  };
  await assert.rejects(dropped(), /connection lost/);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 125);
  assert.equal((await request(runId, 'POST', { offset: 125, inputs: '0'.repeat(125), final: false })).status, 200);
  const retried = await request(runId, 'POST', first);
  assert.equal(retried.status, 200);
  assert.equal((await retried.json()).nextOffset, 125);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 250);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 2);
});

test('only full non-final segments advance and stored acknowledgements contain no checkpoints', async () => {
  const { sql, request } = await setup();
  for (const length of [0, 1, RANKED_BLOCK_FRAMES - 1, RANKED_BLOCK_FRAMES + 1]) {
    const response = await request(runId, 'POST', { offset: 0, inputs: '0'.repeat(length), final: false });
    assert.equal(response.status, 422, `length ${length}`);
    assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 0);
  }
  const first = { offset: 0, inputs: '0'.repeat(RANKED_BLOCK_FRAMES), final: false };
  const firstReply = await (await request(runId, 'POST', first)).json();
  assert.equal(firstReply.classification, 'segment-verified');
  assert.equal(Object.hasOwn(firstReply, 'checkpoint'), false);
  assert.equal((await request(runId, 'POST', { offset: 0, inputs: '0', final: false })).status, 422);
  const next = { ...first, offset: RANKED_BLOCK_FRAMES };
  assert.equal((await request(runId, 'POST', next)).status, 200);
  const receipts = sql.prepare('SELECT response_json FROM replay_segment_receipts ORDER BY frame_offset').all();
  assert.equal(receipts.length, 2);
  for (const receipt of receipts) {
    assert.equal(Object.hasOwn(JSON.parse(receipt.response_json), 'checkpoint'), false);
    assert.ok(Buffer.byteLength(receipt.response_json) < 512);
  }
  assert.deepEqual(await (await request(runId, 'POST', first)).json(), firstReply);
  const current = await (await request(runId, 'GET')).json();
  assert.equal(current.offset, 2 * RANKED_BLOCK_FRAMES);
  assert.equal(current.checkpoint, sql.prepare('SELECT checkpoint_json FROM runs').get().checkpoint_json);
  assert.ok(current.checkpoint);
});

test('the pure replay engine enforces the same length contract without a browser', async () => {
  const { sql } = await setup();
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  assert.throws(() => replayRankedSegment('campaign', config, '0', null, false), /invalid_replay/);
  assert.throws(() => replayRankedSegment('campaign', config, '', null, true), /invalid_replay/);
  assert.throws(() => replayRankedSegment('campaign', config, '0'.repeat(RANKED_BLOCK_FRAMES + 1), null, true), /invalid_replay/);
  assert.throws(() => replayRankedSegment('campaign', config, '0', null, true), /replay_incomplete/);
  assert.ok(replayRankedSegment('campaign', config, '0'.repeat(RANKED_BLOCK_FRAMES), null, false).checkpoint);
});

test('a one-frame final segment completes the authoritative checkpoint and is idempotent', async () => {
  const { sql, request } = await setup();
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  config.seed = 1;
  config.levels.tank = 1;
  sql.prepare('UPDATE runs SET seed = ?, config_json = ?').run(config.seed, JSON.stringify(config));
  const inputs = inputsFor(config);
  assert.equal(inputs.length % RANKED_BLOCK_FRAMES, 1);
  for (let offset = 0; offset < inputs.length - 1; offset += RANKED_BLOCK_FRAMES) {
    assert.equal((await request(runId, 'POST', {
      offset, inputs: inputs.slice(offset, offset + RANKED_BLOCK_FRAMES), final: false,
    })).status, 200);
  }
  const before = await (await request(runId, 'GET')).json();
  assert.equal(before.offset, inputs.length - 1);
  const game = restoreRankedCheckpoint(before.checkpoint);
  assert.equal(game.over, false);
  stepRanked(game, {});
  assert.equal(game.over, true);
  const final = { offset: before.offset, inputs: '0', final: true };
  const response = await request(runId, 'POST', final);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.outcome.frames, inputs.length);
  assert.equal(result.outcome.depth, game.depth);
  assert.deepEqual(result.outcome.minerals, game.minerals);
  assert.deepEqual(result.outcome.relics, game.relics);
  assert.equal(Object.hasOwn(result, 'checkpoint'), false);
  const stored = sql.prepare('SELECT response_json FROM replay_segment_receipts WHERE run_id = ? AND frame_offset = ?')
    .get(runId, before.offset).response_json;
  assert.deepEqual(JSON.parse(stored), result);
  assert.ok(Buffer.byteLength(stored) < 512);
  assert.deepEqual(await (await request(runId, 'POST', final)).json(), result);
  assert.equal((await request(runId, 'POST', { ...final, final: false })).status, 422);
  const completed = await (await request(runId, 'GET')).json();
  assert.equal(completed.checkpoint, null);
  assert.deepEqual(completed.outcome, result.outcome);
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 1);
});

test('a failed final batch preserves all progress and the final retry commits only once', async () => {
  const { sql, db, request } = await setup();
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const inputs = inputsFor(config);
  let offset = 0;
  while (offset + 125 < inputs.length) {
    assert.equal((await request(runId, 'POST', { offset, inputs: inputs.slice(offset, offset + 125), final: false })).status, 200);
    offset += 125;
  }
  const final = { offset, inputs: inputs.slice(offset), final: true };
  db.failNextBatch();
  assert.equal((await request(runId, 'POST', final)).status, 500);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, offset);
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 0);
  const first = await request(runId, 'POST', final);
  assert.equal(first.status, 200);
  assert.deepEqual(await (await request(runId, 'POST', final)).json(), await first.json());
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 1);
});

test('old tickets and malformed or client-supplied state fail closed', async () => {
  const { sql, request } = await setup();
  for (const body of [
    { offset: 0, inputs: '0'.repeat(126), final: false },
    { offset: 0, inputs: '0', final: false, checkpoint: '{}' },
    { offset: 0, inputs: '0', final: false, outcome: {} },
  ]) assert.equal((await request(runId, 'POST', body)).status, 422);
  sql.prepare('UPDATE runs SET protocol_version = 1').run();
  assert.equal((await request(runId, 'GET')).status, 409);
  assert.equal((await request(runId, 'POST', { offset: 0, inputs: '0', final: false })).status, 409);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
});

test('legacy start cannot consume a new ticket', async () => {
  const { db, sql } = await setup();
  const response = await worker.fetch(new Request('https://api.test/api/runs', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'campaign', requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
  }), { DB: db, RANKED_ENABLED: 'true' });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'replay_protocol_unavailable');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 1);
});

test('an earlier UTC descent cannot replace the last result of a later descent', async () => {
  const { sql, request } = await setup();
  const old = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const newer = { ...old, seed: 3 };
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  sql.prepare('INSERT INTO runs (id, user_id, mode, day_utc, seed, config_json, state_revision, created_at, protocol_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 2)')
    .run(id, 'a', 'campaign', '2026-01-02', newer.seed, JSON.stringify(newer), 0, '2026-01-02');
  const latest = await sendAll(request, id, inputsFor(newer, { right: true }));
  const previous = await sendAll(request, runId, inputsFor(old));
  assert.notEqual(latest.outcome.depth, previous.outcome.depth);
  const state = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json);
  assert.equal(state.lastDay, '2026-01-02');
  assert.equal(state.last.depth, latest.outcome.depth);
  assert.equal(state.runs, 2);
});
