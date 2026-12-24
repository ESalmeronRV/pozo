import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient } from '../src/cloud.js';
import { appendSegmentedInput, loadPendingRanked, savePendingRanked, syncRankedSegment, matchesRankedCheckpoint, preparePendingRanked } from '../src/save.js';
import { createGame, stepRanked, restoreSegmentedRankedGame, rankedCheckpoint, RANKED_BLOCK_FRAMES, TILE, HALF_H, UPGRADES } from '../src/game.js';
import worker from '../worker/index.js';
import { fixture, token, runId } from './replay-block-fixture.js';

function storage() {
  const entries = new Map();
  return {
    fail: false,
    getItem: key => entries.get(key) ?? null,
    setItem(key, value) { if (this.fail) throw new Error('quota'); entries.set(key, value); },
    removeItem: key => entries.delete(key),
  };
}
function client(db) {
  return new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: (url, init) => worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' }),
  });
}
function initial(config) {
  return {
    protocol: 2, accountId: 'public-a', runId, mode: 'campaign', day: '2026-01-01',
    config, cursor: 0, checkpoint: null, inputs: '', inflight: null, result: null,
  };
}
const exchange = (store, owner, api, current = () => true) => syncRankedSegment({
  storage: store, owner, current, post: segment => api.postRankedSegment(runId, segment, token),
  get: () => api.getRankedSegments(runId, token),
});

test('a lost protocol 2 start response is retried using the same persisted ticket id', async () => {
  const { db, sql } = await fixture('daily');
  const api = client(db), store = storage();
  const locks = { request: async (name, options, action) => action({ name }) };
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let attempts = 0;
  const args = {
    storage: store, locks, accountId: 'public-a', mode: 'campaign', newId: () => id,
    current: () => true, segmented: true,
    start: async (ticket, options) => {
      const result = await api.startRun('campaign', token, ticket, { ...options, protocol: 2 });
      if (!attempts++) throw new Error('offline');
      return result;
    },
  };
  await assert.rejects(preparePendingRanked(args), /offline/);
  assert.equal(loadPendingRanked(store, 'public-a').runId, id);
  const recovered = await preparePendingRanked({ ...args, recoveryOnly: true });
  assert.equal(recovered.record.protocol, 2);
  assert.equal(recovered.record.runId, id);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 1);
  recovered.release();
});

test('a lost acknowledgement is retried with the identical persisted segment', async () => {
  const { db, sql } = await fixture('campaign');
  const store = storage(), api = client(db);
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const owner = { record: initial(config), ended: false };
  savePendingRanked(store, owner.record);
  for (let i = 0; i < 125; i++) owner.record = appendSegmentedInput(store, owner.record, 0);
  let sent;
  await assert.rejects(syncRankedSegment({
    storage: store, owner, current: () => true,
    post: async segment => { sent = segment; await api.postRankedSegment(runId, segment, token); throw new Error('offline'); },
    get: () => api.getRankedSegments(runId, token),
  }), /offline/);
  assert.deepEqual(loadPendingRanked(store, 'public-a').inflight, sent);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 125);
  owner.record = loadPendingRanked(store, 'public-a');
  await exchange(store, owner, api);
  assert.equal(owner.record.cursor, 125);
  assert.equal(owner.record.inputs, '');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 1);
});

