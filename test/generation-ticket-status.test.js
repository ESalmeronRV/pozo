import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient, CloudError } from '../src/cloud.js';
import { createDaily, stepRanked } from '../src/game.js';
import {
  campaignRunUsed, loadPendingRanked, loadRankedDailyMarks, mergeCampaignRunStatus, parseSave, preparePendingRanked,
  rankedSessionMatches, rankedVerificationNotice, recordRankedDailyMark, savePendingRanked,
} from '../src/save.js';
import worker from '../worker/index.js';
import { fixture, token } from './replay-block-fixture.js';

const id = '11111111-1111-4111-8111-111111111111';
const locks = { request: async (_name, _options, action) => action({}) };
const storage = () => {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
};

test('inicio perdido y cola antigua recuperan la generación del mismo ticket', async () => {
  const { db, sql } = await fixture('campaign');
  sql.exec('DELETE FROM runs; UPDATE accounts SET progress_generation = 3');
  let loseResponse = true;
  const cloud = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async (url, init) => {
      const response = await worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' });
      if (loseResponse && new URL(url).pathname === '/api/runs') {
        loseResponse = false;
        throw new Error('respuesta perdida');
      }
      return response;
    },
  });
  const store = storage();
  const prepare = () => preparePendingRanked({
    storage: store, locks, accountId: 'public-a', mode: 'campaign', newId: () => id,
    current: () => true, segmented: true,
    start: (runId, options) => cloud.startRun('campaign', token, runId, { ...options, protocol: 2 }),
  });
  await assert.rejects(prepare());
  assert.equal(loadPendingRanked(store, 'public-a').config, null);
  let recovered = await prepare();
  assert.equal(recovered.record.generation, 3);
  assert.equal(loadPendingRanked(store, 'public-a').generation, 3);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 1);
  recovered.release();
  const old = { ...recovered.record, inputs: '01' };
  delete old.generation;
  savePendingRanked(store, old);
  recovered = await prepare();
  assert.equal(recovered.record.generation, 3);
  assert.equal(recovered.record.inputs, '01');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 1);
  recovered.release();
});

