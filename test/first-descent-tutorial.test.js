import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import {
  parseSave, firstCampaignDescent, claimRankedTutorial, preparePendingRanked,
  loadPendingRanked, savePendingRanked, startRun, dayKey, seedFor, helmetMarks,
} from '../src/save.js';
import { CloudClient, CloudError, MAX_REPLAY_FRAMES } from '../src/cloud.js';
import { UPGRADES, restoreRankedGame, restoreSegmentedRankedGame } from '../src/game.js';
import { campaignRunUsed, campaignStartPolicy, utcDayKey, reconcileCampaignTicket, matchesRankedCheckpoint, readRankedRecovery } from '../src/save.js';
import worker from '../worker/index.js';
import { fixture, token } from './replay-block-fixture.js';

const storage = () => {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
};
const id = '12345678-1234-4234-8234-123456789abc';
const record = () => ({
  protocol: 2, accountId: 'player', mode: 'campaign', runId: id,
  config: { seed: 1 }, day: '2025-01-01', generation: 0,
  cursor: 0, checkpoint: null, inputs: '', inflight: null, result: null,
  tutorialFirst: true,
});

test('solo una campaña sin progreso puede ser primer descenso', () => {
  assert.equal(firstCampaignDescent(parseSave(null)), true);
  for (const raw of [
    { runs: 1 }, { best: 20 }, { round: 1 }, { lastDay: '2025-01-01' },
    { minerals: [1] }, { levels: { pick: 1 } }, { daily: { day: '2025-01-01' } },
    { relics: [0] }, { slain: 1 },
  ]) {
    assert.equal(firstCampaignDescent(parseSave(JSON.stringify(raw))), false, JSON.stringify(raw));
  }
  assert.equal(firstCampaignDescent(null), false);
});

test('el tutorial clasificado se confirma una vez, ligado a la cola y la generación', () => {
  const store = storage();
  const run = record();
  savePendingRanked(store, run);
  const claimed = claimRankedTutorial(store, run, '');
  assert.equal(claimed.tutorialShown, true);
  assert.equal(loadPendingRanked(store, run.accountId).tutorialShown, true);
  assert.equal(claimRankedTutorial(store, claimed, ''), null);
  assert.equal(claimRankedTutorial(store, run, ''), null); // copia antigua
  assert.equal(claimRankedTutorial(store, record(), 'otra-barrera'), null);
  const advanced = { ...run, inputs: '0' };
  savePendingRanked(store, advanced);
  assert.equal(claimRankedTutorial(store, advanced, ''), null);
  const daily = { ...run, mode: 'daily', tutorialFirst: undefined };
  savePendingRanked(store, daily);
  assert.equal(claimRankedTutorial(store, daily, ''), null);
  savePendingRanked(store, run);
  store.setItem('pozo.progress.reset', JSON.stringify({
    version: 1, phase: 'complete', requestId: id, accountId: 'player', generation: 1,
  }));
  assert.equal(claimRankedTutorial(store, run, `${id}:complete`), null);
  assert.equal(loadPendingRanked(store, 'player').tutorialShown, undefined);
  const unavailable = { getItem() { throw new Error('inaccessible'); }, setItem() { throw new Error('inaccessible'); } };
  assert.equal(claimRankedTutorial(unavailable, run, ''), null);
});

test('respuesta de inicio perdida conserva elegibilidad para recuperar el mismo ticket', async () => {
  const store = storage();
  const locks = { request: async (_name, _options, callback) => callback({}) };
  const options = {
    storage: store, locks, accountId: 'player', mode: 'campaign',
    newId: () => id, current: () => true, segmented: true, tutorialFirst: true,
  };
  await assert.rejects(preparePendingRanked({ ...options, start: async () => { throw new Error('red'); } }));
  assert.equal(loadPendingRanked(store, 'player').tutorialFirst, true);
  const recovered = await preparePendingRanked({
    ...options, tutorialFirst: false, recoveryOnly: true,
    start: async runId => ({ runId, mode: 'campaign', generation: 0, day: '2025-01-01', config: { seed: 1 } }),
  });
  assert.equal(recovered.fresh, false);
  assert.equal(recovered.record.tutorialFirst, true);
  assert.ok(claimRankedTutorial(store, recovered.record, ''));
  recovered.release();
});