test('a stalled request times out without losing its immutable segment', async () => {
  const { db, sql } = await fixture('campaign');
  const store = storage();
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const owner = { record: initial(config), ended: false };
  savePendingRanked(store, owner.record);
  for (let i = 0; i < 125; i++) owner.record = appendSegmentedInput(store, owner.record, 0);
  let resolveFirst, signal, calls = 0;
  const api = new CloudClient({
    baseUrl: 'https://worker.example', segmentTimeoutMs: 20,
    fetchImpl: (url, init) => {
      if (!calls++) {
        signal = init.signal;
        return new Promise(resolve => { resolveFirst = resolve; });
      }
      return worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' });
    },
  });
  await assert.rejects(exchange(store, owner, api), { code: 'network_error' });
  assert.equal(signal.aborted, true);
  assert.equal(loadPendingRanked(store, 'public-a').inputs.length, 125);
  api.segmentTimeoutMs = 1000;
  await exchange(store, owner, api);
  const committed = loadPendingRanked(store, 'public-a');
  assert.equal(committed.cursor, 125);
  resolveFirst(new Response(JSON.stringify({ error: 'late' }), { status: 500 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(loadPendingRanked(store, 'public-a'), committed);
});

test('a changed session or advanced server never discards the queued segment', async () => {
  const { db, sql } = await fixture('campaign');
  const store = storage(), api = client(db);
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const owner = { record: initial(config), ended: false };
  savePendingRanked(store, owner.record);
  for (let i = 0; i < 125; i++) owner.record = appendSegmentedInput(store, owner.record, 0);
  let active = true;
  await assert.rejects(syncRankedSegment({
    storage: store, owner, current: () => active,
    post: async segment => { const ack = await api.postRankedSegment(runId, segment, token); active = false; return ack; },
    get: () => api.getRankedSegments(runId, token),
  }), /session_changed/);
  const saved = loadPendingRanked(store, 'public-a');
  assert.equal(saved.inputs.length, 125);
  assert.ok(saved.inflight);
  assert.equal((await api.postRankedSegment(runId, { offset: 125, inputs: '0'.repeat(125), final: false }, token)).nextOffset, 250);
  active = true;
  await assert.rejects(exchange(store, owner, api, () => active), /segment_conflict/);
  assert.deepEqual(loadPendingRanked(store, 'public-a'), saved);
});

test('a failed local acknowledgement write retains the segment after server commit', async () => {
  const { db, sql } = await fixture('campaign');
  const store = storage(), api = client(db);
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const owner = { record: initial(config), ended: false };
  savePendingRanked(store, owner.record);
  for (let i = 0; i < 125; i++) owner.record = appendSegmentedInput(store, owner.record, 0);
  await assert.rejects(syncRankedSegment({
    storage: store, owner, current: () => true,
    post: segment => api.postRankedSegment(runId, segment, token),
    get: async () => { const status = await api.getRankedSegments(runId, token); store.fail = true; return status; },
  }), /ranked_storage_unavailable/);
  const saved = loadPendingRanked(store, 'public-a');
  assert.equal(saved.cursor, 0);
  assert.equal(saved.inputs.length, 125);
  assert.ok(saved.inflight);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 125);
  store.fail = false;
  await exchange(store, owner, api);
  assert.equal(owner.record.cursor, 125);
});

test('reloading from the saved server checkpoint and remaining inputs reproduces the live game', async () => {
  const { db, sql } = await fixture('campaign');
  const store = storage(), api = client(db);
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const owner = { record: initial(config), ended: false };
  const game = createGame(config.seed, config.levels, config.relics, config);
  savePendingRanked(store, owner.record);
  for (let frame = 0; frame < 155; frame++) {
    const mask = frame % 2;
    owner.record = appendSegmentedInput(store, owner.record, mask);
    stepRanked(game, { left: Boolean(mask) });
    if (frame === 124) await exchange(store, owner, api);
  }
  const reloaded = loadPendingRanked(store, 'public-a');
  assert.equal(reloaded.cursor, 125);
  assert.equal(reloaded.inputs.length, 30);
  assert.ok(matchesRankedCheckpoint(reloaded, await api.getRankedSegments(runId, token)));
  const restored = restoreSegmentedRankedGame(reloaded.mode, reloaded.config, reloaded.checkpoint, reloaded.inputs);
  assert.equal(rankedCheckpoint(restored), rankedCheckpoint(game));
  await api.postRankedSegment(runId, { offset: 125, inputs: '0'.repeat(125), final: false }, token);
  assert.equal(matchesRankedCheckpoint(reloaded, await api.getRankedSegments(runId, token)), false);
  assert.deepEqual(loadPendingRanked(store, 'public-a'), reloaded);
});

test('the last full block is marked final when death lands exactly on a multiple of 125', async () => {
  const { db, sql } = await fixture('campaign');
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  config.seed = 38;
  config.levels.tank = 2;
  sql.prepare('UPDATE runs SET seed = ?, config_json = ?').run(config.seed, JSON.stringify(config));
  const game = createGame(config.seed, config.levels, config.relics, config);
  const store = storage(), api = client(db), owner = { record: initial(config), ended: false };
  savePendingRanked(store, owner.record);
  let frames = 0, last;
  while (!game.over && frames < 5000) {
    owner.record = appendSegmentedInput(store, owner.record, 2);
    stepRanked(game, { right: true });
    owner.ended = game.over;
    frames++;
    if (owner.record.inputs.length === RANKED_BLOCK_FRAMES) {
      await syncRankedSegment({
        storage: store, owner, current: () => true,
        post: segment => { last = segment; return api.postRankedSegment(runId, segment, token); },
        get: () => api.getRankedSegments(runId, token),
      });
    }
  }
  assert.equal(frames, 1625);
  assert.equal(last.inputs.length, 125);
  assert.equal(last.final, true);
  assert.equal(owner.record.result.outcome.frames, frames);
});

test('real descent beyond 18000 frames commits bounded blocks and an authoritative final result', async () => {
  const { db, sql } = await fixture('campaign');
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  config.seed = 22;
  config.round = 100;
  config.open = true;
  config.levels = Object.fromEntries(Object.keys(UPGRADES).map(key => [key, 500]));
  sql.prepare('UPDATE runs SET seed = ?, config_json = ?').run(config.seed, JSON.stringify(config));
  const state = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json);
  Object.assign(state, { round: config.round, open: true, levels: config.levels });
  sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify(state));
  const game = createGame(config.seed, config.levels, config.relics, config);
  const store = storage(), api = client(db), owner = { record: initial(config), ended: false };
  savePendingRanked(store, owner.record);
  let frames = 0;
  while (!game.over && frames < 100_000) {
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
    const mask = Number(input.left) | (Number(input.right) << 1);
    owner.record = appendSegmentedInput(store, owner.record, mask);
    stepRanked(game, input);
    frames++;
    owner.ended = game.over;
    if (owner.record.inputs.length >= RANKED_BLOCK_FRAMES || owner.ended) await exchange(store, owner, api);
  }
  assert.ok(game.over);
  assert.ok(frames > 18_000);
  assert.equal(owner.record.cursor, frames);
  assert.equal(owner.record.result.outcome.frames, frames);
  assert.equal(owner.record.result.outcome.depth, game.depth);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 1);
});
