import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGame, stepRanked, UPGRADES } from '../src/game.js';

const levels = Object.fromEntries(Object.keys(UPGRADES).map(id => [id, 0]));

test('el movimiento de enemigos conserva el estado en huecos, bordes y aturdimiento', () => {
  const hash = createHash('sha256');
  const positions = [0, 10, 28, 39, 40, 59.9, 100, 319, 350, 359];
  for (let i = 0; i < 1600; i++) {
    const game = createGame(i, levels);
    game.nextRow = 1000;
    game.rows = new Map([
      [5, Array.from({ length: 9 }, (_, col) => (i >> col) & 1 ? { ore: false } : null)],
      [6, Array.from({ length: 9 }, (_, col) => (i >> (col + 2)) & 1 ? { ore: false } : null)],
    ]);
    game.enemies = [{
      x: positions[Math.floor(i / 2) % positions.length], y: 188, flies: Boolean(i & 1),
      speed: [0, 30, 150][i % 3], dir: i & 2 ? 1 : -1,
      stun: i % 7 === 0 ? 1 / 60 : 0, armor: Boolean(i & 4),
    }];
    for (let frame = 0; frame < 5; frame++) stepRanked(game, {});
    hash.update(JSON.stringify({ ...game, rows: [...game.rows] }));
  }
  // Huella de la versión anterior a reutilizar la fila del suelo.
  assert.equal(hash.digest('hex'), 'ae3ef8f0a1e0644a2123df1ae744b4852276ff3e8090e595910d765d874d762d');
});

test('un enemigo terrestre reutiliza la consulta de su piso al comprobar el borde', () => {
  class CountingRows extends Map {
    reads = 0;
    get(key) { this.reads++; return super.get(key); }
  }
  const game = createGame(1, levels);
  game.nextRow = 1000;
  game.rows = new CountingRows([[5, Array.from({ length: 9 }, () => ({ ore: false }))]]);
  game.enemies = [{ x: 100, y: 188, flies: false, speed: 30, dir: 1 }];
  stepRanked(game, {});
  assert.equal(game.rows.reads, 5); // cuatro colisiones del minero y una consulta del suelo
  assert.equal(game.enemies[0].x, 100.5);
});
