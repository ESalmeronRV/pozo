import test from 'node:test';
import assert from 'node:assert/strict';
import { MINERALS, WILD, normalizeDiscoveries, mergeDiscoveries, dailyUnlocked } from '../src/game.js';

test('el historial normalizado respeta identidad y orden, sin revelar minerales ausentes', () => {
  const history = { minerals: [6, 1, 1, 7, -1, '2', 2.5], wild: false };
  const before = structuredClone(history);
  assert.equal(MINERALS.length, 7);
  assert.equal(WILD, 7);
  assert.deepEqual(normalizeDiscoveries(history), { minerals: [1, 6], wild: false });
  assert.deepEqual(history, before);
  assert.deepEqual(normalizeDiscoveries(), { minerals: [], wild: false });
});

test('una partida antigua recupera solo el stock válido y positivo, con materia oscura aparte', () => {
  const stock = [2, 0, 3, -1, '4', 1.5, 0, 5];
  const before = [...stock];
  assert.deepEqual(normalizeDiscoveries(undefined, stock), { minerals: [0, 2], wild: true });
  assert.deepEqual(stock, before);
  assert.deepEqual(normalizeDiscoveries(null, [0, 0, 0, 0, 0, 0, 0, 1]), { minerals: [], wild: true });
  assert.deepEqual(normalizeDiscoveries({ minerals: [4], wild: false }, [1]), { minerals: [0, 4], wild: false });
  assert.deepEqual(normalizeDiscoveries({ minerals: '012', wild: 'true' }, '11111111'), { minerals: [], wild: false });
});

test('unir descubrimientos conserva lo gastado y suma solo lo recogido, sin mutar', () => {
  const old = { minerals: [5, 1], wild: true };
  const collected = normalizeDiscoveries(null, [0, 0, 4, 0, 0, 0, 0, 0]);
  const before = structuredClone([old, collected]);
  assert.deepEqual(mergeDiscoveries(old, collected), { minerals: [1, 2, 5], wild: true });
  assert.deepEqual([old, collected], before);
  assert.deepEqual(mergeDiscoveries(), { minerals: [], wild: false });
  assert.deepEqual(mergeDiscoveries(null, { minerals: [WILD], wild: false }), { minerals: [], wild: false });
});

test('el reto se desbloquea al cruzar la puerta o empezar otra vuelta', () => {
  for (const save of [undefined, {}, { round: 0, sealed: false }, { round: -1 }, { round: '1' }, { sealed: 1 }]) {
    assert.equal(dailyUnlocked(save), false);
  }
  assert.equal(dailyUnlocked({ round: 0, sealed: true }), true);
  assert.equal(dailyUnlocked({ round: 1, sealed: false }), true);
  assert.equal(dailyUnlocked({ round: 3 }), true);
});
