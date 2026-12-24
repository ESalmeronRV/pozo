import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient, CloudError } from '../src/cloud.js';
import * as save from '../src/save.js';
import { UPGRADES, STOCK } from '../src/game.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const config = {
  seed: 5, levels: Object.fromEntries(Object.keys(UPGRADES).map(key => [key, 0])),
  relics: [], round: 0, gifts: [], seal: false, open: false, lift: false,
};
const base = {
  protocol: 2, accountId: 'a', runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  mode: 'campaign', day: '2026-01-01', config, cursor: 0, checkpoint: null,
  inputs: '0', inflight: null, result: null,
};
const defer = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function harness(record, cloud, finishRankedRun = () => {}) {
  const data = new Map(), handlers = {};
  const buttons = {
    '#ranked-retry': { hidden: true, addEventListener: (_event, handler) => { handlers.retry = handler; } },
    '#ranked-export': { hidden: true },
  };
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  save.savePendingRanked(storage, record);
  let entered = 0;
  const context = vm.createContext({
    API_URL: 'https://worker.example', credentialStorage: storage, cloud, CloudError, UPGRADES,
    parseSave: save.parseSave, loadPendingRanked: save.loadPendingRanked,
    matchesRankedCheckpoint: save.matchesRankedCheckpoint,
    rankedRecoveryReadInterrupted: save.rankedRecoveryReadInterrupted,
    readRankedRecovery: save.readRankedRecovery,
    MAX_REPLAY_FRAMES: 18000, RANKED_BLOCK_FRAMES: 125,
    preparePendingRanked: async () => ({ record: save.loadPendingRanked(storage, 'a'), release() {} }),
    restoreSegmentedRankedGame: () => ({ over: false }), createWatcher: () => ({}),
    currentCloudSession: () => true, campaignRunUsed: () => false, utcDayKey: () => '2026-01-02',
    campaignStartPolicy: () => 'error', errorText: () => 'Sin conexión',
    $: selector => buttons[selector], setOnlineStatus() {}, rankedLiveNotice() {},
    enter: () => { entered++; }, refreshStart() {}, load() {}, finishRankedRun,
    syncSegmentedRun: async () => {},
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = { id: 'a' },
    onlineStartPending = false, runGeneration = 0, cloudSession = 0, cloudAccountToken = 'key',
    cloudCampaign, cloudCampaignMode, campaignRunStatus, campaignStatusCheckedDay, watcher, marking;
    ${part('const setRankedRetry =', '\nconst errorText')}
    ${part('async function startOnline() {', '\nconst oreUrls')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount(')}
    ${part("$('#ranked-retry')?.addEventListener", "$('#ranked-pause-menu')?.addEventListener")}`, context);
  return { context, buttons, handlers, storage, get entered() { return entered; } };
}

for (const conflict of [false, true]) {
  test(`recarga activa conserva copia al pulsar Reintentar durante la lectura${conflict ? ', incluso ante conflicto' : ''}`, async () => {
    const status = defer();
    let reads = 0;
    const h = harness(base, {
      getCampaignState: async () => ({}),
      getRankedSegments: () => { reads++; return status.promise; },
    });
    vm.runInContext('resumeRankedForAccount(cloudAccount)', h.context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
    assert.equal(h.entered, 0);
    assert.equal(h.buttons['#ranked-export'].hidden, false);
    await h.handlers.retry();
    assert.equal(h.buttons['#ranked-export'].hidden, false);
    assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), base);
    status.resolve({ mode: conflict ? 'daily' : base.mode, day: base.day, offset: 0, checkpoint: null, outcome: null });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.entered, 1);
    assert.equal(h.buttons['#ranked-export'].hidden, !conflict);
    assert.equal(vm.runInContext('Boolean(rankedRun.conflict)', h.context), conflict);
    assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), base);
  });
}

test('recarga de pendiente final ofrece copia durante la lectura y la verificación', async () => {
  const campaign = defer(), verification = defer();
  const record = { ...base, cursor: 1, inputs: '', result: { outcome: { depth: 1 } } };
  const h = harness(record, { getCampaignState: () => campaign.promise }, () => verification.promise);
  vm.runInContext('resumeRankedForAccount(cloudAccount)', h.context);
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  campaign.resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  assert.equal(vm.runInContext('rankedRun.ended', h.context), true);
  vm.runInContext('resumeRankedForAccount(cloudAccount)', h.context);
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), record);
  verification.resolve();
});

test('recuperación directa muestra copia del final antes de recibir campaña', async () => {
  const campaign = defer();
  const record = { ...base, cursor: 1, inputs: '', result: { outcome: { depth: 1 } } };
  const h = harness(record, { getCampaignState: () => campaign.promise });
  const started = vm.runInContext('startOnline(true)', h.context);
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), record);
  campaign.resolve({});
  await started;
});

test('recarga activa con lectura HTTP 503 interrumpida conserva el pendiente y permite reintentar', async () => {
  let reads = 0;
  const api = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async () => ++reads <= 2
      ? { ok: false, status: 503, text: async () => { throw new TypeError('terminated'); } }
      : new Response(JSON.stringify({ mode: 'campaign', day: base.day, offset: 0, checkpoint: null, outcome: null })),
  });
  api.getCampaignState = async () => ({});
  const h = harness(base, api);
  await vm.runInContext('startOnline(true)', h.context);
  assert.equal(h.entered, 0);
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  assert.equal(vm.runInContext('rankedRun', h.context), null);
  assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), base);
  await vm.runInContext('startOnline(true)', h.context);
  assert.equal(reads, 3);
  assert.equal(h.entered, 1);
  assert.equal(vm.runInContext('Boolean(rankedRun.conflict)', h.context), false);
  assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), base);
});

test('recarga activa reintenta automáticamente una lectura 503 interrumpida', async () => {
  let reads = 0;
  const api = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async () => ++reads === 1
      ? { ok: false, status: 503, text: async () => { throw new TypeError('terminated'); } }
      : new Response(JSON.stringify({ mode: 'campaign', day: base.day, offset: 0, checkpoint: null, outcome: null })),
  });
  api.getCampaignState = async () => ({});
  const h = harness(base, api);
  await vm.runInContext('startOnline(true)', h.context);
  assert.equal(reads, 2);
  assert.equal(h.entered, 1);
  assert.equal(vm.runInContext('Boolean(rankedRun.conflict)', h.context), false);
  assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), base);
});

test('una respuesta de recuperación inválida no se confunde con un error transitorio 503', async () => {
  const api = new CloudClient({
    baseUrl: 'https://worker.example', fetchImpl: async () => new Response('{}'),
  });
  api.getCampaignState = async () => ({});
  const h = harness(base, api);
  await vm.runInContext('startOnline(true)', h.context);
  assert.equal(h.entered, 1);
  assert.equal(vm.runInContext('rankedRun.conflict', h.context), true);
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), base);
  assert.equal(save.rankedRecoveryReadInterrupted(new CloudError('invalid_response', {
    status: 503, cause: new SyntaxError('invalid JSON'),
  })), false);
  assert.equal(save.rankedRecoveryReadInterrupted(new CloudError('invalid_response', {
    status: 401, cause: new TypeError('terminated'),
  })), false);
});

test('la copia del final recuperado se oculta solo después de confirmar y borrar el pendiente', async () => {
  const status = defer(), leaderboard = defer();
  const outcome = { depth: 1, won: false, minerals: [], relics: [], bossSlain: false, frames: 1 };
  const record = { ...base, cursor: 1, inputs: '', result: { outcome } };
  const h = harness(record, {
    getCampaignState: async () => ({}), getRankedSegments: () => status.promise,
  });
  Object.assign(h.context, {
    rankedSessionMatches: save.rankedSessionMatches, clearPendingRanked: save.clearPendingRanked,
    refreshLeaderboard: () => leaderboard.promise, showMenu() {},
  });
  vm.runInContext(`${part('async function finishSegmentedRun(', '\nlet onlineStartPending')}`, h.context);
  vm.runInContext('resumeRankedForAccount(cloudAccount)', h.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  status.resolve({ mode: record.mode, day: record.day, offset: 1, checkpoint: null, outcome });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), record);
  leaderboard.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(save.loadPendingRanked(h.storage, 'a'), null);
  assert.equal(h.buttons['#ranked-export'].hidden, true);
});

test('resultado final inválido del servidor no confirma ni borra la copia recargada', async () => {
  const outcome = { depth: 1, won: false, minerals: STOCK.map(() => 0), relics: [0, 0], bossSlain: false, frames: 1 };
  const record = { ...base, cursor: 1, inputs: '', result: { outcome } };
  const api = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async () => new Response(JSON.stringify({ mode: record.mode, day: record.day, offset: 1, checkpoint: null, outcome })),
  });
  api.getCampaignState = async () => ({});
  const h = harness(record, api);
  let leaderboards = 0;
  Object.assign(h.context, {
    rankedSessionMatches: save.rankedSessionMatches, clearPendingRanked: save.clearPendingRanked,
    refreshLeaderboard: async () => { leaderboards++; }, showMenu() {},
  });
  vm.runInContext(`${part('async function finishSegmentedRun(', '\nlet onlineStartPending')}`, h.context);
  await vm.runInContext('startOnline(true)', h.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(leaderboards, 0);
  assert.equal(h.buttons['#ranked-export'].hidden, false);
  assert.deepEqual(save.loadPendingRanked(h.storage, 'a'), record);
  assert.equal(vm.runInContext('rankedRun.confirmedResult', h.context), undefined);
});
