import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient } from '../src/cloud.js';
import { savePendingRanked, loadPendingRanked, syncRankedSegment, rankedNoticeShouldClear, readRankedRecovery } from '../src/save.js';
import { UPGRADES, restoreSegmentedRankedGame, replayRankedSegment } from '../src/game.js';
import { parseSave, matchesRankedCheckpoint } from '../src/save.js';
import { fixture, token, runId } from './replay-block-fixture.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const sync = part('async function syncSegmentedRun(', '\nasync function finishSegmentedRun(');
const finish = part('async function finishSegmentedRun(', '\nasync function finishRankedRun(');
const resume = part('function resumeRankedForAccount(', 'async function retryRankedForAccount(');
const notice = part('function rankedLiveNotice(', '\nasync function syncSegmentedRun(');

for (const divergent of [false, true]) test(`recibos sucesivos con servidor adelantado: ${divergent ? 'con divergencia' : 'idénticos'}`, async () => {
  const { db, sql } = await fixture('campaign');
  const api = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: (url, init) => import('../worker/index.js').then(({ default: worker }) =>
      worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' })),
  });
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  for (let offset = 0; offset < 375; offset += 125) {
    await api.postRankedSegment(runId, { offset, inputs: '0'.repeat(125), final: false }, token);
  }
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  };
  const owner = { ended: false, record: {
    protocol: 2, accountId: 'public-a', runId, mode: 'campaign', day: '2026-01-01', config,
    cursor: 0, checkpoint: null, inputs: '0'.repeat(125) + (divergent ? '1' : '0').repeat(125) + '0'.repeat(125),
    inflight: { offset: 0, inputs: '0'.repeat(125), final: false }, result: null,
  } };
  savePendingRanked(storage, owner.record);
  const exchange = () => syncRankedSegment({
    storage, owner, current: () => true,
    post: segment => api.postRankedSegment(runId, segment, token),
    get: () => api.getRankedSegments(runId, token),
  });
  assert.equal(await exchange(), true);
  assert.equal(owner.record.cursor, 125);
  assert.deepEqual(loadPendingRanked(storage, 'public-a'), owner.record);
  if (divergent) {
    await assert.rejects(exchange(), { code: 'segment_conflict' });
    const saved = loadPendingRanked(storage, 'public-a');
    assert.equal(saved.cursor, 125);
    assert.equal(saved.inputs, '1'.repeat(125) + '0'.repeat(125));
    assert.equal(saved.inflight.inputs, '1'.repeat(125));
  } else {
    assert.equal(await exchange(), true);
    assert.equal(await exchange(), true);
    assert.equal(owner.record.cursor, 375);
    assert.equal(owner.record.inputs, '');
    assert.equal(owner.record.checkpoint, (await api.getRankedSegments(runId, token)).checkpoint);
  }
});

