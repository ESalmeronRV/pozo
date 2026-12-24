import test from 'node:test';
import assert from 'node:assert/strict';
import { createDaily, step, UPGRADES, DAILY_LEVEL, HORIZON, TILE } from '../src/game.js';
import { parseSave, dailySeed, seedFor, canPlay, canPlayDaily, canStartDaily, rankedReplayPending, startRun, startDaily, recordDaily, shownMark, helmetMarks } from '../src/save.js';

test('el reto da a todos el mismo equipo, sin nada de la partida, y el paso de 1000 m abierto', () => {
  const g = createDaily(1);
  for (const [id, { value }] of Object.entries(UPGRADES)) assert.equal(g.stats[id], value(DAILY_LEVEL), id);
  assert.deepEqual([g.round, g.seal, g.open, g.shield, g.glint, g.stompAir, g.hidden.length], [0, false, true, false, false, 2, 0]);
  g.y = 1;
  step(g, {}, (HORIZON / 2 + 20) * TILE);
  g.y = (HORIZON / 2) * TILE;
  step(g, {});
  assert.equal(g.boss, null);
  assert.ok([...g.rows.values()].every(tiles => !tiles.some(t => t?.gate || t?.door || t?.relic !== undefined)));
});

test('el pozo y sus enemigos son iguales en cualquier tamaño de pantalla', () => {
  const after = view => {
    const g = createDaily(dailySeed('2026-12-23'));
    for (let i = 0; i < 300; i++) step(g, { right: i % 100 < 50, jet: i % 60 < 10 }, view);
    return [g.x, g.y, g.oxygen, g.enemies, [...g.rows]];
  };
  assert.deepEqual(after(600), after(1500));
});

test('la semilla del reto cambia cada día y no es la del descenso normal', () => {
  assert.equal(dailySeed('2026-12-23'), dailySeed('2026-12-23'));
  assert.notEqual(dailySeed('2026-12-23'), dailySeed('2026-12-24'));
  assert.notEqual(dailySeed('2026-12-23'), seedFor('2026-12-23'));
});

test('un intento al día, aparte del descenso normal; sin límite, los que se quiera', () => {
  const save = parseSave('{"round":1}');
  assert.ok(canStartDaily(save, '2026-12-23'), 'la consulta de campaña no condiciona el reto local');
  assert.ok(!canStartDaily(save, '2026-12-23', { onlineStartPending: true }));
  assert.ok(!canStartDaily(save, '2026-12-23', { rankedRun: true }));
  assert.ok(canStartDaily(save, '2026-12-23', { rankedRun: true, rankedRunPending: true }));
  assert.ok(!canStartDaily(save, '2026-12-23', { rankedRun: true, rankedRunPending: true, gameActive: true }));
  assert.ok(!canStartDaily(save, '2026-12-23', { rankedRun: true, rankedRunPending: true, onlineStartPending: true }));
  assert.ok(!canStartDaily(save, '2026-12-23', { gameActive: true }));
  assert.ok(rankedReplayPending({ submitted: true }));
  assert.ok(rankedReplayPending({ awaitingCredential: true }));
  assert.ok(!rankedReplayPending({ submitted: false }));
  assert.ok(startDaily(save, '2026-12-23'));
  assert.ok(!startDaily(parseSave(JSON.stringify(save)), '2026-12-23'), 'se consume al empezar');
  assert.ok(!canPlayDaily(save, '2026-12-22'));
  assert.ok(!canStartDaily(save, '2026-12-23'), 'sigue respetando el intento diario consumido');
  assert.ok(canPlay(save, '2026-12-23'));
  assert.ok(startRun(save, '2026-12-23'));
  assert.ok(canPlayDaily(save, '2026-12-24'));
  assert.ok(startDaily(save, '2026-12-23', false));
});

test('el reto solo guarda sus dos marcas', () => {
  const save = parseSave(JSON.stringify({ best: 50, runs: 3, minerals: [4], lastDay: '2026-12-20', round: 1 }));
  const rest = ({ daily, ...other }) => structuredClone(other);
  const before = rest(save), marks = helmetMarks(save);
  startDaily(save, '2026-12-23');
  recordDaily(save, '2026-12-23', 400);
  recordDaily(save, '2026-12-23', 200);
  assert.deepEqual(save.daily, { day: '2026-12-23', today: 400, best: 400 });
  startDaily(save, '2026-12-24');
  assert.equal(save.daily.today, 0);
  recordDaily(save, '2026-12-23', 900); // uno de ayer que acaba hoy
  assert.deepEqual(parseSave(JSON.stringify(save)).daily, { day: '2026-12-24', today: 0, best: 900 });
  assert.deepEqual(rest(save), before);
  assert.equal(helmetMarks(save), marks);
});

test('la tarjeta no pierde la marca al pasar la medianoche ni si la fecha retrocede', () => {
  const save = parseSave(JSON.stringify({ daily: { day: '2026-12-23', today: 73, best: 90 } }));
  const mark = (today, opts) => Object.values(shownMark(save, today, opts));
  assert.deepEqual(mark('2026-12-23'), ['Reto de hoy', 73]);
  assert.deepEqual(mark('2026-12-24'), ['Reto de hoy', null]);
  assert.deepEqual(mark('2026-12-24', { late: '2026-12-23' }), ['Último reto', 73]);
  assert.deepEqual(mark('2026-12-22'), ['Último reto', 73]);
  assert.deepEqual(mark('2026-12-22', { limited: false }), ['Reto de hoy', null]);
});

test('una partida anterior al reto carga igual, y una marca dañada no entra', () => {
  const old = { minerals: [1, 2], best: 300, runs: 5, lastDay: '2026-12-22', levels: { pick: 3 } };
  const save = parseSave(JSON.stringify(old));
  assert.deepEqual([save.minerals[1], save.best, save.runs, save.lastDay, save.levels.pick], [2, 300, 5, '2026-12-22', 3]);
  assert.deepEqual(save.daily, { day: '', today: 0, best: 0 });
  assert.deepEqual(parseSave('{"daily":{"day":"ayer","today":-1,"best":"9"}}').daily, { day: '', today: 0, best: 0 });
});
