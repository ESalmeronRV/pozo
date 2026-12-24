import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient, CloudError, MAX_REPLAY_FRAMES } from '../src/cloud.js';
import { UPGRADES, dailyUnlocked, restoreRankedGame, restoreSegmentedRankedGame } from '../src/game.js';
import {
  appendSegmentedInput, loadPendingRanked, preparePendingRanked, matchesRankedCheckpoint,
  parseSave, campaignStartPolicy, campaignRunUsed, utcDayKey, readRankedRecovery,
  canStartRankedDaily, savePendingRanked, reconcileCampaignTicket,
} from '../src/save.js';
import worker from '../worker/index.js';
import { fixture, token } from './replay-block-fixture.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const startOnline = source.slice(source.indexOf('async function startOnline() {'), source.indexOf('\nconst oreUrls'));

test('real protocol 2 start and reload detect another device without discarding local input', async () => {
  const { db, sql } = await fixture('daily');
  const entries = new Map(), messages = [];
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
  let busy = false;
  const locks = { async request(name, options, action) {
    if (busy) return action(null);
    busy = true;
    try { return await action({ name }); } finally { busy = false; }
  } };
  const cloud = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: (url, init) => worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' }),
  });

  await test('el reto conserva la generación si falla la lectura posterior al inicio', async () => {
    const { db, sql } = await fixture('campaign');
    sql.exec('DELETE FROM runs');
    const unlocked = parseSave(null);
    unlocked.round = 1;
    sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify(unlocked));
    const entries = new Map(), messages = [];
    const storage = {
      getItem: key => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
      removeItem: key => entries.delete(key),
    };
    let busy = false;
    const locks = { async request(name, options, action) {
      if (busy) return action(null);
      busy = true;
      try { return await action({ name }); } finally { busy = false; }
    } };
    const cloud = new CloudClient({
      baseUrl: 'https://worker.example',
      fetchImpl: (url, init) => worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' }),
    });
    const getCampaignState = cloud.getCampaignState.bind(cloud);
    let campaignReads = 0;
    cloud.getCampaignState = token => {
      if (++campaignReads === 2) throw new Error('segunda lectura fallida');
      return getCampaignState(token);
    };
    cloud.dailyStatus = await cloud.getRunStatus('daily', token);
    cloud.dailyStatusGeneration = 0;
    const context = vm.createContext({
      API_URL: 'https://worker.example', crypto, navigator: { locks }, credentialStorage: storage, cloud,
      utcDayKey, campaignRunUsed, campaignStartPolicy, parseSave, UPGRADES, preparePendingRanked, reconcileCampaignTicket,
      dailyUnlocked, canStartRankedDaily, savePendingRanked,
      restoreRankedGame, restoreSegmentedRankedGame, matchesRankedCheckpoint, readRankedRecovery, MAX_REPLAY_FRAMES, CloudError,
      setOnlineStatus: text => messages.push(text), rankedLiveNotice: text => messages.push(text),
      setRankedRetry() {}, showOnlineError() {}, refreshStart() {}, load: () => parseSave(null),
      start() {}, createWatcher: () => ({}), enter() {}, syncSegmentedRun() {}, campaignAttemptMessage: '',
    });
    vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = { id: 'public-a' },
      onlineStartPending = false, runGeneration = 0, cloudSession = 0, cloudAccountToken = ${JSON.stringify(token)},
      cloudCampaign, cloudCampaignMode, campaignRunStatus, campaignStatusCheckedDay, watcher, marking;
      function currentCloudSession(session, key) { return session === cloudSession && key === cloudAccountToken; }
      ${startOnline}`, context);
    await vm.runInContext("startOnline(false, 'daily')", context);
    assert.equal(vm.runInContext('rankedRun.mode', context), 'daily');
    assert.equal(vm.runInContext('rankedRun.record.generation', context), 0);
    assert.equal(vm.runInContext('game.day', context), utcDayKey());
    let saved = loadPendingRanked(storage, 'public-a');
    saved = appendSegmentedInput(storage, saved, 0);
    vm.runInContext('rankedRun.release(); rankedRun = null; game = null', context);
    await new Promise(resolve => setImmediate(resolve));
    await vm.runInContext("startOnline(true, 'daily')", context);
    assert.equal(vm.runInContext('rankedRun.runId', context), saved.runId);
    assert.equal(vm.runInContext('rankedRun.record.inputs', context), '0');
    assert.equal((await cloud.getRunStatus('campaign', token)).attempts, 0);
    assert.equal((await cloud.getRunStatus('daily', token)).attempts, 1);
    assert.match(messages.at(-1), /iniciada|recuperado/i);
    vm.runInContext('rankedRun.release()', context);
  });
  const context = vm.createContext({
    API_URL: 'https://worker.example', crypto, navigator: { locks }, credentialStorage: storage, cloud,
    utcDayKey, campaignRunUsed, campaignStartPolicy, parseSave, UPGRADES, preparePendingRanked, reconcileCampaignTicket,
    restoreRankedGame, restoreSegmentedRankedGame, matchesRankedCheckpoint, readRankedRecovery, MAX_REPLAY_FRAMES, CloudError,
    setOnlineStatus: text => messages.push(text), rankedLiveNotice: text => messages.push(text),
    setRankedRetry() {}, showOnlineError() {}, refreshStart() {}, load: () => parseSave(null),
    start() {}, createWatcher: () => ({}), enter() {}, syncSegmentedRun() {}, campaignAttemptMessage: '',
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = { id: 'public-a' },
    onlineStartPending = false, runGeneration = 0, cloudSession = 0, cloudAccountToken = ${JSON.stringify(token)},
    cloudCampaign, cloudCampaignMode, campaignRunStatus, campaignStatusCheckedDay, watcher, marking;
    function currentCloudSession(session, key) { return session === cloudSession && key === cloudAccountToken; }
    ${startOnline}`, context);
  await vm.runInContext('startOnline()', context);
  assert.equal(vm.runInContext('rankedRun.protocol', context), 2);
  const id = vm.runInContext('rankedRun.runId', context);
  let saved = loadPendingRanked(storage, 'public-a');
  for (let i = 0; i < 5; i++) saved = appendSegmentedInput(storage, saved, 0);
  vm.runInContext('rankedRun.release(); rankedRun = null; game = null', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 1);
  await cloud.postRankedSegment(id, { offset: 0, inputs: '0'.repeat(125), final: false }, token);
  await vm.runInContext('startOnline(true)', context);
  assert.equal(vm.runInContext('rankedRun.conflict', context), true);
  assert.deepEqual(loadPendingRanked(storage, 'public-a'), saved);
  assert.match(messages.at(-1), /otra sesión/i);
  vm.runInContext('rankedRun.release()', context);
});
