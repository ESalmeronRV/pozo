// node scripts/benchmark-replay-blocks.js [100|125|150|200]
// CPU local del motor y checkpoints, no incluye HTTP, D1 ni CPU del Worker.
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { RANKED_BLOCK_FRAMES } from '../src/game.js';
import { loadBenchmarkEngine } from './benchmark-replay-engine.js';

const frames = process.argv[2] === undefined ? RANKED_BLOCK_FRAMES : Number(process.argv[2]);
const {
  createDaily, createGame, rankedCheckpoint, replayRankedBlock, stepRanked, UPGRADES,
} = await loadBenchmarkEngine(frames);
console.log(`candidate-block-frames=${frames} (solo en memoria)`);

const levels = n => Object.fromEntries(Object.keys(UPGRADES).map(id => [id, n]));
const scenarios = [
  { name: 'campaign', mode: 'campaign', config: { seed: 5678, levels: levels(0), relics: [], round: 0, open: true } },
  { name: 'daily', mode: 'daily', config: { seed: 1234 } },
  { name: 'advanced', mode: 'campaign', config: {
    seed: 9876, levels: levels(30), relics: Array.from({ length: 15 }, (_, i) => i),
    round: 3, open: true, gifts: ['lift', 'breath', 'anchor'], lift: true,
  } },
  { name: 'limit', mode: 'campaign', config: {
    seed: 33, levels: { ...levels(0), tank: 100, suit: 100, helmet: 100 }, relics: [], round: 0,
  }, stationary: true },
];

function measure(name, mode, config, replay, expected, initialOffset = 0, initialCheckpoint = null, singleBlock = false) {
  const samples = [];
  let blocks = 0, bytes = 0;
  const warmup = singleBlock ? 10 : 2;
  for (let pass = 0; pass < warmup + (singleBlock ? 100 : 10); pass++) {
    let offset = initialOffset, checkpoint = initialCheckpoint;
    do {
      const cpu = process.cpuUsage();
      const start = performance.now();
      let block;
      try {
        block = replayRankedBlock(mode, config, replay, offset, checkpoint);
      } catch (error) {
        // El replay artificial de 18.000 pasos se corta deliberadamente sin morir.
        if (error.message !== 'replay_incomplete' || expected !== null || singleBlock) throw error;
        block = { frames: replay.length };
      }
      const elapsed = process.cpuUsage(cpu);
      if (pass >= warmup) samples.push({
        cpu: (elapsed.user + elapsed.system) / 1000, wall: performance.now() - start,
      });
      offset = block.frames;
      checkpoint = block.checkpoint;
      if (block.outcome) assert.deepEqual(block.outcome, expected);
      if (pass === 0) { blocks++; bytes = Math.max(bytes, checkpoint?.length ?? 0); }
    } while (checkpoint && !singleBlock);
  }
  const quantile = (key, p) => {
    const sorted = samples.map(s => s[key]).sort((a, b) => a - b);
    return sorted[Math.ceil(sorted.length * p) - 1].toFixed(3);
  };
  console.log(`${name}: frames=${replay.length} blocks=${blocks} max-checkpoint-chars=${bytes} samples=${samples.length}`
    + ` CPU-ms p50=${quantile('cpu', .5)} p95=${quantile('cpu', .95)} p99=${quantile('cpu', .99)} max=${quantile('cpu', 1)}`
    + ` wall-ms p95=${quantile('wall', .95)}`);
}

for (const { name, mode, config, stationary } of scenarios) {
  const g = mode === 'daily' ? createDaily(config.seed) : createGame(config.seed, config.levels, config.relics, config);
  let replay = '';
  while (!g.over && replay.length < 18000) {
    const mask = stationary ? 0 : Math.floor(replay.length / 120) % 4;
    replay += mask;
    stepRanked(g, { left: Boolean(mask & 1), right: Boolean(mask & 2) });
  }
  console.log(`${name}: depth=${g.depth}, terminal=${g.over}`);
  const outcome = g.over ? {
    depth: g.depth, won: g.won, minerals: [...g.minerals], relics: [...g.relics],
    bossSlain: Boolean(g.bossDown), frames: replay.length,
  } : null;
  measure(name, mode, config, replay, outcome);
}

// Estados artificiales: ejercitan generación y enemigos del jefe y el Horizonte,
// pero no prueban que se alcance ese estado con una secuencia válida.
for (const [name, depth, open] of [['boss', 980, false], ['horizon', 1200, true]]) {
  const config = { seed: 99, levels: levels(100), relics: [], round: 3, open };
  const g = createGame(config.seed, config.levels, [], config);
  g.y = depth * 20;
  g.depth = depth;
  g.nextRow = Math.floor(depth / 10) * 5;
  // El offset y el checkpoint simulan un bloque intermedio del servidor.
  measure(name, 'campaign', config, '0'.repeat(18000), null, 100, rankedCheckpoint(g), true);
}
