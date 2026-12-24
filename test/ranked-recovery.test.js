import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireRankedLock, clearPendingRanked, loadPendingRanked, preparePendingRanked, savePendingRanked } from '../src/save.js';
import { createGame, restoreRankedGame, stepRanked, UPGRADES } from '../src/game.js';

function storage() {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
}
const runId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const config = {
  seed: 5, levels: Object.fromEntries(Object.keys(UPGRADES).map(key => [key, 0])),
  relics: [], round: 0, gifts: [], seal: false, open: false, lift: false,
};
const pending = { runId, accountId: 'player', mode: 'campaign', day: '2026-01-01', config, replay: '000100' };

test('pending replays survive reload, remain account-scoped and clear only the matching run', () => {
  const store = storage();
  savePendingRanked(store, pending);
  assert.deepEqual(loadPendingRanked(store, 'player'), pending);
  assert.equal(loadPendingRanked(store, 'other'), null);
  assert.equal(clearPendingRanked(store, 'player', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), false);
  assert.deepEqual(loadPendingRanked(store, 'player'), pending);
  assert.equal(clearPendingRanked(store, 'player', runId), true);
  assert.equal(loadPendingRanked(store, 'player'), null);
});

test('recovery reconstructs simulation from inputs, not stored client game state', () => {
  const expected = createGame(config.seed, config.levels, config.relics, config);
  for (const digit of pending.replay) stepRanked(expected, { left: digit === '1' });
  const restored = restoreRankedGame('campaign', config, pending.replay);
  assert.equal(restored.x, expected.x);
  assert.equal(restored.y, expected.y);
  assert.equal(restored.oxygen, expected.oxygen);
  assert.throws(() => restoreRankedGame('campaign', config, '8'), /invalid_replay/);
});

test('damaged pending data is not deleted or silently replaced', () => {
  const store = storage();
  savePendingRanked(store, pending);
  assert.throws(() => savePendingRanked(store, { ...pending, replay: '8' }), /invalid_pending_replay/);
  assert.deepEqual(loadPendingRanked(store, 'player'), pending);
});

test('only one tab holds the account replay lock until it is released', async () => {
  let busy = false;
  const locks = { async request(name, options, action) {
    if (busy) return action(null);
    busy = true;
    try { return await action({ name }); } finally { busy = false; }
  } };
  const release = await acquireRankedLock(locks, 'player');
  assert.equal(await acquireRankedLock(locks, 'player'), null);
  release();
  await new Promise(resolve => setImmediate(resolve));
  const again = await acquireRankedLock(locks, 'player');
  assert.equal(typeof again, 'function');
  again();
});

test('a lost start response is retried using the persisted request id', async () => {
  const store = storage();
  const locks = { request: async (name, options, action) => action({ name }) };
  let attempts = 0;
  const start = async (id, options) => {
    assert.equal(id, runId);
    if (!attempts++) {
      assert.equal(options.resume, false);
      throw new Error('network_error');
    }
    assert.equal(options.resume, true);
    return { runId: id, mode: 'campaign', day: pending.day, config };
  };
  const args = { storage: store, locks, accountId: 'player', mode: 'campaign', newId: () => runId, start, current: () => true };
  await assert.rejects(preparePendingRanked(args), /network_error/);
  assert.equal(loadPendingRanked(store, 'player').runId, runId);
  const restored = await preparePendingRanked({ ...args, recoveryOnly: true });
  assert.deepEqual(restored.record.config, config);
  restored.release();
});

test('a definitive duplicate-attempt response clears only the unissued start', async () => {
  const store = storage();
  const locks = { request: async (name, options, action) => action({ name }) };
  await assert.rejects(preparePendingRanked({
    storage: store, locks, accountId: 'player', mode: 'campaign', newId: () => runId,
    start: async () => { throw { code: 'daily_attempt_used', status: 409 }; },
    current: () => true,
  }), { code: 'daily_attempt_used' });
  assert.equal(loadPendingRanked(store, 'player'), null);
});