test('el diálogo pausa el reloj y los controles, y al cerrarse reanuda sin salto', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  const handlers = {}, dialogHandlers = {}, buttonHandlers = {};
  const dialog = {
    showModal() { this.open = true; },
    close() { this.open = false; dialogHandlers.close(); },
    addEventListener(type, fn) { dialogHandlers[type] = fn; },
  };
  const button = { addEventListener(type, fn) { buttonHandlers[type] = fn; } };
  let releases = 0, focus = 0, frames = 0, advanced = 0;
  const context = vm.createContext({
    tutorialDialog: dialog, tutorialPlay: button,
    document: { querySelector: () => ({ focus() { focus++; } }) },
    releaseAll() { releases++; },
    performance: { now: () => 60000 },
    requestAnimationFrame() { frames++; return frames; },
    cancelAnimationFrame() {},
    markingFrame(elapsed) { advanced += elapsed; },
    addEventListener(type, fn) { handlers[type] = fn; },
    onSound: () => false, KEYS: { Space: 'jet' },
  });
  vm.runInContext(`
    let tutorialPaused = false, game = {}, dying = null, marking = { t: 0 }, ending = null;
    let lastTime = 0, pending = 0.02, raf = 0, held = false;
    ${section('function openFirstDescentTutorial()', "addEventListener('blur', releaseAll)")}
    ${section("addEventListener('keydown', e => {", "addEventListener('keyup', e => {")}
    ${section("addEventListener('pointerdown', e => {\n  if (tutorialPaused", "addEventListener('pointerup', e => {")}
    ${section('function frame(time) {', 'function markingFrame(elapsed) {')}
  `, context);
  assert.equal(vm.runInContext('openFirstDescentTutorial()', context), true);
  assert.equal(dialog.open, true);
  assert.equal(focus, 1);
  const event = { code: 'Space', target: {}, preventDefault() { throw new Error('dialog must handle Space'); } };
  handlers.keydown(event);
  handlers.keydown({ ...event, code: 'Enter' });
  handlers.pointerdown({ pointerId: 1 });
  vm.runInContext('frame(10000); frame(20000)', context);
  assert.equal(vm.runInContext('marking.t', context), 0);
  vm.runInContext('marking = null; frame(30000); marking = { t: 0 }', context);
  assert.equal(vm.runInContext('pending', context), 0);
  assert.equal(frames, 3);
  buttonHandlers.click();
  assert.equal(dialog.open, false);
  assert.equal(vm.runInContext('tutorialPaused', context), false);
  assert.equal(vm.runInContext('lastTime', context), 60000);
  assert.equal(releases, 2);
  vm.runInContext('frame(60016)', context);
  assert.ok(Math.abs(advanced - 0.016) < 1e-10);
  vm.runInContext('openFirstDescentTutorial()', context);
  dialog.close(); // Escape genera el mismo evento close.
  assert.equal(vm.runInContext('tutorialPaused', context), false);
});

test('inicio local ofrece una sola vez y no supone que almacenamiento inaccesible esté vacío', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const start = source.slice(source.indexOf('function start() {'), source.indexOf('// Sin raya en el casco'));
  let save = parseSave(null), persistent = true;
  const shown = [];
  const context = vm.createContext({
    dayKey, seedFor, startRun, firstCampaignDescent, helmetMarks,
    DAILY_LIMIT: true, API_URL: '', storageOk: true,
    snapshot: () => ({ persistent }),
    credentialStorage: { getItem: () => JSON.stringify(save) },
    update: fn => fn(save), load: () => save,
    matchMedia: () => ({ matches: false }), createGame: () => ({}), createWatcher: () => ({}),
    enter: (_message, tutorial) => shown.push(tutorial), showMenu() {},
  });
  vm.runInContext(`let game = null, rankedRun = null, onlineStartPending = false, cloudCampaignPending = false, marking, watcher; ${start}`, context);
  vm.runInContext('start(); game = null; start()', context);
  assert.deepEqual(shown, [true, false]);
  assert.equal(save.runs, 2);
  assert.equal(save.attempts, 2);
  save = parseSave(null);
  persistent = false;
  vm.runInContext('game = null; start()', context);
  assert.equal(shown.at(-1), false);
  save = parseSave(JSON.stringify({ best: 10 }));
  persistent = true;
  vm.runInContext('game = null; start()', context);
  assert.equal(shown.at(-1), false);
});

