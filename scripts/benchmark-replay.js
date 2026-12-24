// Local CPU benchmark: node --cpu-prof --cpu-prof-dir=/tmp scripts/benchmark-replay.js
import { performance } from 'node:perf_hooks';
import { createDaily, createGame, stepRanked, UPGRADES } from '../src/game.js';
import { simulateReplay } from '../worker/core.js';

const levels = level => Object.fromEntries(Object.keys(UPGRADES).map(id => [id, level]));
const scenarios = [
  { name: 'campaign-short', mode: 'campaign', config: { seed: 5678, levels: levels(0), relics: [], round: 0, open: true } },
  { name: 'daily', mode: 'daily', config: { seed: 1234 } },
  { name: 'campaign-long', mode: 'campaign', config: { seed: 5678, levels: levels(15), relics: [], round: 0, open: true } },
];

for (const { name, mode, config } of scenarios) {
  const game = mode === 'daily' ? createDaily(config.seed) : createGame(config.seed, config.levels, [], { open: true });
  let replay = '';
  while (!game.over && replay.length < 18000) {
    const mask = Math.floor(replay.length / 120) % 4;
    replay += String(mask);
    stepRanked(game, { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) });
  }
  if (!game.over) throw new Error(`${name}: replay incomplete`);
  for (let i = 0; i < 30; i++) simulateReplay(mode, config, replay);
  const times = [];
  for (let i = 0; i < 100; i++) {
    const cpu = process.cpuUsage();
    const start = performance.now();
    simulateReplay(mode, config, replay);
    const elapsed = process.cpuUsage(cpu);
    times.push({ cpu: (elapsed.user + elapsed.system) / 1000, wall: performance.now() - start });
  }
  const median = key => times.map(t => t[key]).sort((a, b) => a - b)[Math.floor(times.length / 2)];
  console.log(`${name}: ${replay.length} frames, depth ${game.depth}, median CPU ${median('cpu').toFixed(2)} ms, wall ${median('wall').toFixed(2)} ms`);
}
