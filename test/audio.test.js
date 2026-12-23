import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, step, COLS, TILE, HALF_H, ENEMY_R, doorNear } from '../src/game.js';
import { parseSave } from '../src/save.js';
import { createWatcher, SCORES, midi } from '../src/audio.js';

const levels = parseSave(null).levels;

function onFloor(tile = { ore: false }) {
  const g = createGame(1, levels);
  g.nextRow = 1000;
  g.rows.set(5, Array.from({ length: COLS }, () => ({ ...tile })));
  g.y = 5 * TILE - HALF_H - 0.01;
  step(g, {});
  return g;
}

function run(g, watcher, steps, input = {}) {
  const events = [];
  for (let i = 0; i < steps && !g.over; i++) {
    watcher.before(g);
    step(g, input);
    events.push(...watcher.after(g));
  }
  return events;
}
const count = (events, name) => events.filter(e => e.name === name).length;

test('romper una veta suena una vez, con su mineral, y picar a intervalos', () => {
  const g = onFloor({ ore: true, mineral: 3, hp: 1 });
  const events = run(g, createWatcher(), 70);
  assert.equal(count(events, 'break'), 1);
  assert.deepEqual(events.filter(e => e.name === 'ore').map(e => e.arg), [3]);
  assert.ok(count(events, 'pick') >= 5 && count(events, 'pick') <= 7);
});

test('vencer a un enemigo no suena como romper una veta', () => {
  const g = onFloor();
  g.y -= 40;
  g.vy = 100;
  g.grounded = false;
  g.enemies = [{ flies: true, x: g.x, y: g.y + HALF_H + ENEMY_R - 1, speed: 0, dir: 1 }];
  const events = run(g, createWatcher(), 2);
  assert.equal(count(events, 'stomp'), 1);
  assert.equal(count(events, 'ore'), 1);
  assert.equal(count(events, 'break'), 0);
});

test('daño, aterrizaje y jetpack suenan una vez', () => {
  const g = onFloor();
  g.enemies = [{ flies: true, x: g.x, y: g.y, speed: 0, dir: 1 }];
  assert.equal(count(run(g, createWatcher(), 30), 'hurt'), 1);

  const watcher = createWatcher();
  const h = onFloor();
  const flight = [...run(h, watcher, 20, { jet: true }), ...run(h, watcher, 120)];
  assert.deepEqual(flight.filter(e => e.name === 'jet').map(e => e.arg), [true, false]);
  assert.equal(count(flight, 'land'), 1);
});

test('el aviso de poco aire suena al cruzar el umbral y se repite sin amontonarse', () => {
  const g = onFloor();
  const watcher = createWatcher();
  g.oxygen = g.stats.tank * 0.26;
  assert.equal(count(run(g, watcher, 5), 'alarm'), 0);
  g.oxygen = g.stats.tank * 0.24;
  assert.equal(count(run(g, watcher, 170), 'alarm'), 1); // cada 3 s
  assert.equal(count(run(g, watcher, 20), 'alarm'), 1);
  g.oxygen = g.stats.tank * 0.09; // al entrar en crítico, a los 0,8 s; luego cada 1,2 s
  assert.equal(count(run(g, watcher, 48), 'alarm'), 0);
  assert.equal(count(run(g, watcher, 1), 'alarm'), 1);
  assert.equal(count(run(g, watcher, 71), 'alarm'), 0);
  assert.equal(count(run(g, watcher, 1), 'alarm'), 1);
});

test('la reliquia suena una vez al romper su casilla, y picarla se distingue', () => {
  const g = onFloor({ ore: false, relic: 4, hp: 1 });
  const events = run(g, createWatcher(), 70);
  assert.equal(count(events, 'relic'), 1);
  assert.equal(count(events, 'break'), 1);
  assert.equal(count(events, 'ore'), 0);
  assert.ok(events.filter(e => e.name === 'pick').every(e => e.arg === true));
});

test('el Devorador suena una vez al despertar, por golpe y al caer, sin ocho minerales a la vez', () => {
  const g = onFloor();
  const watcher = createWatcher();
  const top = () => Object.assign(g, { x: g.boss.x, y: g.boss.y - 36 - HALF_H, vy: 200, grounded: false });
  g.boss = { x: g.x, y: g.y, hits: 2, state: 'sleep', t: 0, dir: 1 };
  assert.equal(count(run(g, watcher, 0), 'boss'), 0);
  watcher.before(g);
  g.boss.state = 'wake';
  assert.deepEqual(watcher.after(g), [{ name: 'boss', arg: 'wake' }]);
  Object.assign(g.boss, { state: 'rest', t: 0 });
  top();
  assert.equal(count(run(g, watcher, 3), 'bossHit'), 1);
  Object.assign(g.boss, { state: 'rest', t: 0 });
  g.enemies = [];
  top();
  const end = run(g, watcher, 3);
  assert.deepEqual([count(end, 'bossDown'), count(end, 'ore')], [1, 0]);
});

test('la veta doble suena una sola vez, distinta de la sencilla', () => {
  const g = onFloor({ ore: true, mineral: 2, hp: 1 });
  g.stats.basket = 1;
  const events = run(g, createWatcher(), 70);
  assert.deepEqual(events.filter(e => e.name === 'double').map(e => e.arg), [2]);
  assert.equal(count(events, 'ore'), 0);
  assert.equal(count(events, 'break'), 1);
});

