import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, activePerks, statBonus, COLS, TILE, HALF_H, ENEMY_R, DOOR, MINERALS } from '../src/game.js';
import { parseSave, recordRun, forgeSeal, newRound, completedRounds, helmetMarks, startRun, buy, startLevel, levelCap, lostLevels, SEAL_PRICE } from '../src/save.js';

const levels = parseSave(null).levels;
const all = Array.from({ length: 15 }, (_, i) => i);
const zone = z => all.slice(z * 3, z * 3 + 3);

function onFloor(relics = [], opts, tile = { ore: false }, row = 5) {
  const g = createGame(1, levels, relics, opts);
  g.nextRow = 1000;
  g.rows.set(row, Array.from({ length: COLS }, () => ({ ...tile })));
  g.y = row * TILE - HALF_H - 0.01;
  return g;
}
const enemy = (g, dy = 0) => ({ flies: true, x: g.x, y: g.y + dy, speed: 0, dir: 1 });

test('cada ventaja pide las tres reliquias de su zona y se nota en la partida', () => {
  assert.deepEqual(activePerks([0, 1, 3, 4, 5]), [false, true, false, false, false]);
  assert.deepEqual(statBonus([0, 1]), { tank: 0, suit: 0 });
  const base = createGame(1, levels);
  assert.equal(createGame(1, levels, zone(0)).oxygen, base.oxygen + 5);
  assert.equal(createGame(1, levels, zone(4)).stats.suit, base.stats.suit + 60);
  assert.deepEqual([base.glint, createGame(1, levels, zone(3)).glint], [false, true]);
});

test('fósiles: solo el primer golpe del descenso es gratis', () => {
  const g = onFloor(zone(1));
  const lost = () => {
    g.invulnerable = 0;
    g.enemies = [enemy(g)];
    const air = g.oxygen;
    step(g, {});
    return air - g.oxygen;
  };
  assert.ok(lost() < 0.1);
  assert.ok(lost() > 5);
});

test('osario: vencer a un enemigo da el doble de aire', () => {
  const air = relics => {
    const g = onFloor(relics);
    g.y -= 40;
    g.vy = 100;
    g.oxygen = 10;
    g.enemies = [enemy(g, HALF_H + ENEMY_R - 1)];
    step(g, {});
    return g.oxygen;
  };
  assert.ok(Math.abs(air(zone(2)) - air([]) - 2) < 1e-9);
});

test('con el jefe ya vencido, la puerta espera a 1000 m junto al hueco y el pozo sigue', () => {
  for (let seed = 0; seed < 50; seed++) {
    const rows = seal => {
      const g = createGame(seed, levels, all, { seal, open: true });
      g.y = 1;
      step(g, {}, 700 * TILE);
      return g.rows;
    };
    const open = rows(false), sealed = rows(true);
    assert.ok([...open.values()].every(tiles => tiles.some(t => !t) && !tiles.some(t => t?.door)));
    assert.ok([...sealed.keys()].some(row => row > DOOR / 2), 'el sello no corta el pozo');
    assert.ok([...sealed].every(([row, tiles]) => row === DOOR / 2 || !tiles.some(t => t?.door)));
    const lair = sealed.get(DOOR / 2);
    assert.deepEqual([lair.filter(t => t?.door).length, lair.filter(t => !t).length], [4, 5]);
    // El hueco del último piso cae entero sobre el lado abierto.
    const keys = [...sealed.keys()];
    const above = keys[keys.indexOf(DOOR / 2) - 1];
    assert.ok(DOOR / 2 - above >= 3, `semilla ${seed}`);
    sealed.get(above).forEach((t, col) => assert.ok(t || !lair[col], `semilla ${seed}, columna ${col}`));
  }
});

test('al vencer al jefe con el sello, el piso se abre bajo el minero y la puerta sale al otro lado', () => {
  for (const [x, doorCols] of [[60, [5, 6, 7, 8]], [300, [0, 1, 2, 3]]]) {
    const g = createGame(1, levels, all, { seal: true });
    g.nextRow = Infinity;
    Object.assign(g, { x, y: DOOR / 2 * TILE - 200, vy: 100 });
    g.boss = { x, y: g.y + HALF_H + 4, hits: 1, state: 'drift', t: 0, dir: 1 };
    step(g, {});
    assert.ok(g.bossDown);
    const lair = g.rows.get(DOOR / 2);
    assert.deepEqual(lair.flatMap((t, col) => (t?.door ? [col] : [])), doorCols);
    for (let i = 0; i < 90; i++) step(g, {});
    assert.ok(!g.won && g.y > DOOR / 2 * TILE, 'cayendo sin tocar nada se pasa de largo');
  }
});

