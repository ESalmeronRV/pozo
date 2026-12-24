import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, oxygenDrain, cost, MINERALS, UPGRADES, TILE, WIDTH, HALF_H, ENEMY_R, COLS, ZONES, VOID } from '../src/game.js';
import { parseSave, startRun, recordRun, buy, dayKey, nextRunAt, load, update, snapshot } from '../src/save.js';

const levels = parseSave(null).levels;
const idle = {};

function onFloor(tile = { ore: false }) {
  const g = createGame(1, levels);
  g.nextRow = 1000;
  g.rows.set(5, Array.from({ length: COLS }, () => ({ ...tile })));
  g.y = 5 * TILE - HALF_H - 0.01;
  step(g, idle);
  assert.ok(g.grounded);
  return g;
}

const walker = (x, y) => ({ flies: false, x, y, speed: 0, dir: 1 });

test('la misma semilla y entrada dan la misma partida, con salida en cada piso', () => {
  const play = () => {
    const g = createGame(20261223, levels);
    const floors = new Map();
    for (let i = 0; i < 6000 && !g.over; i++) {
      step(g, { left: i % 400 < 200, right: i % 400 >= 200 });
      for (const [row, tiles] of g.rows) if (!floors.has(row)) floors.set(row, tiles.some(t => !t));
    }
    assert.ok(g.over);
    assert.ok([...floors.values()].every(Boolean));
    return [g.minerals, g.depth, g.x];
  };
  assert.deepEqual(play(), play());
});

test('caer sobre un enemigo lo vence y rebota', () => {
  const g = onFloor();
  g.y -= 80;
  g.grounded = false;
  g.enemies = [walker(g.x, 5 * TILE - ENEMY_R)];
  for (let i = 0; i < 60 && g.enemies.length; i++) step(g, idle);
  assert.equal(g.enemies.length, 0);
  assert.ok(g.vy < 0);
  assert.deepEqual(g.minerals, [1, 0, 0, 0, 0, 0, 0, 0]);
});

test('tocar un enemigo de lado quita aire una vez y no lo vence', () => {
  const g = onFloor();
  g.enemies = [walker(g.x + 15, 5 * TILE - ENEMY_R)];
  const before = g.oxygen;
  for (let i = 0; i < 10; i++) step(g, idle);
  assert.equal(g.enemies.length, 1);
  assert.ok(before - g.oxygen > 5 && before - g.oxygen < 6);
});

test('picar una veta da una unidad de su mineral y abre un hueco', () => {
  const g = onFloor({ ore: true, mineral: 2, hp: 0.1 });
  for (let i = 0; i < 10; i++) step(g, idle);
  assert.deepEqual(g.minerals, [0, 0, 1, 0, 0, 0, 0, 0]);
  assert.equal(g.rows.get(5)[Math.floor(g.x / TILE)], null);
});

test('el jetpack sube y gasta aire además del consumo normal, cada nivel menos', () => {
  const g = onFloor();
  const y = g.y, air = g.oxygen;
  for (let i = 0; i < 60; i++) step(g, { jet: true });
  assert.ok(g.y < y - 20);
  assert.ok(Math.abs(air - g.oxygen - (1 + g.stats.jet)) < 1e-9);
  assert.equal(g.stats.jet, 3);
  assert.ok(UPGRADES.jet.value(1) < 3 && UPGRADES.jet.value(100) > 0);
});

const gameWith = (extra, seed = 1) => createGame(seed, { ...levels, ...extra });

test('las botas andan más deprisa, cada nivel con menos ganancia', () => {
  const walk = boots => {
    const g = gameWith({ boots });
    const x = g.x;
    step(g, { right: true });
    return g.x - x;
  };
  assert.ok(walk(1) > walk(0) && walk(2) - walk(1) < walk(1) - walk(0));
  assert.ok(walk(1000) < 2 * walk(0));
});

test('el casco reduce el aire perdido en un choque sin anularlo', () => {
  const lost = helmet => {
    const g = gameWith({ helmet });
    g.enemies = [{ flies: true, x: g.x, y: g.y, speed: 0, dir: 1 }];
    const air = g.oxygen;
    step(g, idle);
    return air - g.oxygen;
  };
  assert.ok(lost(3) < lost(0) && lost(1000) > 1);
});

