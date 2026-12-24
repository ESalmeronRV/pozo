import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient } from '../src/cloud.js';
import {
  appendSegmentedInput, canStartRankedDaily, loadPendingRanked, loadRankedDailyMarks,
  mergeDailyRunStatus, parseSave, preparePendingRanked, progressResetFence, recordRankedDailyMark,
  rankedSessionMatches, rankedVerificationNotice,
} from '../src/save.js';
import { RELICS } from '../src/lore.js';
import { dailyUnlocked } from '../src/game.js';
import worker from '../worker/index.js';
import { fixture, token } from './replay-block-fixture.js';

const day = '2026-03-14';
const id = '11111111-1111-4111-8111-111111111111';
const status = (used = false) => ({ mode: 'daily', day, used, attempts: Number(used), limit: 1 });
const storage = () => {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
};
const locks = { request: async (_name, _options, action) => action({}) };

test('el reto clasificado exige desbloqueo y estado UTC propio sin revertir el consumo', () => {
  const save = parseSave(null);
  assert.equal(canStartRankedDaily(save, status(), day), false);
  save.round = 1;
  assert.equal(canStartRankedDaily(save, status(), day), true);
  assert.equal(canStartRankedDaily(save, status(true), day), false);
  assert.equal(canStartRankedDaily(save, { ...status(), mode: 'campaign' }, day), false);
  assert.equal(canStartRankedDaily(save, status(), '2026-03-15'), false);
  assert.equal(canStartRankedDaily(save, status(), day, true), false);
  save.round = 0;
  save.relics = RELICS.map((_, index) => index);
  save.sealed = true;
  assert.equal(canStartRankedDaily(save, status(), day), true);
  assert.deepEqual(mergeDailyRunStatus(status(true), status()), status(true));
  assert.deepEqual(mergeDailyRunStatus(status(true), { ...status(), day: '2026-03-15' }), { ...status(), day: '2026-03-15' });
});

test('las marcas verificadas son idempotentes, aisladas por cuenta y generación y cercadas ante reinicio', () => {
  const data = storage();
  const mark = { accountId: 'a', generation: 0, day, depth: 100, fence: '' };
  assert.deepEqual(recordRankedDailyMark(data, mark), { day, today: 100, best: 100 });
  assert.deepEqual(recordRankedDailyMark(data, mark), { day, today: 100, best: 100 });
  recordRankedDailyMark(data, { ...mark, day: '2026-03-13', depth: 120 });
  assert.deepEqual(loadRankedDailyMarks(data, 'a', 0), { day, today: 100, best: 120 });
  assert.deepEqual(loadRankedDailyMarks(data, 'b', 0), { day: '', today: 0, best: 0 });
  assert.deepEqual(loadRankedDailyMarks(data, 'a', 1), { day: '', today: 0, best: 0 });
  data.setItem('pozo.progress.reset', JSON.stringify({
    version: 1, requestId: id, phase: 'complete', accountId: 'a', generation: 1,
  }));
  assert.throws(() => recordRankedDailyMark(data, mark), /session_changed/);
  assert.throws(() => recordRankedDailyMark(data, { ...mark, fence: progressResetFence(data) }), /session_changed/);
  assert.deepEqual(loadRankedDailyMarks(data, 'a', 1), { day: '', today: 0, best: 0 });
});

test('una consulta diaria anterior no revierte un consumo ni cambia otra generación o sesión', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const refresh = source.slice(source.indexOf('async function refreshDailyRunStatus('), source.indexOf('async function restoreCampaignState('));
  let resolveStatus;
  const cloud = { getRunStatus: () => new Promise(resolve => { resolveStatus = resolve; }) };
  const context = vm.createContext({
    cloud, API_URL: 'https://worker.example', utcDayKey: () => day, mergeDailyRunStatus,
    refreshStart() {}, load() {}, CloudError: Error,
  });
  vm.runInContext(`let cloudAccount = { id: 'a' }, cloudAccountToken = 'token', cloudSession = 1;
    let cloudCampaignMode = true, cloudCampaign = { generation: 0 }, cloudCampaignPending = false, game = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${refresh}`, context);
  let pending = vm.runInContext('refreshDailyRunStatus()', context);
  cloud.dailyStatus = status(true);
  cloud.dailyStatusGeneration = 0;
  resolveStatus(status());
  await pending;
  assert.deepEqual(cloud.dailyStatus, status(true));
  pending = vm.runInContext('refreshDailyRunStatus(true)', context);
  vm.runInContext('cloudCampaign = { generation: 1 }', context);
  resolveStatus(status());
  await pending;
  assert.equal(cloud.dailyStatusGeneration, 0);
  pending = vm.runInContext('refreshDailyRunStatus(true)', context);
  vm.runInContext('cloudSession++', context);
  resolveStatus(status());
  await pending;
  assert.equal(cloud.dailyStatusGeneration, 0);
});

