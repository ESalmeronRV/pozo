import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { loadBenchmarkEngine } from '../scripts/benchmark-replay-engine.js';
import { RANKED_BLOCK_FRAMES, createGame, rankedCheckpoint, stepRanked, UPGRADES } from '../src/game.js';

test('benchmark CLI defaults to the real block size and keeps explicit candidates', async () => {
  for (const [args, expected] of [[[], RANKED_BLOCK_FRAMES], [['100'], 100], [['200'], 200]]) {
    const firstLine = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['scripts/benchmark-replay-blocks.js', ...args]);
      let output = '';
      child.on('error', reject);
      child.stdout.on('data', chunk => {
        output += chunk;
        if (output.includes('\n')) child.kill();
      });
      child.on('close', () => resolve(output.split('\n')[0]));
    });
    assert.equal(firstLine, `candidate-block-frames=${expected} (solo en memoria)`);
  }
});

test('benchmark candidates are isolated and resume the same simulation', async () => {
  const config = {
    seed: 33, levels: Object.fromEntries(Object.keys(UPGRADES).map(id => [id, 10])),
    relics: [], round: 0,
  };
  const reference = createGame(config.seed, config.levels, config.relics, config);
  for (let frame = 0; frame < 100; frame++) stepRanked(reference, {});
  const checkpoint = rankedCheckpoint(reference);
  for (const frames of [100, 125, 150, 200]) {
    const candidate = await loadBenchmarkEngine(frames);
    const actual = candidate.replayRankedBlock('campaign', config, '0'.repeat(1000), 100, checkpoint);
    const expected = candidate.restoreRankedCheckpoint(checkpoint);
    for (let frame = 0; frame < frames; frame++) candidate.stepRanked(expected, {});
    assert.equal(actual.frames, 100 + frames);
    assert.equal(actual.checkpoint, candidate.rankedCheckpoint(expected));
  }
  let resumed = checkpoint;
  let offset = 100;
  for (const frames of [125, 150, 100]) {
    const candidate = await loadBenchmarkEngine(frames);
    const block = candidate.replayRankedBlock('campaign', config, '0'.repeat(1000), offset, resumed);
    for (let frame = 0; frame < frames; frame++) stepRanked(reference, {});
    offset += frames;
    resumed = block.checkpoint;
    assert.equal(block.frames, offset);
    assert.equal(resumed, rankedCheckpoint(reference));
  }
  assert.equal(RANKED_BLOCK_FRAMES, 125);
  await assert.rejects(loadBenchmarkEngine(101), /invalid_benchmark_block_size/);
});
