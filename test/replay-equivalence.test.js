import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDaily, createGame, stepRanked, UPGRADES } from '../src/game.js';
import { MAX_REPLAY_FRAMES, parseReplay, simulateReplay } from '../worker/core.js';

const levels = level => Object.fromEntries(Object.keys(UPGRADES).map(id => [id, level]));
// Huellas capturadas antes de la optimización; incluyen filas y estado de enemigos.
const scenarios = [
  { mode: 'daily', config: { seed: 1234 }, expected: '97afa1aa415951d832a8bdc1fbc9046eeb6d6862cbc958feb61bdf12579fd780' },
  { mode: 'campaign', config: { seed: 5678, levels: levels(10), relics: [], round: 0, open: true }, expected: 'f17d6e11ad0316e1f5977d4e3f73800bb832bf728c9825f2258c0d4bb3ce10a4' },
  { mode: 'campaign', config: { seed: 9876, levels: levels(14), relics: [0, 1, 2, 3, 4, 5], round: 2, open: true, gifts: ['lift', 'breath', 'anchor'], lift: true }, expected: '1f613e09d6d59baa3d051445b3ca933e4f3d487d691765c9a460ae332f23532f' },
  { mode: 'campaign', config: { seed: 42, levels: levels(10), relics: [], round: 0, open: false }, jet: true, expected: '4cb64944856fda443e0b3bf9e54b3efe7392cb7f1f49cb50c097f85fbf284dd8' },
];

for (const { mode, config, expected, jet } of scenarios) {
  test(`ranked replay preserves complete sampled state: ${mode} ${config.seed}`, () => {
    const game = mode === 'daily'
      ? createDaily(config.seed)
      : createGame(config.seed, config.levels, config.relics, config);
    const hash = createHash('sha256');
    let replay = '';
    while (!game.over && replay.length < 18000) {
      const mask = Math.floor(replay.length / 120) % (jet ? 8 : 4);
      replay += mask;
      stepRanked(game, { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) });
      if (replay.length % 37 === 0 || game.over) {
        hash.update(JSON.stringify({ ...game, rows: [...game.rows] }));
      }

    }
    assert.ok(game.over, 'fixture must be a complete replay');
    assert.equal(hash.digest('hex'), expected);
    assert.deepEqual(simulateReplay(mode, config, replay), {
      depth: game.depth, won: game.won, minerals: game.minerals,
      relics: game.relics, bossSlain: Boolean(game.bossDown), frames: replay.length,
    });
  });
}

test('empty collision checks reuse row lookups', () => {
  class CountingRows extends Map {
    reads = 0;
    get(key) {
      this.reads++;
      return super.get(key);
    }
  }
  const game = createGame(1, levels(0));
  game.rows = new CountingRows();
  game.nextRow = 1000;
  stepRanked(game, {});
  assert.equal(game.rows.reads, 4); // dos filas por cada uno de los dos movimientos
});

test('replay validation still rejects extra frames and invalid input', () => {
  const config = { seed: 1, levels: levels(0), round: 0 };
  const game = createGame(config.seed, config.levels);
  let replay = '';
  while (!game.over && replay.length < MAX_REPLAY_FRAMES) {
    stepRanked(game, {});
    replay += '0';
  }
  assert.ok(game.over);
  assert.doesNotThrow(() => simulateReplay('campaign', config, replay));
  assert.throws(() => simulateReplay('campaign', config, replay + '0'), /replay_after_game_over/);
  assert.throws(() => simulateReplay('campaign', config, replay.slice(0, -1)), /replay_incomplete/);
  assert.throws(() => simulateReplay('campaign', config, replay + '8'), /invalid_replay/);
  assert.equal(parseReplay('0'.repeat(MAX_REPLAY_FRAMES)).length, MAX_REPLAY_FRAMES);
  assert.throws(() => parseReplay('0'.repeat(MAX_REPLAY_FRAMES + 1)), /invalid_replay/);
  assert.throws(() => parseReplay(''), /invalid_replay/);
});
