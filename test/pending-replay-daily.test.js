import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import {
  canPlayDaily, canStartDaily, dailySeed, dayKey, parseSave, rankedReplayPending, rankedVerificationNotice, recordDaily, shownMark, startDaily, utcDayKey,
} from '../src/save.js';

test('un replay sin credencial no impide ni contamina el reto diario local', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  const save = parseSave('{"round":1}'), elements = {}, marks = [{ classList: { toggle() {} } }, { classList: { toggle() {} } }];
  let sends = 0, rankedSteps = 0;
  const context = vm.createContext({
    tutorialPaused: false,
    Date, canPlayDaily, canStartDaily, dailySeed, dayKey, rankedReplayPending, rankedVerificationNotice, recordDaily, shownMark, startDaily, utcDayKey,
    $: selector => elements[selector] ??= { firstChild: {}, classList: { add() {}, remove() {} }, scrollIntoView() {} },
    document: { querySelectorAll: () => marks },
    API_URL: 'https://example.invalid', DAILY_LIMIT: true, challengeIcons: ['open', 'wait'],
    waitUntil: () => '', nextRunAt: () => new Date(),
    campaignRunUsed: () => false, load: () => save, update: fn => fn(save),
    createDaily: () => ({ daily: true, depth: 0, minerals: [0], relics: [], over: false }),
    createWatcher: () => ({ before() {}, after: () => [] }),
    cloud: {
      submitReplay: () => {
        sends++;
        if (sends === 1) return Promise.reject({ status: 401 });
        return Promise.resolve({ classification: 'server-replayed', mode: 'campaign', day: '2026-12-23', outcome: { depth: 10 } });
      },
      getAccount: async () => ({ id: 'A' }),
      getCampaignState: async () => ({}),
    },
    readInput: () => ({ left: true }), step: game => { game.depth = 7; },
    stepRanked: () => { rankedSteps++; },
    bossAwake: () => false, doorNear: () => 0, setDoor() {}, draw() {}, setScene() {},
    sfx() {}, sceneOf() {}, enter() {}, showMenu() {}, refreshLeaderboard: async () => {},
    setOnlineStatus() {}, setRankedRetry() {}, errorText: () => 'Llave rechazada',
    requestAnimationFrame: () => 1, setTimeout() {},
    menu: { classList: { add() {} } }, main: { classList: { remove() {} } }, touchControls: {}, live: {},
  });

  await test('una respuesta de replay que nunca llega no bloquea el reto ni provoca un segundo envío', async () => {
    for (const changeSession of [false, true]) {
    const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
    const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
    const save = parseSave('{"round":1}'), elements = {}, marks = [{ classList: { toggle() {} } }, { classList: { toggle() {} } }];
    let sends = 0, rankedSteps = 0;
    const context = vm.createContext({
      tutorialPaused: false,
      Date, canPlayDaily, canStartDaily, dailySeed, dayKey, rankedReplayPending, rankedVerificationNotice, recordDaily, shownMark, startDaily, utcDayKey,
      $: selector => elements[selector] ??= { firstChild: {}, classList: { add() {}, remove() {} }, scrollIntoView() {} },
      document: { querySelectorAll: () => marks },
      API_URL: 'https://example.invalid', DAILY_LIMIT: true, challengeIcons: ['open', 'wait'],
      waitUntil: () => '', nextRunAt: () => new Date(),
      campaignRunUsed: () => false, load: () => save, update: fn => fn(save),
      createDaily: () => ({ daily: true, depth: 0, minerals: [0], relics: [], over: false }),
      createWatcher: () => ({ before() {}, after: () => [] }),
      cloud: { submitReplay: () => { sends++; return new Promise(() => {}); } },
      readInput: () => ({ left: true }), step: game => { game.depth = 7; },
      stepRanked: () => { rankedSteps++; },
      bossAwake: () => false, doorNear: () => 0, setDoor() {}, draw() {}, setScene() {},
      sfx() {}, sceneOf() {}, enter() {}, showMenu() {}, refreshLeaderboard: async () => {},
      setOnlineStatus() {}, requestAnimationFrame: () => 1, setTimeout() {},
      menu: { classList: { add() {} } }, main: { classList: { remove() {} } }, touchControls: {}, live: {},
    });
    vm.runInContext(`let game = null, onlineStartPending = false, cloudCampaignPending = false;
      let cloudAccount = { id: 'A' }, cloudAccountToken = 'key', cloudSession = 0, cloudCampaignMode = false;
      let campaignRunStatus, cloudCampaign, marking, watcher, lateDay = '', pending = 0, lastTime = 0, raf;
      let dying = null, viewHeight = 600;
      const STEP = 0.01;
      let rankedRun = { session: 0, accountId: 'A', runId: 'ticket', mode: 'campaign', day: '2026-12-23',
        replay: '101', eligible: true, maxFrames: 100, submitted: false };
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${part('function frame(time) {', '\n// ▶ EMPIEZA LA MUERTE')}
      ${part('function returnToMenu(', '\n// ★ EL FINAL')}
      ${part('function startChallenge() {', '\nfunction enter(')}
      ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
      ${part('function refreshStart(save) {', '\nconst challengeIcons')}
      ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);

    vm.runInContext('finishRankedRun(rankedRun); refreshStart(load())', context);
    assert.equal(sends, 1);
    assert.equal(elements['#challenge'].disabled, false);
    if (changeSession) {
      vm.runInContext("cloudSession++; cloudAccount = { id: 'B' }; cloudAccountToken = 'other'; refreshStart(load())", context);
      assert.equal(elements['#challenge'].disabled, false);
      vm.runInContext("cloudSession++; cloudAccount = { id: 'A' }; cloudAccountToken = 'new'; resumeRankedForAccount(cloudAccount); refreshStart(load())", context);
      assert.equal(elements['#challenge'].disabled, false);
    } else {
      vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
    }
    vm.runInContext('startChallenge(); frame(20)', context);
    assert.equal(vm.runInContext('game.daily', context), true);
    assert.equal(rankedSteps, 0);
    assert.equal(save.daily.today, 7);
    assert.equal(vm.runInContext('rankedRun.replay', context), '101');
    vm.runInContext('game = null; returnToMenu()', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sends, 1);
    assert.equal(vm.runInContext('rankedRun.submitted', context), true);
    assert.equal(vm.runInContext('rankedRun.replay', context), '101');
    }
  });
  vm.runInContext(`let game = null, onlineStartPending = false, cloudCampaignPending = false;
    let cloudAccount = { id: 'A' }, cloudAccountToken = 'key', cloudSession = 0, cloudCampaignMode = false;
    let campaignRunStatus, cloudCampaign, marking, watcher, lateDay = '', pending = 0, lastTime = 0, raf;
    let dying = null, viewHeight = 600;
    const STEP = 0.01;
    let rankedRun = { session: 0, accountId: 'A', runId: 'ticket', mode: 'campaign', day: '2026-12-23',
      replay: '101', eligible: true, maxFrames: 100, submitted: false };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('function frame(time) {', '\n// ▶ EMPIEZA LA MUERTE')}
    ${part('function returnToMenu(', '\n// ★ EL FINAL')}
    ${part('function startChallenge() {', '\nfunction enter(')}
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function refreshStart(save) {', '\nconst challengeIcons')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);

  vm.runInContext('refreshStart(load())', context);
  assert.equal(elements['#challenge'].disabled, true);
  await vm.runInContext('finishRankedRun(rankedRun)', context);
  assert.equal(elements['#challenge'].disabled, false);
  assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);

  vm.runInContext('startChallenge(); frame(20)', context);
  assert.equal(vm.runInContext('game.daily', context), true);
  assert.equal(rankedSteps, 0);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  assert.equal(save.daily.today, 7);
  assert.equal(sends, 1);

  await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
  assert.equal(sends, 1, 'la verificación espera al final del reto');
  vm.runInContext("game = null; returnToMenu()", context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sends, 2);
  assert.equal(vm.runInContext('rankedRun', context), null);
});
