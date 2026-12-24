import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { UPGRADES, dailyUnlocked } from '../src/game.js';
import { CloudClient } from '../src/cloud.js';
import { campaignRunUsed, canStartRankedDaily, mergeCampaignRunStatus, parseSave, reconcileCampaignTicket } from '../src/save.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const startSource = source.slice(source.indexOf('async function startOnline() {'), source.indexOf('\nconst oreUrls'));
const refreshSource = source.slice(source.indexOf('async function refreshCampaignStatusAtUtcChange('), source.indexOf('function resumeRankedForAccount('));
const day = '2026-12-24';

function startContext(prepare, mode = 'campaign') {
  const state = parseSave(null);
  state.round = 1;
  const cloud = {
    dailyStatus: { mode: 'daily', day, generation: 0, used: false, attempts: 0, limit: 1 },
    dailyStatusGeneration: 0,
    getCampaignState: async () => ({ generation: 0, state }),
    getRankedSegments: async () => ({ mode, day, offset: 0, checkpoint: null }),
  };
  let restores = 0;
  const context = vm.createContext({
    cloud, API_URL: 'https://worker.example', utcDayKey: () => day, campaignRunUsed, canStartRankedDaily, reconcileCampaignTicket,
    dailyUnlocked, parseSave, UPGRADES, credentialStorage: {}, navigator: {}, crypto, MAX_REPLAY_FRAMES: 18000,
    preparePendingRanked: options => prepare(context, options),
    setOnlineStatus() {}, setRankedRetry() {}, showOnlineError() {}, refreshStart() {}, load: () => parseSave(null),
    restoreSegmentedRankedGame: () => ({ over: false }), matchesRankedCheckpoint: () => true,
    createWatcher: () => ({}), enter() {}, syncSegmentedRun() {}, rankedLiveNotice() {},
    restoreCampaignState: async () => { restores++; }, errorText: () => 'error',
    campaignAttemptMessage: '', CloudError: class CloudError extends Error {},
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = { id: 'a' };
    let onlineStartPending = false, runGeneration = 0, cloudSession = 0, cloudAccountToken = 'token';
    let cloudCampaign, cloudCampaignMode, campaignRunStatus = null, campaignStatusCheckedDay = '', watcher, marking;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${startSource}`, context);
  return { context, cloud, restores: () => restores };
}

test('un inicio sin cupo previo cuenta al menos el intento recién consumido', async () => {
  const state = parseSave(null);
  const config = { seed: 1, levels: state.levels, relics: [], round: 0, seal: false, open: false, gifts: [], lift: false };
  const { context } = startContext(async () => ({
    fresh: false, release() {},
    record: { protocol: 2, runId: 'id', accountId: 'a', mode: 'campaign', day, generation: 0, config,
      cursor: 0, checkpoint: null, inputs: '', inflight: null, result: null },
  }));
  await vm.runInContext('startOnline()', context);
  assert.equal(vm.runInContext('campaignRunStatus.attempts', context), 1);
  assert.equal(vm.runInContext('campaignStatusCheckedDay', context), '', 'se consulta el cupo real');
});

test('una consulta que ya incluye el nuevo ticket no lo cuenta dos veces', async () => {
  const state = parseSave(null);
  const config = { seed: 1, levels: state.levels, relics: [], round: 0, seal: false, open: false, gifts: [], lift: false };
  const { context } = startContext(async context => {
    vm.runInContext(`campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, attempts: 2, limit: 3, used: false }`, context);
    return {
      fresh: true, release() {},
      record: { protocol: 2, runId: 'id', accountId: 'a', mode: 'campaign', day, generation: 0, config,
        cursor: 0, checkpoint: null, inputs: '', inflight: null, result: null },
    };
  });
  vm.runInContext(`campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, attempts: 1, limit: 3, used: false }`, context);
  await vm.runInContext('startOnline()', context);
  assert.equal(vm.runInContext('campaignRunStatus.attempts', context), 2);
  assert.equal(vm.runInContext('campaignRunStatus.used', context), false);
  assert.equal(vm.runInContext('campaignStatusCheckedDay', context), '', 'se vuelve a consultar el cupo');
});

test('recuperar un ticket existente no incrementa otra vez el cupo confirmado', async () => {
  const state = parseSave(null);
  const config = { seed: 1, levels: state.levels, relics: [], round: 0, seal: false, open: false, gifts: [], lift: false };
  const { context } = startContext(async () => ({
    fresh: false, release() {},
    record: { protocol: 2, runId: 'id', accountId: 'a', mode: 'campaign', day, generation: 0, config,
      cursor: 0, checkpoint: null, inputs: '', inflight: null, result: null },
  }));
  vm.runInContext(`campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, attempts: 2, limit: 3, used: false }`, context);
  await vm.runInContext('startOnline()', context);
  assert.equal(vm.runInContext('campaignRunStatus.attempts', context), 2);
  assert.equal(vm.runInContext('campaignStatusCheckedDay', context), '');
});

test('la reconciliación conserva el estado de una generación posterior', () => {
  const before = { mode: 'campaign', day, generation: 0, attempts: 1, limit: 3, used: false };
  const latest = { mode: 'campaign', day, generation: 1, attempts: 0, limit: 3, used: false };
  assert.equal(reconcileCampaignTicket(before, latest, { day, generation: 0 }, true), latest);
});

test('un conflicto diario anterior al reinicio no agota el cupo de la generación nueva', async () => {
  const { context, cloud, restores } = startContext(async context => {
    vm.runInContext('cloudCampaign = { generation: 1, state: { round: 1 } }', context);
    cloud.dailyStatus = { mode: 'daily', day, generation: 1, used: false, attempts: 0, limit: 1 };
    cloud.dailyStatusGeneration = 1;
    throw { code: 'daily_attempt_used', status: 409, details: { day, generation: 0 } };
  }, 'daily');
  await vm.runInContext("startOnline(false, 'daily')", context);
  assert.equal(cloud.dailyStatus.used, false);
  assert.equal(cloud.dailyStatusGeneration, 1);
  assert.equal(restores(), 1);
});

test('un conflicto diario de la generación actual sí bloquea su cupo', async () => {
  const { context, cloud, restores } = startContext(async () => {
    throw { code: 'daily_attempt_used', status: 409, details: { day, generation: 0 } };
  }, 'daily');
  await vm.runInContext("startOnline(false, 'daily')", context);
  assert.equal(cloud.dailyStatus.used, true);
  assert.equal(cloud.dailyStatusGeneration, 0);
  assert.equal(restores(), 0);
});

test('un cupo agotado se consulta de nuevo sin recargar y detecta un reset remoto', async () => {
  let now = 0, calls = 0, resolveStatus, restores = 0;
  class Clock extends Date { static now() { return now; } }
  const cloud = { getRunStatus: () => { calls++; return new Promise(resolve => { resolveStatus = resolve; }); } };
  const context = vm.createContext({
    cloud, Date: Clock, API_URL: 'https://worker.example', utcDayKey: () => day,
    campaignRunUsed, mergeCampaignRunStatus, setOnlineStatus() {}, showOnlineError() {}, refreshStart() {}, load() {},
    restoreCampaignState: async () => { restores++; },
  });
  vm.runInContext(`let cloudAccount = { id: 'a' }, cloudAccountToken = 'token', cloudSession = 0;
    let cloudCampaign = { generation: 0 }, cloudCampaignPending = false;
    let campaignStatusCheckedDay = '${day}', campaignStatusRetry = null;
    let campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, used: true, attempts: 3, limit: 3 };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${refreshSource}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 1);
  resolveStatus({ mode: 'campaign', day, generation: 1, used: false, attempts: 0, limit: 3 });
  await pending;
  assert.equal(restores, 1);
  now += 1000;
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 1);
});