test('la cesta da a veces dos unidades, sin llegar a siempre', () => {
  const doubles = basket => Array.from({ length: 400 }, (_, seed) => {
    const g = gameWith({ basket }, seed);
    g.nextRow = 1000;
    g.rows.set(5, Array.from({ length: COLS }, () => ({ ore: true, mineral: 0, hp: 0.001 })));
    g.y = 5 * TILE - HALF_H - 0.01;
    step(g, idle);
    return g.minerals[0];
  }).filter(n => n === 2).length;
  assert.equal(doubles(0), 0);
  assert.ok(doubles(3) > 50 && doubles(1000) < 400);
});

test('la linterna empieza corta y cada nivel alarga', () => {
  assert.equal(UPGRADES.lamp.value(0), 80);
  assert.ok(UPGRADES.lamp.value(1) - UPGRADES.lamp.value(0) >= 25);
});

// Genera el pozo entero hasta `meters` y devuelve sus reliquias enterradas.
function dig(seed, found = [], meters = 700) {
  const g = createGame(seed, levels, found);
  g.y = 1;
  step(g, idle, meters / 2 * TILE);
  return [...g.rows].flatMap(([row, tiles]) => tiles.flatMap((t, col) =>
    (t?.relic === undefined ? [] : [{ id: t.relic, depth: row * 2, row, col }])));
}

test('cada zona esconde su siguiente reliquia, dentro de la zona y siempre en el mismo sitio', () => {
  const places = new Set();
  for (let seed = 0; seed < 200; seed++) {
    const relics = dig(seed);
    assert.deepEqual(relics.map(r => r.id), [0, 3, 6, 9, 12]);
    relics.forEach(({ depth }, zone) => {
      assert.ok(depth >= ZONES[zone] && depth < Math.min(ZONES[zone + 1], 600), `${seed}: zona ${zone} a ${depth} m`);
    });
    places.add(relics[4].depth);
  }
  assert.ok(places.size > 10);
  assert.deepEqual(dig(7), dig(7));
  // Encontradas: sale la siguiente; zona completa: ninguna. El resto no se mueve.
  const next = dig(7, [0, 3, 4, 5]);
  assert.deepEqual(next.map(r => r.id), [1, 6, 9, 12]);
  assert.deepEqual(next.slice(1).map(r => r.row), [2, 3, 4].map(i => dig(7)[i].row));
});

test('una reliquia se saca picando y no da mineral', () => {
  const g = onFloor({ ore: false, relic: 4, hp: 0.1 });
  for (let i = 0; i < 10; i++) step(g, idle);
  assert.deepEqual(g.relics, [4]);
  assert.ok(g.minerals.every(n => n === 0));
  assert.equal(g.rows.get(5)[Math.floor(g.x / TILE)], null);
});

test('las paredes contienen al minero', () => {
  const g = onFloor();
  for (let i = 0; i < 300; i++) step(g, { right: true });
  assert.ok(g.x < WIDTH && g.grounded);
});

test('la presión gasta más aire solo por debajo del límite del traje', () => {
  assert.equal(oxygenDrain(80, 80), 1);
  assert.equal(oxygenDrain(130, 80), 2);
});

test('tres descensos por día, también si se atrasa el reloj', () => {
  const save = parseSave(null);
  assert.ok(startRun(save, '2026-12-31'));
  assert.ok(startRun(save, '2026-12-31'));
  assert.ok(startRun(save, '2026-12-31'));
  assert.ok(!startRun(save, '2026-12-31'));
  assert.ok(!startRun(save, '2026-12-30'));
  assert.ok(startRun(save, '2027-01-01'));
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  assert.equal(dayKey(nextRunAt({ lastDay: '2026-12-31' })), '2027-01-01');
});

test('guardar varias veces durante un descenso no duplica lo recogido', () => {
  const save = parseSave('{"minerals":[10]}');
  startRun(save, '2026-12-23');
  recordRun(save, [5, 0], [5, 0], 20);
  recordRun(save, [0, 7], [5, 7], 30);
  recordRun(save, [0, 0], [5, 7], 35);
  assert.deepEqual(save.minerals.slice(0, 2), [15, 7]);
  assert.deepEqual(save.last.minerals, [5, 7]);
  assert.equal(save.best, 35);
});

