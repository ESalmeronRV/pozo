import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSave, startRun, canPlay, startDaily, recordRun, buy, newRound } from '../src/save.js';
import { WILD } from '../src/game.js';
import { RELICS } from '../src/lore.js';

test('tres intentos UTC independientes del reto, con migración conservadora', () => {
  const save = parseSave('{"lastDay":"2026-12-24"}');
  assert.equal(save.attempts, 1);
  assert.equal(startDaily(save, '2026-12-24'), false);
  assert.equal(startRun(save, '2026-12-24'), true);
  assert.equal(startRun(save, '2026-12-24'), true);
  assert.equal(canPlay(save, '2026-12-24'), false);
  assert.equal(startRun(save, '2026-12-24'), false);
  assert.equal(startRun(save, '2026-12-23'), false);
  assert.equal(startRun(save, '2026-12-25'), true);
  save.round = 1;
  assert.equal(startDaily(save, '2026-12-25'), true);
  assert.equal(startDaily(save, '2026-12-25'), false);
  assert.equal(canPlay(save, '2026-12-25'), true);
});

test('historial migra stock y sobrevive a gasto, recarga y vuelta', () => {
  const save = parseSave(JSON.stringify({ minerals: [100, 0, 0, 0, 0, 0, 0, 2], relics: RELICS.map((_, i) => i), sealed: true }));
  assert.deepEqual(save.discoveries, { minerals: [0], wild: true });
  const gained = Array(8).fill(0);
  gained[2] = 4;
  recordRun(save, gained, gained, 100);
  assert.equal(buy(save, 'pick'), true);
  assert.equal(newRound(save, 0, 'breath'), true);
  const restored = parseSave(JSON.stringify(save));
  assert.deepEqual(restored.discoveries, { minerals: [0, 2], wild: true });
  assert.equal(restored.minerals[WILD], 0);
  assert.equal(restored.minerals[2], 0);
});