test('un sondeo agotado no aplica respuestas a otra sesión y reintenta con límite de frecuencia', async () => {
  let now = 0, calls = 0, resolveStatus, restores = 0;
  class Clock extends Date { static now() { return now; } }
  const cloud = { getRunStatus: () => { calls++; return new Promise(resolve => { resolveStatus = resolve; }); } };
  const context = vm.createContext({
    cloud, Date: Clock, API_URL: 'https://worker.example', utcDayKey: () => day,
    campaignRunUsed, mergeCampaignRunStatus, setOnlineStatus() {}, showOnlineError() {}, refreshStart() {}, load() {},
    restoreCampaignState: async () => { restores++; },
  });
  vm.runInContext(`let cloudAccount = { id: 'a' }, cloudAccountToken = 'token', cloudSession = 0;
    let cloudCampaign = { generation: 0 }, cloudCampaignPending = false;
    let campaignStatusCheckedDay = '${day}', campaignStatusRetry = null;
    let campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, used: true, attempts: 3, limit: 3 };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${refreshSource}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  vm.runInContext('cloudSession++', context);
  resolveStatus({ mode: 'campaign', day, generation: 1, used: false, attempts: 0, limit: 3 });
  await pending;
  assert.equal(restores, 0);
  const second = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 2, 'una sesión nueva no queda bloqueada por la consulta anterior');
  resolveStatus({ mode: 'campaign', day, generation: 0, used: true, attempts: 3, limit: 3 });
  await second;
  now += 1000;
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 2);
  now += 120_000;
  const third = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 3);
  resolveStatus({ mode: 'campaign', day, generation: 1, used: false, attempts: 0, limit: 3 });
  await third;
  assert.equal(restores, 1);
});

test('un sondeo sin respuesta vence, permite reintentar y descarta la respuesta tardía', async () => {
  let now = 0, calls = 0, late, firstSignal, restores = 0;
  class Clock extends Date { static now() { return now; } }
  const cloud = new CloudClient({
    baseUrl: 'https://worker.example', statusTimeoutMs: 10,
    fetchImpl: (_url, init) => {
      calls++;
      if (calls === 1) {
        firstSignal = init.signal;
        return new Promise(resolve => { late = resolve; });
      }
      return Promise.resolve(new Response(JSON.stringify({ mode: 'campaign', day, generation: 0, used: true, attempts: 3, limit: 3 })));
    },
  });
  const context = vm.createContext({
    cloud, Date: Clock, API_URL: 'https://worker.example', utcDayKey: () => day,
    campaignRunUsed, mergeCampaignRunStatus, setOnlineStatus() {}, showOnlineError() {}, refreshStart() {}, load() {},
    restoreCampaignState: async () => { restores++; },
  });
  vm.runInContext(`let cloudAccount = { id: 'a' }, cloudAccountToken = 'token', cloudSession = 0;
    let cloudCampaign = { generation: 0 }, cloudCampaignPending = false;
    let campaignStatusCheckedDay = '${day}', campaignStatusRetry = null;
    let campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, used: true, attempts: 3, limit: 3 };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${refreshSource}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  const finished = await Promise.race([pending.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 80))]);
  assert.equal(finished, true, 'la consulta no debe quedar pendiente indefinidamente');
  assert.equal(firstSignal.aborted, true);
  now += 120_001;
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 2);
  late(new Response(JSON.stringify({ mode: 'campaign', day, generation: 1, used: false, attempts: 0, limit: 3 })));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restores, 0);
});

test('la lectura del estado de campaña también vence si su cuerpo no llega', async () => {
  let signal;
  const cloud = new CloudClient({
    baseUrl: 'https://worker.example', statusTimeoutMs: 10,
    fetchImpl: async (_url, init) => {
      signal = init.signal;
      return { ok: true, status: 200, text: () => new Promise(() => {}) };
    },
  });
  const pending = cloud.getCampaignState('token');
  await assert.rejects(pending, { code: 'network_error' });
  assert.equal(signal.aborted, true);
});
