import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { preparePendingRanked, savePendingRanked, loadPendingRanked, invalidatedByGeneration } from '../src/save.js';

test('un ticket anterior al reinicio se descarta sin crear ni reintentar otro', async () => {
  const map = new Map();
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) };
  const locks = { request: async (_key, _options, fn) => fn({}) };
  const runId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  savePendingRanked(storage, { accountId: 'a', mode: 'campaign', runId, config: null, day: '', replay: '' });
  let requests = 0;
  await assert.rejects(preparePendingRanked({
    storage, locks, accountId: 'a', mode: 'campaign', current: () => true,
    newId: () => { throw new Error('no debe crear otro'); },
    start: async id => { requests++; assert.equal(id, runId); throw { code: 'run_invalidated', status: 409 }; },
  }), { code: 'run_invalidated' });
  assert.equal(requests, 1);
  assert.equal(loadPendingRanked(storage, 'a'), null);
});

test('al invalidar un descenso activo se para y no se reenvía su resultado', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const helper = source.slice(source.indexOf('function discardInvalidatedRun('), source.indexOf('async function syncSegmentedRun('));
  const events = [];
  const ctx = vm.createContext({
    credentialStorage: {}, clearPendingRanked: (_storage, account, id) => { events.push([account, id]); return true; },
    cancelAnimationFrame() {}, releaseAll() {}, returnToMenu() {}, setRankedRetry() {},
    setOnlineStatus: text => events.push(text), restoreCampaignState: () => { events.push('refresh'); },
  });

  vm.runInContext(`let game = {}, dying, marking, raf, cloudAccount = {}, cloudAccountToken = 'key';
    let rankedRun = { accountId: 'a', runId: 'old', persisted: true, release() {} };
    ${helper}
    discardInvalidatedRun(rankedRun);`, ctx);
  assert.equal(vm.runInContext('rankedRun', ctx), null);
  assert.equal(vm.runInContext('game', ctx), null);
  assert.deepEqual(events[0], ['a', 'old']);
  assert.match(events[1], /reiniciada/);
  assert.equal(events[2], 'refresh');
});

test('solo una generación conocida y anterior permite descartar una cola tras recargar', () => {
  const map = new Map();
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) };
  const record = {
    protocol: 2, accountId: 'a', mode: 'campaign', runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    config: null, day: '', cursor: 0, checkpoint: null, inputs: '', inflight: null, result: null, generation: 4,
  };
  savePendingRanked(storage, record);
  const restored = loadPendingRanked(storage, 'a');
  assert.equal(restored.generation, 4);
  assert.equal(invalidatedByGeneration(restored, { generation: 5 }), true);
  assert.equal(invalidatedByGeneration(restored, { generation: 4 }), false);
  const { generation, ...legacy } = restored;
  assert.equal(invalidatedByGeneration(legacy, { generation: 5 }), false);
});

test('un 404 ambiguo de una cola antigua queda en pausa sin reintentos automáticos', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const finish = source.slice(source.indexOf('async function finishSegmentedRun('), source.indexOf('async function finishRankedRun('));
  let requests = 0;
  const ctx = vm.createContext({
    cloud: { getRankedSegments: async () => { requests++; throw { code: 'run_not_found', status: 404 }; } },
    discardRunFromOldGeneration: async () => false,
    currentCloudSession: () => true, setRankedRetry() {}, setOnlineStatus() {},
  });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'key', cloudAccount = { id: 'a' };
    let rankedRun = { session: 1, accountId: 'a', runId: 'old', record: { result: {} } };
    ${finish}`, ctx);
  await vm.runInContext('finishSegmentedRun(rankedRun)', ctx);
  await vm.runInContext('finishSegmentedRun(rankedRun)', ctx);
  assert.equal(requests, 1);
  assert.equal(vm.runInContext('rankedRun.conflict', ctx), true);
});