const atDoor = () => onFloor(all, { seal: true, open: true }, { door: true }, DOOR / 2);

test('la puerta pide quedarse quieto: caer en ella o cruzarla andando no basta', () => {
  const g = atDoor();
  for (let i = 0; i < 40; i++) step(g, {});
  assert.ok(!g.over && g.doorHold > 0);
  for (let i = 0; i < 90; i++) step(g, i % 30 < 15 ? { left: true } : { right: true });
  assert.ok(!g.over && g.doorHold === 0);
  for (let i = 0; i < 61; i++) step(g, {});
  assert.deepEqual([g.won, g.over, g.depth], [true, true, DOOR]);
});

test('tocar la puerta gana a quedarse sin aire', () => {
  const g = atDoor();
  g.oxygen = 1e-6;
  step(g, {});
  assert.deepEqual([g.won, g.over, g.depth], [true, true, DOOR]);
});

test('en el canto de la trampilla, con el centro sobre el hueco, un pie basta, a los dos lados', () => {
  // Puerta a la derecha del hueco y a la izquierda: el centro queda 5 px dentro del hueco.
  for (const [open, x] of [[col => col < 5, 5 * TILE - 5], [col => col > 3, 4 * TILE + 5]]) {
    const edge = () => {
      const g = atDoor();
      g.rows.set(DOOR / 2, Array.from({ length: COLS }, (_, col) => (open(col) ? null : { door: true })));
      g.x = x;
      return g;
    };
    const breathless = edge();
    breathless.oxygen = 1e-6;
    step(breathless, {});
    assert.ok(breathless.won, `x ${x}`);
    const still = edge();
    for (let i = 0; i < 61; i++) step(still, {});
    assert.ok(still.won, `x ${x}`);
    const walking = edge();
    for (let i = 0; i < 90; i++) step(walking, i % 2 ? { left: true } : { right: true });
    assert.ok(!walking.over && walking.doorHold === 0, `x ${x}`);
  }
});

test('al cerrar la vuelta no cuentan como perdidos los niveles de regalo', () => {
  const lost = data => lostLevels(parseSave(JSON.stringify(data)));
  assert.equal(lost({ levels: { pick: 4 } }), 4);
  assert.equal(lost({ round: 1 }), 0);
  assert.equal(lost({ round: 1, levels: { pick: 8, jet: 6 } }), 4);
});

test('forjar pide las 15 reliquias y los siete minerales, una vez por vuelta', () => {
  assert.deepEqual(SEAL_PRICE.map(([m]) => m), MINERALS.map((_, i) => i));
  const rich = relics => parseSave(JSON.stringify({ relics, minerals: MINERALS.map(() => 1000) }));
  assert.ok(!forgeSeal(rich(all.slice(1))));
  const poor = rich(all);
  poor.minerals[6] = SEAL_PRICE[6][1] - 1;
  assert.ok(!forgeSeal(poor));
  assert.equal(poor.minerals[0], 1000);
  const save = rich(all);
  assert.ok(forgeSeal(save));
  assert.ok(!forgeSeal(save));
  assert.equal(save.minerals[0], 1000 - SEAL_PRICE[0][1]);
  recordRun(save, [], [], 100); // morir no quita el sello
  assert.ok(parseSave(JSON.stringify(save)).seal);
});

test('la victoria consume el sello, guarda lo recogido y cuenta una sola vez', () => {
  const save = parseSave(JSON.stringify({ relics: all, seal: true }));
  assert.ok(recordRun(save, [3], [3], DOOR, [], { round: 0, won: true }));
  assert.ok(!recordRun(save, [1], [1], DOOR, [], { round: 0, won: true })); // otra pestaña con su propio sello
  assert.deepEqual([save.seal, save.sealed, completedRounds(save), save.minerals[0], save.best], [false, true, 1, 4, DOOR]);
  assert.ok(!forgeSeal(Object.assign(save, { minerals: MINERALS.map(() => 1000) })));
});