test('el reto recuperado tras perder el inicio guarda la marca verificada', async () => {
  const { db, sql } = await fixture('campaign');
  sql.exec('DELETE FROM runs; UPDATE accounts SET progress_generation = 3');
  const state = parseSave(null);
  state.round = 1;
  sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify(state));
  let loseResponse = true;
  const cloud = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async (url, init) => {
      const response = await worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' });
      if (loseResponse && new URL(url).pathname === '/api/runs') {
        loseResponse = false;
        throw new Error('respuesta perdida');
      }
      return response;
    },
  });
  cloud.progressFence = '';
  const store = storage();
  const prepare = () => preparePendingRanked({
    storage: store, locks, accountId: 'public-a', mode: 'daily', newId: () => id,
    current: () => true, segmented: true,
    start: (runId, options) => cloud.startRun('daily', token, runId, { ...options, protocol: 2 }),
  });
  await assert.rejects(prepare());
  const { record, release } = await prepare();
  assert.equal(record.generation, 3);
  const game = createDaily(record.config.seed);
  let replay = '';
  while (!game.over) { replay += '0'; stepRanked(game, {}); }
  let result;
  for (let offset = 0; offset < replay.length; offset += 125) {
    const inputs = replay.slice(offset, offset + 125);
    result = await cloud.postRankedSegment(id, { offset, inputs, final: offset + inputs.length === replay.length }, token);
  }
  assert.equal(result.classification, 'server-replayed');
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const finish = source.slice(source.indexOf('async function finishRankedRun('), source.indexOf('\nlet onlineStartPending'));
  const run = {
    session: 0, accountId: 'public-a', mode: 'daily', day: record.day, runId: id, protocol: 2,
    eligible: true, persisted: true, record,
    confirmedResult: { ...result, mode: 'daily', day: record.day },
  };
  const context = vm.createContext({
    run, cloud, credentialStorage: store, rankedSessionMatches, rankedVerificationNotice, recordRankedDailyMark,
    CloudError, setOnlineStatus() {}, setRankedRetry() {}, errorText: () => 'error',
    refreshLeaderboard: async () => {}, refreshStart() {}, load() {}, clearPendingRanked: () => true,
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = ${JSON.stringify(token)}, cloudAccount = { id: 'public-a' };
    let cloudCampaign, cloudCampaignMode, game = null, rankedRun = run;
    function currentCloudSession(session, key) { return session === cloudSession && key === cloudAccountToken; }
    ${finish}`, context);
  await vm.runInContext('finishRankedRun(rankedRun, true)', context);
  assert.equal(loadRankedDailyMarks(store, 'public-a', 3).best, result.outcome.depth);
  assert.equal(vm.runInContext('rankedRun', context), null);
  release();
});

test('el cupo lleva generación y el reinicio descarta consumos de la anterior', async () => {
  const { db, sql } = await fixture('campaign');
  const cloud = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: (url, init) => worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' }),
  });
  const previous = await cloud.getRunStatus('campaign', token);
  assert.equal(previous.generation, 0);
  sql.exec('UPDATE accounts SET progress_generation = 1');
  const next = await cloud.getRunStatus('campaign', token);
  assert.equal(next.generation, 1);
  const exhausted = { ...previous, day: next.day, attempts: 3, limit: 3, used: true };
  assert.deepEqual(mergeCampaignRunStatus(exhausted, next), next);
  assert.deepEqual(mergeCampaignRunStatus(next, exhausted), next);
  assert.deepEqual(mergeCampaignRunStatus({ ...exhausted, generation: undefined }, next), next);
  const staleSameGeneration = { ...exhausted, generation: 1, attempts: 2, used: false };
  assert.deepEqual(mergeCampaignRunStatus({ ...exhausted, generation: 1 }, staleSameGeneration), { ...exhausted, generation: 1 });
});

test('una consulta de cupo anterior al reinicio no pisa el cupo nuevo al llegar tarde', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const refresh = source.slice(source.indexOf('async function refreshCampaignStatusAtUtcChange('), source.indexOf('function resumeRankedForAccount('));
  const day = '2026-12-24';
  let resolveStatus;
  const context = vm.createContext({
    API_URL: 'https://worker.example', utcDayKey: () => day, mergeCampaignRunStatus,
    cloud: { getRunStatus: () => new Promise(resolve => { resolveStatus = resolve; }) },
    setOnlineStatus() {}, showOnlineError() {}, refreshStart() {}, load() {},
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' };
    let cloudCampaign = { generation: 0 }, cloudCampaignPending = false;
    let campaignStatusCheckedDay = '', campaignStatusRetry = null;
    let campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, attempts: 3, limit: 3, used: true };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${refresh}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  vm.runInContext(`cloudCampaign = { generation: 1 };
    campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 1, attempts: 0, limit: 3, used: false }`, context);
  resolveStatus({ mode: 'campaign', day, generation: 0, attempts: 3, limit: 3, used: true });
  await pending;
  assert.equal(vm.runInContext('campaignRunStatus.generation', context), 1);
  assert.equal(vm.runInContext('campaignRunStatus.used', context), false);
});

test('al terminar un descenso, la generación nueva desbloquea y vuelve a consultar el cupo', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const refresh = source.slice(source.indexOf('function refreshStart('), source.indexOf('\nconst challengeIcons'));
  const day = '2026-12-24', nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { firstChild: {}, classList: { toggle() {} } });
    return nodes.get(selector);
  };
  const context = vm.createContext({
    $: node, document: { querySelectorAll: () => [] }, API_URL: 'https://worker.example', DAILY_LIMIT: true,
    cloudAccount: { id: 'a' }, cloudCampaignMode: true, cloudCampaign: { generation: 1, state: { round: 1 } },
    cloud: { dailyStatus: { mode: 'daily', day, used: false }, dailyStatusGeneration: 1 },
    cloudCampaignPending: false, cloudAccountToken: 'token', onlineStartPending: false, rankedRun: null, game: null,
    credentialStorage: storage(), lateDay: '', challengeIcons: ['open', 'closed'],
    dayKey: () => day, utcDayKey: () => day, load: () => parseSave(null), parseSave,
    dailyUnlocked: () => true, canStartRankedDaily: () => true, loadRankedDailyMarks,
    campaignRunUsed, canPlay: () => true, canStartDaily: () => true,
    rankedReplayPending: () => false, shownMark: () => ({ label: 'Reto de hoy', depth: null }),
  });
  vm.runInContext(`let campaignStatusCheckedDay = '${day}';
    let campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, attempts: 3, limit: 3, used: true };
    ${refresh}\nrefreshStart(null)`, context);
  assert.equal(node('#start').disabled, false);
  assert.equal(vm.runInContext('campaignRunStatus', context), null);
  assert.equal(vm.runInContext('campaignStatusCheckedDay', context), '');
});

test('una restauración concurrente no mezcla el cupo agotado con una generación nueva', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const restore = source.slice(source.indexOf('async function restoreCampaignState('), source.indexOf('async function refreshCampaignStatusAtUtcChange('));
  const day = '2026-12-24';
  for (const statusGeneration of [0, 1]) {
    let resolveCampaign, resolveStatus;
    const cloud = {
      getCampaignState: () => new Promise(resolve => { resolveCampaign = resolve; }),
      getRunStatus: () => new Promise(resolve => { resolveStatus = resolve; }),
    };
    const context = vm.createContext({
      cloud, utcDayKey: () => day, mergeCampaignRunStatus,
      campaignRunUsed: status => status?.used === true,
      setOnlineStatus() {}, showOnlineError() {}, showMenu() {}, showAccount() {},
    });
    vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' };
      let campaignRestore = 0, cloudCampaignPending = false, cloudCampaignMode = true, game = null;
      let cloudCampaign = { generation: 0 }, campaignStatusCheckedDay = '${day}';
      let campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 0, attempts: 3, limit: 3, used: true };
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${restore}`, context);
    const pending = vm.runInContext("restoreCampaignState('token')", context);
    resolveCampaign({ generation: 1 });
    resolveStatus({ mode: 'campaign', day, generation: statusGeneration, attempts: statusGeneration ? 0 : 3, limit: 3, used: !statusGeneration });
    await pending;
    assert.equal(vm.runInContext('cloudCampaign.generation', context), 1);
    assert.equal(vm.runInContext('campaignRunStatus?.used', context), statusGeneration ? false : undefined);
    assert.equal(vm.runInContext('campaignStatusCheckedDay', context), statusGeneration ? day : '');
  }
});
