import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, bossAwake, BOSS_HITS, BOSS_R, HALF_H, HOLE_REACH, MINERALS, HORIZON, TILE, WIDTH, WILD } from '../src/game.js';
import { parseSave, recordRun, newRound, buy, forgeSeal, SEAL_PRICE } from '../src/save.js';

const levels = Object.fromEntries(Object.keys(parseSave(null).levels).map(id => [id, 18]));
const FLOOR = HORIZON / 2 * TILE;

function arena(seed = 1, opts) {
  const g = createGame(seed, levels, [], opts);
  g.nextRow = HORIZON / 2 - 12;
  g.y = (g.nextRow - 2) * TILE;
  step(g, {});
  return g;
}

// Juega sin saber nada especial: huye, y cuando el Devorador descansa vuela por encima y se deja caer.
function fight(g) {
  g.y = FLOOR - 5 * TILE;
  for (let i = 0; i < 60 * 240 && !g.over && !g.bossDown; i++) {
    const b = g.boss, dx = b.x - g.x, feet = g.y + HALF_H;
    if (b.state === 'rest' || b.state === 'rise') {
      const above = feet < b.y - BOSS_R - 6;
      step(g, { jet: !above, left: above && dx < -4, right: above && dx > 4 });
    } else {
      const away = Math.abs(dx) < 90 ? (dx > 0 ? 'left' : 'right') : '';
      step(g, { [away]: true });
    }
  }
  return g;
}

test('sin vencer al Devorador no se pasa de 1000 m; vencido antes, el pozo sigue', () => {
  const g = arena();
  g.boss.state = 'none'; // quieto y sin tocar
  g.y = FLOOR - 60;
  for (let i = 0; i < 600; i++) step(g, { right: i % 100 < 50 });
  assert.ok(g.grounded && g.depth <= HORIZON);
  const open = arena(1, { open: true });
  assert.ok(!open.boss && [...open.rows.values()].every(tiles => tiles.some(t => !t)));
});

test('el Devorador espera dormido, despierta en su sala y cae en cinco golpes', () => {
  for (let seed = 0; seed < 10; seed++) {
    const g = arena(seed);
    assert.ok(g.boss && !bossAwake(g));
    fight(g);
    assert.ok(g.bossDown, `semilla ${seed}: quedan ${g.boss?.hits} anillos`);
    assert.ok(g.minerals.every(n => n >= 10) && g.oxygen === g.stats.tank || g.oxygen > g.stats.tank - 0.1);
    for (let i = 0; i < 120; i++) step(g, {});
    assert.ok(g.depth > HORIZON);
  }
});

test('al Devorador solo le hace daño caerle encima', () => {
  const g = arena();
  Object.assign(g.boss, { state: 'rest', t: 0, y: FLOOR - BOSS_R });
  Object.assign(g, { x: g.boss.x - BOSS_R, y: FLOOR - HALF_H - 0.01, vy: 0 });
  const air = g.oxygen;
  step(g, {});
  assert.equal(g.boss.hits, BOSS_HITS);
  assert.ok(air - g.oxygen > 5);
});

test('en el Horizonte hay materia oscura y cada vez más por veta', () => {
  const gain = depth => {
    const g = createGame(1, levels, [], { open: true });
    g.nextRow = Infinity;
    g.y = depth / 2 * TILE - HALF_H - 0.01;
    g.rows.set(depth / 2, Array.from({ length: 9 }, () => ({ ore: true, mineral: WILD, hp: 0.001 })));
    g.stats.basket = 0;
    step(g, {});
    return g.minerals[WILD];
  };
  assert.deepEqual([900, 1100, 1600].map(gain), [2, 3, 5]);
  const wild = from => {
    const g = createGame(3, levels, [], { open: true });
    g.nextRow = from / 2;
    g.y = from / 2 * TILE;
    step(g, {}, 200 * TILE);
    return [...g.rows].filter(([row]) => row < 500 === from < 1000).flatMap(([, tiles]) => tiles).filter(t => t?.mineral === WILD).length;
  };
  assert.equal(wild(700), 0);
  assert.ok(wild(1000) > 10);
});

test('un agujero negro atrae y te suelta más abajo en un hueco libre', () => {
  for (let seed = 0; seed < 100; seed++) {
    const g = createGame(seed, levels, [], { open: true });
    g.nextRow = 600;
    g.y = 595 * TILE;
    g.holes = [{ x: g.x + HOLE_REACH / 2, y: g.y }];
    const x = g.x;
    step(g, {});
    assert.ok(g.x > x && !g.jumps);
    g.holes = [{ x: g.x, y: g.y }];
    const y = g.y;
    step(g, {});
    assert.ok(g.jumps === 1 && g.y > y + 10 * TILE);
    const tile = g.rows.get(Math.floor(g.y / TILE))?.[Math.floor(g.x / TILE)];
    assert.ok(!tile && g.x > 0 && g.x < WIDTH);
  }
});

test('la materia oscura suple lo que falta, ni más ni menos', () => {
  const save = parseSave('{"levels":{"pick":2}}');
  save.minerals = [2, 1, 0, 0, 0, 0, 0, 3]; // pide 2 de hierro y 3 de cobre
  assert.ok(buy(save, 'pick'));
  assert.deepEqual(save.minerals, [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.ok(!buy(save, 'pick'));
  const all = parseSave(JSON.stringify({ relics: [...Array(15).keys()] }));
  all.minerals[WILD] = SEAL_PRICE.reduce((sum, [, n]) => sum + n, 0);
  assert.ok(forgeSeal(all));
  assert.ok(all.minerals.every(n => n === 0) && all.minerals.length === MINERALS.length + 1);
});

test('vencer al Devorador se guarda una vez por vuelta; el trofeo no se pierde', () => {
  const save = parseSave('{"sealed":true,"relics":[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14]}');
  recordRun(save, [], [], 1000, [], { slain: true });
  recordRun(save, [], [], 1010, [], { slain: true });
  assert.deepEqual([save.open, save.slain], [true, 1]);
  assert.ok(newRound(save, 0, 'breath'));
  const next = parseSave(JSON.stringify(save));
  assert.deepEqual([next.open, next.slain], [false, 1]);
  recordRun(next, [], [], 1000, [], { round: 0, slain: true }); // descenso de la vuelta anterior
  assert.equal(next.open, false);
});
