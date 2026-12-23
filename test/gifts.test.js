import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, createDaily, step, depthAt, GIFTS, COLS, TILE, HALF_H, ENEMY_R, HALF_W, HORIZON } from '../src/game.js';
import { parseSave, newRound, giftOffer, lostLevels } from '../src/save.js';

const levels = parseSave(null).levels;
const all = Array.from({ length: 15 }, (_, i) => i);
const gifts = Object.keys(GIFTS);
const sealed = extra => parseSave(JSON.stringify({ relics: all, sealed: true, ...extra }));

function onFloor(opts, tile = { ore: false }, row = 5) {
  const g = createGame(1, levels, all, opts);
  g.nextRow = 1000;
  g.rows.set(row, Array.from({ length: COLS }, () => ({ ...tile })));
  g.y = row * TILE - HALF_H - 0.01;
  return g;
}

test('segundo aliento: una vez por descenso devuelve el 20 % del depósito', () => {
  const g = onFloor({ gifts: ['breath'] });
  g.oxygen = 1e-6;
  step(g, {});
  assert.deepEqual([g.over, g.oxygen], [false, 0.2 * g.stats.tank]);
  g.oxygen = 1e-6;
  step(g, {});
  assert.deepEqual([g.over, g.oxygen], [true, 0]);
});

test('sobre la puerta, sin aire es victoria y el segundo aliento no se gasta', () => {
  const g = onFloor({ gifts: ['breath'], seal: true, open: true }, { door: true }, HORIZON / 2);
  g.oxygen = 1e-6;
  step(g, {});
  assert.deepEqual([g.won, g.breath], [true, true]);
});

test('rompecorazas: la coraza no salva de la primera caída', () => {
  const stomp = opts => {
    const g = onFloor(opts);
    g.y -= 40;
    g.vy = 100;
    g.enemies = [{ flies: true, x: g.x, y: g.y + HALF_H + ENEMY_R - 1, speed: 0, dir: 1, armor: true }];
    step(g, {});
    return [g.enemies.length, g.stomps];
  };
  assert.deepEqual(stomp({}), [1, 0]);
  assert.deepEqual(stomp({ gifts: ['breaker'] }), [0, 1]);
});

test('ancla: los agujeros negros no arrastran, se sigue entrando y el Devorador atrae igual', () => {
  const drift = (opts, setup) => {
    const g = onFloor(opts);
    setup(g);
    step(g, {});
    return g;
  };
  const hole = g => { g.holes = [{ x: g.x + 50, y: g.y }]; };
  assert.ok(drift({}, hole).drag > 0);
  assert.equal(drift({ gifts: ['anchor'] }, hole).drag, 0);
  assert.equal(drift({ gifts: ['anchor'] }, g => { g.holes = [{ x: g.x, y: g.y }]; }).jumps, 1);
  const boss = g => { g.boss = { x: g.x + 100, y: g.y, hits: 5, state: 'pull', t: 0, dir: 1 }; };
  assert.ok(drift({ gifts: ['anchor'] }, boss).drag > 0);
});

test('ancla: el agujero baja 60 m en vez de 30, sin quedar dentro de un piso ni dejar huecos en el pozo', () => {
  const buried = g => [-HALF_W, HALF_W].some(dx => [-HALF_H, HALF_H].some(dy =>
    g.rows.get(Math.floor((g.y + dy) / TILE))?.[Math.floor((g.x + dx) / TILE)]));
  for (const [opts, metres] of [[{}, 30], [{ gifts: ['anchor'] }, 60]]) {
    for (let seed = 0; seed < 200; seed++) {
      const g = createGame(seed, levels, all, { open: true, ...opts });
      g.y = HORIZON / 2 * TILE + 20 * TILE + seed % TILE;
      g.nextRow = HORIZON / 2 + 22;
      g.holes = [{ x: g.x, y: g.y }];
      const from = g.y;
      step(g, {}, 100); // pantalla mínima: el destino aún no estaba generado
      const fell = (g.y - from) / TILE * 2;
      assert.ok(g.jumps === 1 && fell > metres - 5 && fell < metres + 1, `semilla ${seed}: ${fell} m`);
      assert.ok(!buried(g), `semilla ${seed}: dentro de un piso`);
      assert.ok(g.nextRow * TILE >= g.y + 100);
      const rows = [...g.rows.keys()];
      assert.ok(rows.every((row, i) => !i || (row - rows[i - 1] >= 4 && row - rows[i - 1] <= 5)), `semilla ${seed}: pisos ${rows}`);
    }
  }
});