test('rondar el umbral de aire no amontona avisos', () => {
  const g = onFloor();
  const watcher = createWatcher();
  const events = [];
  for (let i = 0; i < 60; i++) {
    g.oxygen = g.stats.tank * (i % 10 < 5 ? 0.24 : 0.3);
    events.push(...run(g, watcher, 1));
  }
  assert.equal(count(events, 'alarm'), 1);
});

test('el golpe que para la ventaja suena a parada, y el siguiente a daño', () => {
  const g = onFloor();
  g.shield = true;
  g.enemies = [{ flies: true, x: g.x, y: g.y, speed: 0, dir: 1 }];
  const watcher = createWatcher();
  const first = run(g, watcher, 30);
  assert.deepEqual([count(first, 'block'), count(first, 'hurt')], [1, 0]);
  g.invulnerable = 0;
  g.enemies = [{ flies: true, x: g.x, y: g.y, speed: 0, dir: 1 }];
  const second = run(g, watcher, 2);
  assert.deepEqual([count(second, 'block'), count(second, 'hurt')], [0, 1]);
});

test('la tercera reliquia de una zona suena además a ventaja, una sola vez', () => {
  const third = run(onFloor({ ore: false, relic: 2, hp: 1 }), createWatcher([0, 1]), 70);
  assert.deepEqual([count(third, 'relic'), count(third, 'perk')], [1, 1]);
  const second = run(onFloor({ ore: false, relic: 1, hp: 1 }), createWatcher([0]), 70);
  assert.equal(count(second, 'perk'), 0);
});

test('la puerta solo se nota con el sello y sin jefe, a 80 m por arriba y por abajo', () => {
  const near = (meters, extra) => doorNear({ seal: true, open: true, y: meters / 2 * TILE, ...extra });
  assert.deepEqual([920, 960, 1000, 1040, 1100].map(m => near(m)), [0, 0.5, 1, 0.5, 0]);
  assert.equal(near(1000, { seal: false }), 0);
  assert.equal(near(1000, { open: false }), 0, 'mientras vive el Devorador no suena');
  assert.equal(near(1000, { open: false, bossDown: {} }), 1);
});

test('cruzar la puerta suena gema a gema, y soltarla solo si ya había alguna', () => {
  const g = onFloor({ ore: false, door: true });
  const watcher = createWatcher();
  g.doorHold = 0;
  assert.deepEqual(run(g, watcher, 5).filter(e => e.name === 'gem'), []);
  assert.equal(count(run(g, watcher, 1, { left: true }), 'doorCancel'), 0, 'sin gemas no hay nada que cancelar');
  const half = run(g, watcher, 30);
  assert.deepEqual(half.map(e => e.arg), [0, 1, 2]);
  const left = run(g, watcher, 5, { left: true });
  assert.equal(count(left, 'doorCancel'), 1);
  const whole = run(g, watcher, 90);
  assert.ok(g.won);
  assert.deepEqual(whole.map(e => [e.name, e.arg]), [0, 1, 2, 3, 4, 5, 6].map(i => ['gem', i]));
});

test('la puerta suena al aparecer solo si se lleva el sello', () => {
  for (const seal of [true, false]) {
    const g = onFloor();
    const watcher = createWatcher();
    g.seal = seal;
    g.boss = { x: g.x, y: g.y, hits: 1, state: 'rest', t: 0, dir: 1 };
    watcher.before(g);
    g.boss = null;
    assert.equal(count(watcher.after(g), 'doorOpen'), Number(seal));
  }
});

test('Segundo aliento suena una vez y el aviso de poco aire espera antes de volver', () => {
  const g = onFloor();
  const watcher = createWatcher();
  g.breath = true;
  g.oxygen = g.stats.tank * 0.09;
  run(g, watcher, 5);
  g.oxygen = 0.001;
  const revived = run(g, watcher, 1);
  assert.deepEqual([count(revived, 'breath'), count(revived, 'alarm')], [1, 0]);
  const after = run(g, watcher, 180);
  assert.deepEqual([count(after, 'breath'), count(after, 'alarm')], [0, 0]);
  assert.equal(count(run(g, watcher, 1), 'alarm'), 1); // a los 3 s, porque sigue faltando aire
});

test('con Rompecorazas, romper la coraza y vencer es un solo golpe', () => {
  for (const [breaker, armor, expected] of [[true, true, ['smash']], [true, false, ['stomp']], [false, true, ['crack']]]) {
    const g = onFloor();
    g.breaker = breaker;
    g.y -= 40;
    g.vy = 100;
    g.grounded = false;
    g.enemies = [{ flies: true, armor, x: g.x, y: g.y + HALF_H + ENEMY_R - 1, speed: 0, dir: 1 }];
    const events = run(g, createWatcher(), 2).filter(e => ['smash', 'stomp', 'crack'].includes(e.name));
    assert.deepEqual(events.map(e => e.name), expected);
  }
});

test('el montacargas suena una vez al empezar, y sin él no', () => {
  for (const lift of [true, false]) {
    const g = createGame(1, levels, [], { gifts: ['lift'], lift });
    assert.equal(count(run(g, createWatcher(), 30), 'lift'), Number(lift));
  }
});

test('las partituras tienen compases completos, un acorde por compás y notas válidas', () => {
  for (const [name, score] of Object.entries(SCORES)) {
    assert.equal(score.melody.length, score.chords.split(' ').length, name);
    for (const bar of score.melody) {
      assert.equal(bar.length, 8, `${name}: ${bar}`);
      for (const note of bar) if (note !== '.' && note !== '-') assert.ok(midi(note));
    }
    for (const part of ['bass', 'arp', 'drums']) assert.equal(score[part].split(' ').length, 8, `${name} ${part}`);
  }
});