test('comprar descuenta cada mineral y no permite deber ni cambiar uno por otro', () => {
  const save = parseSave('{"levels":{"pick":2}}');
  const [[iron, ironPrice], [copper, copperPrice]] = cost('pick', 2);
  save.minerals[copper] = 999;
  save.minerals[iron] = ironPrice - 1;
  assert.ok(!buy(save, 'pick'));
  assert.equal(save.minerals[copper], 999);
  save.minerals[iron]++;
  assert.ok(buy(save, 'pick'));
  assert.deepEqual([save.minerals[copper], save.minerals[iron], save.levels.pick], [999 - copperPrice, 0, 3]);
});

test('cada tier pide su mineral y el anterior, también muy por encima de los topes', () => {
  for (const id in UPGRADES) {
    const asked = level => cost(id, level).map(([mineral]) => mineral);
    assert.deepEqual([asked(0), asked(2), asked(4), asked(12), asked(100)], [[0], [1, 0], [2, 1], [6, 5], [6, 5]]);
    for (let level = 0; level < 40; level++) assert.ok(cost(id, level).every(([, n]) => Number.isInteger(n) && n > 0));
    assert.ok(cost(id, 101).every(([, n], i) => n > cost(id, 100)[i][1]));
  }
});

test('las partidas con monedas conservan niveles, récord y día, y descartan las monedas', () => {
  const save = parseSave('{"coins":500,"best":90,"lastDay":"2026-12-22","levels":{"suit":3},"last":{"depth":40,"coins":8}}');
  assert.deepEqual([save.best, save.lastDay, save.levels.suit, save.last.depth], [90, '2026-12-22', 3, 40]);
  assert.ok(!('coins' in save) && !('coins' in save.last));
  assert.ok(save.minerals.every(n => n === 0));
});

test('la primera bajada a por cobre da para comprar', () => {
  const save = parseSave(null);
  save.minerals[0] = 4;
  assert.ok(Object.keys(UPGRADES).some(id => buy(save, id)));
});

test('cada mineral aparece desde su profundidad y los anteriores siguen saliendo', () => {
  const ores = depth => Array.from({ length: 300 }, (_, seed) => {
    const g = createGame(seed, levels);
    g.nextRow = depth / 2;
    g.y = g.nextRow * TILE;
    step(g, idle, 0);
    return g.rows.get(depth / 2);
  }).flat().filter(t => t?.ore);
  MINERALS.forEach(({ from }, i) => {
    const found = new Set(ores(Math.max(10, from)).map(t => t.mineral));
    assert.deepEqual([...found].sort(), [...Array(i + 1).keys()]);
    if (i) assert.ok(ores(from - 2).every(t => t.mineral < i));
  });
  assert.ok(ores(2000).length > ores(900).length && ores(900).length > ores(500).length);
  const hp = (depth, mineral) => ores(depth).find(t => t.mineral === mineral).hp;
  assert.ok(hp(500, 1) > hp(500, 0) && hp(600, 0) > hp(500, 0));
});

test('una partida dañada no rompe el juego', () => {
  for (const raw of ['{', 'null', '[]', '7', '{"minerals":"9999999","levels":{"pick":"x"},"lastDay":9}', '{"minerals":[-5,"3",1.5,null]}', '{"lastDay":["2026-01-01"]}']) {
    const save = parseSave(raw);
    assert.deepEqual([save.minerals, save.levels.pick, save.lastDay], [[0, 0, 0, 0, 0, 0, 0, 0], 0, '']);
  }
});

test('a más profundidad, más enemigos, más rápidos, y vetas más valiosas', () => {
  const sample = row => {
    const games = Array.from({ length: 50 }, (_, seed) => {
      const g = createGame(seed, levels);
      g.nextRow = row;
      g.y = row * TILE;
      step(g, idle);
      return g;
    });
    const mean = list => list.reduce((sum, v) => sum + v, 0) / list.length;
    const enemies = games.flatMap(g => g.enemies);
    const ores = games.flatMap(g => [...g.rows.values()].flat()).filter(t => t?.ore);
    return { enemies: enemies.length, speed: mean(enemies.map(e => e.speed)), value: mean(ores.map(t => t.mineral)) };
  };
  const shallow = sample(5), deep = sample(200);
  for (const key of ['enemies', 'speed', 'value']) assert.ok(deep[key] > shallow[key], key);
});

test('un enemigo sin suelo cae al piso siguiente', () => {
  const g = onFloor();
  g.rows.get(5)[1] = null;
  g.rows.set(9, Array.from({ length: COLS }, () => ({ ore: false })));
  g.enemies = [walker(1.5 * TILE, 5 * TILE - ENEMY_R)];
  for (let i = 0; i < 60; i++) step(g, idle);
  assert.equal(g.enemies[0].y, 9 * TILE - ENEMY_R);
});

