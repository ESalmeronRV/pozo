import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDaily, createGame, rankedCheckpoint, restoreRankedCheckpoint, stepRanked, UPGRADES,
  replayRankedBlock, RANKED_BLOCK_FRAMES,
} from '../src/game.js';
import { simulateReplay } from '../worker/core.js';
import { loadBenchmarkEngine } from '../scripts/benchmark-replay-engine.js';

const levels = n => Object.fromEntries(Object.keys(UPGRADES).map(id => [id, n]));

test('default replay block contains 125 frames', () => {
  assert.equal(RANKED_BLOCK_FRAMES, 125);
});

for (const [name, create] of [
  ['daily', () => createDaily(1234)],
  ['campaign', () => createGame(9876, levels(14), [0, 1, 2, 3, 4, 5], {
    round: 2, seal: true, open: true, gifts: ['lift', 'breath', 'anchor'], lift: true,
  })],
]) {
  test(`server checkpoint resumes every frame exactly: ${name}`, () => {
    const original = create();
    let restored = restoreRankedCheckpoint(rankedCheckpoint(create()));
    let sawMining = false;
    for (let frame = 0; frame < 18000 && !original.over; frame++) {
      const mask = Math.floor(frame / 73) % 8;
      const input = { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) };
      stepRanked(original, input);
      stepRanked(restored, input);
      assert.equal(rankedCheckpoint(restored), rankedCheckpoint(original), `frame ${frame}`);
      if (original.mining) {
        sawMining = true;
        const snapshot = restoreRankedCheckpoint(rankedCheckpoint(original));
        assert.ok([...snapshot.rows.values()].some(row => row.includes(snapshot.mining)));
      }
      if (frame % 113 === 0) restored = restoreRankedCheckpoint(rankedCheckpoint(restored));
    }
    assert.ok(original.over);
    assert.ok(sawMining);
  });
}

test('checkpoint rejects an unsupported simulation version', () => {
  assert.throws(() => restoreRankedCheckpoint('{"version":2}'), /invalid_checkpoint/);
});

test('checkpoint preserves non-finite numbers and negative zero', () => {
  const game = createGame(1, levels(2000));
  game.vx = -0;
  game.vy = NaN;
  game.drag = -Infinity;
  assert.equal(game.stats.pick, Infinity);
  const restored = restoreRankedCheckpoint(rankedCheckpoint(game));
  assert.equal(restored.stats.pick, Infinity);
  assert.ok(Object.is(restored.vx, -0));
  assert.ok(Number.isNaN(restored.vy));
  assert.equal(restored.drag, -Infinity);
});

test('ordinary checkpoints use the fast parser; escaped legacy number markers still restore', () => {
  const game = createGame(1, levels(0));
  const checkpoint = rankedCheckpoint(game);
  const parse = JSON.parse;
  let usedReviver;
  JSON.parse = function (text, reviver) {
    usedReviver = typeof reviver === 'function';
    return parse(text, reviver);
  };
  try {
    assert.equal(rankedCheckpoint(restoreRankedCheckpoint(checkpoint)), checkpoint);
    assert.equal(usedReviver, false);
    game.vx = -0;
    const escaped = rankedCheckpoint(game).replace('$pozoNumber', '\\u0024pozoNumber');
    assert.ok(Object.is(restoreRankedCheckpoint(escaped).vx, -0));
    assert.equal(usedReviver, true);
  } finally {
    JSON.parse = parse;
  }
});

test('bounded blocks reproduce a complete server replay and reject truncated or extended input at every size', async () => {
  const config = { seed: 812, levels: levels(0), relics: [], round: 0 };
  const game = createGame(config.seed, config.levels);
  let replay = '';
  while (!game.over) {
    const mask = Math.floor(replay.length / 50) % 4;
    replay += mask;
    stepRanked(game, { left: Boolean(mask & 1), right: Boolean(mask & 2) });
  }
  for (const size of [100, 125, 150, 200]) {
    const replayBlock = size === RANKED_BLOCK_FRAMES
      ? replayRankedBlock : (await loadBenchmarkEngine(size)).replayRankedBlock;
    const run = text => {
      let frames = 0, checkpoint = null, result;
      do {
        result = replayBlock('campaign', config, text, frames, checkpoint);
        assert.equal(result.frames - frames, Math.min(size, text.length - frames));
        frames = result.frames;
        checkpoint = result.checkpoint;
      } while (checkpoint);
      return result.outcome;
    };
    assert.deepEqual(run(replay), simulateReplay('campaign', config, replay));
    assert.throws(() => run(replay.slice(0, -1)), /replay_incomplete/);
    assert.throws(() => run(replay + '0'), /replay_after_game_over/);
    assert.throws(() => run(replay + '8'), /invalid_replay/);
  }
});

test('block verification retains the full 18,000-frame limit at every size', async () => {
  const config = { seed: 33, levels: { ...levels(0), tank: 100, suit: 100, helmet: 100 }, round: 0 };
  const replay = '0'.repeat(18000);
  for (const size of [100, 125, 150, 200]) {
    const replayBlock = size === RANKED_BLOCK_FRAMES
      ? replayRankedBlock : (await loadBenchmarkEngine(size)).replayRankedBlock;
    let checkpoint = null, offset = 0;
    while (offset + size < replay.length) {
      const block = replayBlock('campaign', config, replay, offset, checkpoint);
      checkpoint = block.checkpoint;
      offset = block.frames;
    }
    assert.equal(offset, replay.length - size);
    assert.throws(() => replayBlock('campaign', config, replay, offset, checkpoint), /replay_incomplete/);
    assert.throws(() => replayBlock('campaign', config, replay + '0'), /invalid_replay/);
  }
});
