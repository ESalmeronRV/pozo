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
  assert.equal(count(run(g, watcher, 100), 'alarm'), 1);
  assert.equal(count(run(g, watcher, 20), 'alarm'), 1);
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

test('la puerta solo se nota con el sello, en los últimos 80 m', () => {
  const at = meters => meters / 2 * TILE;
  assert.equal(doorNear({ seal: false, y: at(700) }), 0);
  assert.equal(doorNear({ seal: true, y: at(620) }), 0);
  assert.equal(doorNear({ seal: true, y: at(660) }), 0.5);
  assert.equal(doorNear({ seal: true, y: at(700) }), 1);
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
