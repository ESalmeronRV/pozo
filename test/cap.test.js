import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, BOSS_R, HALF_H, HALF_W, HORIZON, TILE, WIDTH } from '../src/game.js';
import { parseSave, levelCap } from '../src/save.js';

const ids = Object.keys(parseSave(null).levels);

// Sin trucos: va al hueco más cercano del piso de debajo (no esquiva enemigos) y, en la sala,
// se aparta hasta que el Devorador descansa y entonces vuela por encima y se deja caer.
function descend(g) {
  const toward = x => (x < g.x - 3 ? { left: true } : x > g.x + 3 ? { right: true } : {});
  let arrived = 0; // aire con el que se le despierta
  for (let i = 0; i < 60 * 600 && !g.over && !g.bossDown; i++) {
    const b = g.boss, feet = g.y + HALF_H;
    let input = {};
    if (b && b.state !== 'sleep') {
      arrived ||= g.oxygen;
      if (b.state === 'rest' || b.state === 'rise') {
        const above = feet < b.y - BOSS_R - 6;
        input = { jet: !above, ...(above ? toward(b.x) : {}) };
      } else input = Math.abs(b.x - g.x) < 90 ? { [b.x > g.x ? 'left' : 'right']: true } : {};
    } else {
      const row = [...g.rows.keys()].find(r => r * TILE >= feet - 1);
      const holes = (g.rows.get(row) ?? []).flatMap((t, col) => (t ? [] : [(col + 0.5) * TILE]));
      holes.sort((a, c) => Math.abs(a - g.x) - Math.abs(c - g.x));
      if (holes.length) input = toward(Math.max(HALF_W, Math.min(WIDTH - HALF_W, holes[0])));
    }
    step(g, input);
  }
  return { arrived, won: Boolean(g.bossDown) };
}

test('en el tope de las tres primeras vueltas se llega al Devorador y se le vence', t => {
  for (const round of [0, 1, 2]) {
    const levels = Object.fromEntries(ids.map(id => [id, levelCap(round)]));
    for (const relics of [[], [...Array(15).keys()]]) {
      const game = seed => createGame(seed, levels, relics, { round, seal: relics.length > 0 });
      let wins = 0, reached = 0, air = 0, room = 0;
      for (let seed = 0; seed < 100; seed++) {
        const run = descend(game(seed));
        if (run.won) wins++;
        if (run.arrived) reached++;
        air += run.arrived;
        const g = game(seed); // solo el combate, entrando en la sala con el depósito lleno
        g.nextRow = HORIZON / 2 - 12;
        g.y = (g.nextRow - 2) * TILE;
        if (descend(g).won) room++;
      }
      t.diagnostic(`vuelta ${round + 1}, tope ${levelCap(round)}, ${relics.length} reliquias: desde arriba llega ${reached}/100 `
        + `(con ${(air / reached).toFixed(0)} de ${game(0).stats.tank} s) y vence ${wins}/100; solo el combate, ${room}/100`);
      assert.ok(wins > 0, `vuelta ${round + 1}: ninguna victoria`);
    }
  }
});