test('el botón y la marca del reto online usan UTC aunque el día local sea distinto', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const refresh = source.slice(source.indexOf('function refreshStart('), source.indexOf('\nconst challengeIcons'));
  const nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { firstChild: {}, classList: { toggle() {} } });
    return nodes.get(selector);
  };
  const context = vm.createContext({
    $: node, document: { querySelectorAll: () => [] }, API_URL: 'https://worker.example', DAILY_LIMIT: true,
    cloudAccount: { id: 'a' }, cloudCampaignMode: true, cloudCampaign: { generation: 0, state: { round: 1 } },
    cloud: { dailyStatus: status(), dailyStatusGeneration: 0 }, cloudCampaignPending: false,
    cloudAccountToken: 'token', campaignRunStatus: null, onlineStartPending: false, rankedRun: null, game: null,
    credentialStorage: storage(), lateDay: '', challengeIcons: ['open', 'closed'],
    dayKey: () => '2026-03-13', utcDayKey: () => day, load: () => parseSave(null),
    parseSave, dailyUnlocked, canStartRankedDaily, loadRankedDailyMarks,
    campaignRunUsed: () => false, canPlay: () => true, canStartDaily: () => false,
    rankedReplayPending: () => false, shownMark: (_save, today) => ({ label: today, depth: null }),
  });
  vm.runInContext(`${refresh}\nrefreshStart(null)`, context);
  assert.equal(node('#challenge').disabled, false);
  assert.equal(node('#challenge span').textContent, 'Reto clasificado');
  assert.equal(node('#daily-marks span').firstChild.data, `${day} clasificado`);
});

test('solo un resultado diario verificado de la generación actual registra marca', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const finish = source.slice(source.indexOf('async function finishRankedRun('), source.indexOf('\nlet onlineStartPending'));
  for (const [generation, classification, expectMark, invalidated] of [
    [0, 'server-replayed', true, false],
    [1, 'server-replayed', false, true],
    [0, 'unverified', false, false],
  ]) {
    const data = storage();
    let discarded = false;
    const context = vm.createContext({
      credentialStorage: data, rankedSessionMatches, rankedVerificationNotice, recordRankedDailyMark,
      cloud: { progressFence: '', getCampaignState: async () => ({ generation }) },
      CloudError: class CloudError extends Error {},
      setOnlineStatus() {}, setRankedRetry() {}, errorText: () => 'error',
      refreshLeaderboard: async () => {}, refreshStart() {}, load() {},
      discardInvalidatedRun: () => { discarded = true; vm.runInContext('rankedRun = null', context); },
      clearPendingRanked: () => true,
    });
    vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
      cloudCampaign, cloudCampaignMode, game = null;
      let rankedRun = { session: 0, accountId: 'a', mode: 'daily', day: '${day}',
        runId: '${id}', protocol: 2, eligible: true, persisted: true, record: { generation: 0 },
        confirmedResult: { classification: '${classification}', mode: 'daily', day: '${day}', outcome: { depth: 100 } } };
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${finish}`, context);
    await vm.runInContext('finishRankedRun(rankedRun, true)', context);
    assert.equal(loadRankedDailyMarks(data, 'a', 0).best, expectMark ? 100 : 0);
    assert.equal(discarded, invalidated);
    assert.equal(data.getItem('pozo'), null);
  }
});

test('el ticket diario real se recupera con su UUID y no consume campaña; daily_locked no deja cola falsa', async () => {
  const { db, sql } = await fixture('campaign');
  sql.exec('DELETE FROM runs');
  const data = storage();
  const cloud = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: (url, init) => worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' }),
  });
  const start = () => preparePendingRanked({
    storage: data, locks, accountId: 'public-a', mode: 'daily', newId: () => id,
    current: () => true, segmented: true,
    start: (runId, options) => cloud.startRun('daily', token, runId, { ...options, protocol: 2 }),
  });
  await assert.rejects(start(), error => error.status === 409 && error.code === 'daily_locked');
  assert.equal(loadPendingRanked(data, 'public-a'), null);
  const unlocked = parseSave(null);
  unlocked.round = 1;
  sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify(unlocked));
  const first = await start();
  assert.equal(first.record.mode, 'daily');
  assert.equal(first.record.protocol, 2);
  const saved = appendSegmentedInput(data, first.record, 0);
  first.release();
  const recovered = await start();
  assert.equal(recovered.record.runId, id);
  assert.equal(recovered.record.inputs, saved.inputs);
  assert.equal(recovered.fresh, false);
  recovered.release();
  assert.equal((await cloud.getRunStatus('daily', token)).attempts, 1);
  assert.equal((await cloud.getRunStatus('campaign', token)).attempts, 0);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'daily'").get().n, 1);
});