test('recarga entre recibos sigue reconciliando sin declarar conflicto prematuro', async () => {
  const { sql } = await fixture('campaign');
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const checkpoint = replayRankedSegment('campaign', config, '0'.repeat(125)).checkpoint;
  const record = {
    protocol: 2, accountId: 'public-a', runId, mode: 'campaign', day: '2026-01-01', config,
    cursor: 125, checkpoint, inputs: '0'.repeat(250), inflight: null, result: null,
  };
  let reconciliations = 0;
  const context = vm.createContext({
    API_URL: 'https://worker.example', credentialStorage: {}, UPGRADES, parseSave,
    MAX_REPLAY_FRAMES: 18000, RANKED_BLOCK_FRAMES: 125, restoreSegmentedRankedGame, matchesRankedCheckpoint, readRankedRecovery,
    campaignRunUsed: () => false, utcDayKey: () => '2026-01-02',
    cloud: {
      getCampaignState: async () => ({}),
      getRankedSegments: async () => ({ mode: 'campaign', day: record.day, offset: 375, checkpoint: 'server', outcome: null }),
    },
    preparePendingRanked: async () => ({ record, release() {} }),
    syncSegmentedRun: async () => { reconciliations++; return true; },
    currentCloudSession: () => true, createWatcher: () => ({}),
    setOnlineStatus() {}, rankedLiveNotice() {}, setRankedRetry() {}, enter() {}, refreshStart() {}, load() {},
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = { id: 'public-a' },
    onlineStartPending = false, runGeneration = 0, cloudSession = 0, cloudAccountToken = 'key',
    cloudCampaign, cloudCampaignMode, campaignRunStatus, campaignStatusCheckedDay, watcher, marking;
    ${part('async function startOnline() {', '\nconst oreUrls')}`, context);
  await vm.runInContext('startOnline(true)', context);
  assert.equal(vm.runInContext('Boolean(rankedRun.conflict)', context), false);
  assert.ok(reconciliations >= 1);
});

test('finalización reintenta un 409 transitorio tras el backoff', async () => {
  let now = 1000, attempts = 0, completed = 0;
  const record = { result: null, inputs: '0', inflight: null };
  const run = { protocol: 2, record, ended: true, accountId: 'a', session: 0, mode: 'campaign', day: '2026-01-01' };
  const context = vm.createContext({
    initialRun: run, Date: { now: () => now }, RANKED_BLOCK_FRAMES: 125,
    currentCloudSession: () => true, credentialStorage: {}, cloud: {
      getRankedSegments: async () => ({ mode: run.mode, day: run.day, offset: 1, checkpoint: null, outcome: { depth: 42 } }),
    },
    syncRankedSegment: async ({ owner }) => {
      if (++attempts === 1) throw { status: 409, code: 'state_revision_conflict' };
      owner.record = { cursor: 1, result: { outcome: { depth: 42 } } };
      return true;
    },
    rankedLiveNotice() {}, setOnlineStatus() {}, setRankedRetry() {},
    finishRankedRun: async () => { completed++; }, queueMicrotask,
  });
  vm.runInContext(`let rankedRun = initialRun, cloudAccount = { id: 'a' }, cloudSession = 0, cloudAccountToken = 'key'; ${sync} ${finish}`, context);
  await vm.runInContext('syncSegmentedRun(rankedRun)', context);
  assert.equal(Boolean(run.conflict), false);
  assert.equal(attempts, 1);
  await vm.runInContext('syncSegmentedRun(rankedRun)', context);
  assert.equal(attempts, 1);
  now += 5001;
  await vm.runInContext('syncSegmentedRun(rankedRun)', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(completed, 1);
});

test('al confirmar la sesión en juego desaparece el aviso de pausa solo si puede reanudarse', () => {
  const paragraph = {}, overlay = { hidden: true, querySelector: () => paragraph };
  const status = {}, live = {};
  let released = 0;
  const run = { protocol: 2, accountId: 'a', session: 0, awaitingCredential: true };
  const setOnlineStatus = message => { status.textContent = message; setOnlineStatus.lastMessage = message; };
  const context = vm.createContext({
    initialRun: run, $: () => overlay, releaseAll: () => { released++; },
    currentCloudSession: () => true, setOnlineStatus, setRankedRetry() {}, live, rankedNoticeShouldClear,
  });
  vm.runInContext(`let rankedRun = initialRun, cloudAccount = { id: 'a' }, cloudSession = 1,
    cloudAccountToken = 'key', game = { over: false }, onlineStartPending = false;
    ${notice} ${resume}`, context);
  vm.runInContext("rankedLiveNotice('Descenso en pausa. Confirma la misma cuenta para continuar.')", context);
  assert.equal(overlay.hidden, false);
  assert.match(status.textContent, /pausa/);
  assert.equal(live.textContent, status.textContent);
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  assert.equal(run.session, 1);
  assert.equal(run.awaitingCredential, false);
  assert.equal(overlay.hidden, true);
  assert.equal(status.textContent, '');
  assert.equal(live.textContent, '');
  assert.equal(released, 2);
  run.awaitingCredential = true;
  vm.runInContext("rankedLiveNotice('Descenso en pausa. Confirma la misma cuenta para continuar.')", context);
  setOnlineStatus('Estado más reciente');
  live.textContent = 'Otro anuncio';
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  assert.equal(status.textContent, 'Estado más reciente');
  assert.equal(live.textContent, 'Otro anuncio');
  run.awaitingCredential = true;
  run.storageBlocked = true;
  vm.runInContext("rankedLiveNotice('Descenso en pausa: no hay espacio para guardar.')", context);
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  assert.equal(overlay.hidden, false);
  assert.match(paragraph.textContent, /espacio/);
  assert.equal(status.textContent, paragraph.textContent);
  assert.equal(live.textContent, paragraph.textContent);
  run.storageBlocked = false;
  run.conflict = true;
  run.awaitingCredential = true;
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  assert.equal(overlay.hidden, false);
  assert.match(paragraph.textContent, /otra sesión/);
  assert.equal(status.textContent, paragraph.textContent);
  assert.equal(live.textContent, paragraph.textContent);
});