test('el tutorial online no se reclama si el progreso cambió o hay conflicto', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const claim = source.slice(source.indexOf('function claimRankedFirstDescent(run) {'), source.indexOf('\nlet onlineStartPending'));
  let claims = 0;
  const save = parseSave(null);
  const context = vm.createContext({
    tutorialDialog: { showModal() {} }, tutorialPlay: {},
    cloud: { progressFence: '' }, cloudCampaign: { generation: 0, state: save },
    cloudAccountToken: 'key', credentialStorage: storage(),
    firstCampaignDescent, parseSave, currentCloudSession: () => true,
    claimRankedTutorial: (_storage, value) => { claims++; return value; },
  });
  vm.runInContext(claim, context);
  const run = { mode: 'campaign', session: 0, record: { generation: 0 }, config: { ...save } };
  run.conflict = true;
  assert.equal(context.claimRankedFirstDescent(run), false);
  run.conflict = false;
  save.runs = 1;
  assert.equal(context.claimRankedFirstDescent(run), false);
  save.runs = 0;
  run.config = { ...save, levels: { ...save.levels, pick: 1 } };
  assert.equal(context.claimRankedFirstDescent(run), false);
  assert.equal(claims, 0);
});

test('inicio online perdido recupera el primer tutorial una vez sin gastar otro intento', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const implementation = source.slice(source.indexOf('function claimRankedFirstDescent(run) {'), source.indexOf('\nconst oreUrls'));
  const { db, sql } = await fixture('campaign');
  sql.exec('DELETE FROM runs');
  sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify(parseSave(null)));
  const store = storage(), shown = [];
  let busy = false;
  const locks = { async request(_name, _options, action) {
    if (busy) return action(null);
    busy = true;
    try { return await action({}); } finally { busy = false; }
  } };
  const cloud = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: (url, init) => worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' }),
  });
  cloud.progressFence = '';
  const start = cloud.startRun.bind(cloud);
  let lost = true;
  cloud.startRun = async (...args) => {
    const result = await start(...args);
    if (lost) { lost = false; throw new Error('respuesta perdida'); }
    return result;
  };
  const context = vm.createContext({
    API_URL: 'https://worker.example', crypto, navigator: { locks }, credentialStorage: store, cloud,
    tutorialDialog: { showModal() {} }, tutorialPlay: {},
    firstCampaignDescent, claimRankedTutorial, utcDayKey, campaignRunUsed, campaignStartPolicy,
    parseSave, UPGRADES, preparePendingRanked, reconcileCampaignTicket, loadPendingRanked,
    restoreRankedGame, restoreSegmentedRankedGame, matchesRankedCheckpoint, readRankedRecovery,
    MAX_REPLAY_FRAMES, CloudError,
    setOnlineStatus() {}, rankedLiveNotice() {}, setRankedRetry() {}, showOnlineError() {},
    errorText: () => 'red', refreshStart() {}, load: () => parseSave(null),
    createWatcher: () => ({}), enter: (_message, tutorial) => shown.push(tutorial), syncSegmentedRun() {}, campaignAttemptMessage: '',
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = { id: 'public-a' },
    runGeneration = 0, cloudSession = 0, cloudAccountToken = ${JSON.stringify(token)},
    cloudCampaign, cloudCampaignMode, campaignRunStatus, campaignStatusCheckedDay, watcher, marking;
    function currentCloudSession(session, key) { return session === cloudSession && key === cloudAccountToken; }
    ${implementation}`, context);
  await vm.runInContext('startOnline()', context);
  assert.equal(loadPendingRanked(store, 'public-a').tutorialFirst, true);
  assert.equal(loadPendingRanked(store, 'public-a').config, null);
  await vm.runInContext('startOnline(true)', context);
  assert.deepEqual(shown, [true]);
  assert.equal(loadPendingRanked(store, 'public-a').tutorialShown, true);
  vm.runInContext('rankedRun.release(); rankedRun = null; game = null', context);
  await new Promise(resolve => setImmediate(resolve));
  await vm.runInContext('startOnline(true)', context);
  assert.deepEqual(shown, [true, false]);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 1);
  vm.runInContext('rankedRun.release()', context);
});