test('un fallo de lectura pasajero no borra la partida guardada', () => {
  let stored = '{"minerals":[500]}';
  let broken = true;
  globalThis.localStorage = {
    getItem(key) { if (broken) throw new Error('bloqueado'); return key === 'pozo' ? stored : null; },
    setItem(_, value) { stored = value; },
  };
  assert.equal(load().minerals[0], 0);
  broken = false;
  update(save => startRun(save, '2026-12-23'));
  assert.equal(JSON.parse(stored).minerals[0], 500);
});

// Van las últimas: dejan escrita la copia en memoria de src/save.js.
test('las reliquias se guardan sin perderse ni duplicarse, también desde dos pestañas', () => {
  let stored = '{"minerals":[2]}'; // partida anterior a las reliquias
  globalThis.localStorage = { getItem: key => key === 'pozo' ? stored : null, setItem(_, value) { stored = value; } };
  const found = relics => update(save => recordRun(save, [], [], 10, relics));
  assert.deepEqual(load().relics, []);
  found([3]);
  found([0]); // otra pestaña
  found([3]);
  assert.deepEqual(load().last.relics, [3]);
  found([]);
  assert.deepEqual(load().relics, [0, 3]);
  assert.equal(load().minerals[0], 2);
  for (const relics of ['"0"', '{"0":1}', 'null', '7']) assert.deepEqual(parseSave(`{"relics":${relics}}`).relics, []);
  assert.deepEqual(parseSave('{"relics":[14,2,2,-1,15,1.5,"3",null]}').relics, [2, 14]);
});

test('si falla el guardado manda la memoria, hasta que otra pestaña guarda', () => {
  let stored = '{"minerals":[2]}';
  globalThis.localStorage = { getItem: key => key === 'pozo' ? stored : null, setItem() { throw new Error('lleno'); } };
  const mine = () => update(save => recordRun(save, [1], [1], 10));
  mine();
  mine();
  assert.equal(load().minerals[0], 4);
  stored = '{"minerals":[50]}'; // otra pestaña
  mine();
  assert.equal(load().minerals[0], 51);
});

test('snapshot expone la partida en memoria como existente aunque no pueda persistirse', () => {
  const previous = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: () => null,
    setItem() { throw new Error('lleno'); },
  };
  try {
    update(save => recordRun(save, [1], [1], 10));
    const copy = snapshot();
    assert.equal(copy.exists, true);
    assert.equal(copy.persistent, false);
    assert.ok(copy.save.minerals[0] >= 1);
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

function inTheVoid(tile = { ore: false }) {
  const row = VOID / 2 + 5;
  const g = createGame(1, levels);
  g.nextRow = Infinity;
  g.oxygen = 40;
  g.stats.suit = 2000;
  g.rows.set(row, Array.from({ length: COLS }, () => ({ ...tile })));
  g.y = row * TILE - HALF_H - 0.01;
  return g;
}

test('en The Void las vetas dan el doble', () => {
  const g = inTheVoid({ ore: true, mineral: 6, hp: 0.001 });
  step(g, idle);
  assert.equal(g.minerals[6], 2);
});

test('en The Void hacen falta dos caídas: la primera aturde y no hiere', () => {
  const g = inTheVoid();
  g.enemies = [{ flies: true, x: g.x, y: g.y, speed: 0, dir: 1, armor: true }];
  g.y -= 60;
  const seen = [];
  for (let i = 0; i < 120 && g.enemies.length; i++) {
    step(g, idle);
    seen.push(g.invulnerable > 0);
  }
  assert.deepEqual([g.cracks, g.stomps, g.minerals[6], g.enemies.length], [1, 1, 2, 0]);
  assert.ok(!seen.includes(true));
});

test('en The Void se cruza de pared a pared; más arriba, no', () => {
  const g = inTheVoid();
  g.x = 11;
  for (let i = 0; i < 5; i++) step(g, { left: true });
  assert.ok(g.x > WIDTH / 2 && g.warps === 1);
  const mine = createGame(1, levels);
  mine.x = 11;
  for (let i = 0; i < 5; i++) step(mine, { left: true });
  assert.ok(mine.x < 20 && !mine.warps);
});
