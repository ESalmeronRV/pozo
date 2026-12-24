import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGame, step, UPGRADES } from '../src/game.js';

test('colisiones y grupos de enemigos conservan el estado anterior en los bordes', () => {
  const hash = createHash('sha256');
  for (let i = 0; i < 2000; i++) {
    const levels = Object.fromEntries(Object.keys(UPGRADES).map(id => [id, i % 8]));
    const game = createGame(i, levels, [], { open: true, gifts: i % 2 ? ['breaker'] : [] });
    game.x = 40 + (i % 7) * 40 + [-10, 0, 10][i % 3];
    game.y = 400 + [0, 11, 26, 39][i % 4];
    game.vy = i % 2 ? 100 : -100;
    game.grounded = false;
    game.nextRow = 1000;
    game.rows = new Map([
      [10, Array.from({ length: 9 }, (_, j) => (i >> j) & 1 ? { ore: false } : null)],
      [11, Array.from({ length: 9 }, (_, j) => (i >> (j + 2)) & 1 ? { ore: false } : null)],
    ]);
    game.enemies = Array.from({ length: 4 }, (_, j) => ({
      x: game.x + [0, 22, -22, 100][j], y: game.y + [14, 14, -14, 0][j],
      flies: true, speed: 0, dir: 1, armor: Boolean((i >> j) & 1), stun: (i >> j) & 2 ? 1 : 0,
    }));
    const mask = i % 8;
    step(game, { left: Boolean(mask & 1), right: Boolean(mask & 2), jet: Boolean(mask & 4) });
    hash.update(JSON.stringify({ ...game, rows: [...game.rows] }));
  }
  // Capturada del motor antes de optimizar (commit 729ad68).
  assert.equal(hash.digest('hex'), 'e79bbd98fba2f2b14edd24c8fa9edc6237a2063d0170956068274dc93cba53ad');
});