test('montacargas: solo si se tiene y se elige, a 200 m con el aire lleno', () => {
  for (const opts of [{ lift: true }, { gifts: ['lift'] }]) assert.equal(createGame(1, levels, all, opts).y, 0);
  const g = createGame(1, levels, all, { gifts: ['lift'], lift: true });
  assert.deepEqual([depthAt(g.y), g.depth, g.oxygen], [200, 200, g.stats.tank]);
  step(g, {});
  assert.ok(g.rows.size && Math.min(...g.rows.keys()) * TILE > g.y);
  for (let i = 0; i < 120; i++) step(g, {});
  assert.ok(g.grounded && depthAt(g.y) >= 200);
});

test('el reto diario no tiene dones', () => {
  const g = createDaily(1);
  assert.deepEqual([g.breath, g.breaker, g.anchor, g.y], [false, false, false, 0]);
});

test('sin don ofrecido no se reinicia, y la confirmación vieja no gasta nada', () => {
  const save = sealed();
  const offer = giftOffer(save);
  assert.equal(new Set(offer).size, 3);
  assert.deepEqual(giftOffer(parseSave(JSON.stringify({ ...save, runs: 9 }))), offer);
  const missing = gifts.find(id => !offer.includes(id));
  for (const gift of [undefined, missing, 'nada']) assert.ok(!newRound(save, 0, gift, 'pick'));
  assert.deepEqual([save.round, save.sealed, save.gifts], [0, true, []]);
  assert.ok(newRound(save, 0, offer[0]));
  assert.deepEqual([save.round, save.gifts], [1, [offer[0]]]);
  save.sealed = true;
  assert.ok(!newRound(save, 0, giftOffer(save)[0]));
  assert.deepEqual(save.gifts, [offer[0]]);
});

test('se ofrecen los que quedan y, con los cinco, se reinicia sin elegir', () => {
  const save = sealed();
  const sizes = [];
  for (let round = 0; round < 7; round++) {
    save.sealed = true;
    const offer = giftOffer(save);
    sizes.push(offer.length);
    assert.ok(offer.every(id => !save.gifts.includes(id)));
    assert.ok(newRound(save, round, offer.at(-1), 'tank'));
  }
  assert.deepEqual(sizes, [3, 3, 3, 2, 1, 0, 0]);
  assert.deepEqual(parseSave(JSON.stringify(save)).gifts, gifts);
});

test('herencia: la pieza elegida conserva su nivel en ese reinicio y en los siguientes', () => {
  const save = sealed({ round: 4, levels: { pick: 30, tank: 25 } }); // en la vuelta 4 se ofrece
  assert.ok(giftOffer(save).includes('heir'));
  assert.equal(lostLevels(save, 'pick'), lostLevels(save) - 10);
  assert.ok(!newRound(save, 4, 'heir'));
  assert.ok(!newRound(save, 4, 'heir', 'toString'));
  assert.ok(newRound(save, 4, 'heir', 'pick'));
  assert.deepEqual([save.levels.pick, save.levels.tank, save.heir], [30, 25, 'pick']);
  Object.assign(save, { sealed: true });
  save.levels.tank = 32;
  assert.ok(!newRound(save, 5, giftOffer(save)[0]), 'con Herencia hay que elegir pieza');
  assert.ok(newRound(save, 5, giftOffer(save)[0], 'tank'));
  assert.deepEqual([save.levels.pick, save.levels.tank], [30, 32]); // 30 es ya el inicial de la vuelta 6
});

test('las partidas antiguas o dañadas cargan sin dones', () => {
  const old = sealed({ round: 3, best: 900, levels: { pick: 18 } });
  assert.deepEqual([old.gifts, old.lift, old.heir, old.round, old.best, old.levels.pick], [[], false, '', 3, 900, 18]);
  assert.deepEqual(parseSave('{"gifts":["breath"]}').gifts, [], 'sin las 15 reliquias');
  assert.deepEqual(sealed({ gifts: ['x', 'lift', 'lift'], heir: 'constructor', lift: 1 }).gifts, ['lift']);
  assert.equal(sealed({ heir: 'constructor' }).heir, '');
});