test('la vuelta nueva borra niveles y minerales, conserva lo demás y no admite descensos ni confirmaciones viejas', () => {
  const save = parseSave(JSON.stringify({ relics: all, sealed: true, best: 800, lastDay: '2026-12-23', minerals: [9], levels: { pick: 4 } }));
  assert.ok(newRound(save, 0, 'breath'));
  assert.ok(!newRound(save, 0, 'breaker'));
  assert.deepEqual([save.round, save.sealed, save.minerals[0], save.levels.pick], [1, false, 0, 5]);
  assert.deepEqual([save.best, save.relics.length, save.lastDay, completedRounds(save)], [800, 15, '2026-12-23', 1]);
  assert.ok(!recordRun(save, [50], [50], 900, [], { round: 0, won: true }));
  assert.deepEqual([save.minerals[0], save.sealed, save.best], [0, false, 900]);
});

test('el casco gana una raya por descenso y otra al sellar, y las conserva en la vuelta nueva', () => {
  const save = parseSave(JSON.stringify({ relics: all, seal: true }));
  startRun(save, '2026-12-23');
  assert.equal(helmetMarks(save), 1);
  recordRun(save, [], [], DOOR, [], { round: 0, won: true });
  assert.ok(newRound(save, 0, 'breath'));
  assert.equal(helmetMarks(parseSave(JSON.stringify(save))), 2);
});

test('la protección contra confirmaciones viejas sigue pasada la vuelta 99', () => {
  const save = parseSave(JSON.stringify({ relics: all, sealed: true, round: 99 }));
  assert.ok(newRound(save, 99, 'breath'));
  assert.equal(parseSave(JSON.stringify(save)).round, 100);
});

test('cada vuelta endurece el pozo y da más mineral', () => {
  const first = createGame(1, levels, all), second = createGame(1, levels, all, { round: 1 });
  assert.ok(second.hard > first.hard && second.yield > first.yield);
  assert.ok(createGame(1, levels, all, { round: 99 }).hard < 2 * first.hard, 'la vuelta más alta no llega al doble');
  const mined = round => {
    const g = onFloor([], { round }, { ore: true, mineral: 0, hp: 0.001 });
    for (let i = 0; i < 4; i++) {
      g.rows.set(5, Array.from({ length: COLS }, () => ({ ore: true, mineral: 0, hp: 0.001 })));
      g.y = 5 * TILE - HALF_H - 0.01;
      step(g, {});
    }
    return g.minerals[0];
  };
  assert.deepEqual([mined(0), mined(1), mined(4)], [4, 5, 8]);
});

test('cada vuelta tiene su tope y su nivel inicial, sin quitar nada a las partidas antiguas', () => {
  const rich = extra => parseSave(JSON.stringify({ relics: all, minerals: MINERALS.map(() => 1e6), ...extra }));
  for (const [round, start, cap] of [[0, 0, 15], [1, 5, 20], [2, 10, 25]]) {
    assert.deepEqual([startLevel(round), levelCap(round)], [start, cap]);
    const save = rich({ round });
    assert.equal(save.levels.pick, start);
    while (buy(save, 'pick'));
    assert.equal(save.levels.pick, cap);
    assert.ok(save.minerals[6] > 0, 'para por el tope, no por falta de mineral');
  }
  const old = rich({ sealed: true, levels: { pick: 30 } });
  assert.ok(!buy(old, 'pick'));
  assert.deepEqual([old.levels.pick, old.sealed, parseSave(JSON.stringify(old)).levels.pick], [30, true, 30]);
  assert.ok(newRound(old, 0, 'breath'));
  assert.equal(old.levels.pick, 5);
  assert.ok(rich({ seal: true, levels: { pick: 30 } }).seal);
});

test('los guardados anteriores o dañados no inventan sello ni vueltas', () => {
  for (const raw of ['{}', '{"seal":true,"sealed":true}', '{"seal":"si","round":-3}', '{"round":1.5}']) {
    const save = parseSave(raw);
    assert.deepEqual([save.seal, save.sealed, save.round], [false, false, 0]);
  }
  assert.ok(!parseSave(JSON.stringify({ relics: all, seal: true, sealed: true })).seal);
});
