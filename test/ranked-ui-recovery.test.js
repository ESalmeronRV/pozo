import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createGame, restoreRankedGame, step, stepRanked, STEP, UPGRADES, bossAwake, doorNear } from '../src/game.js';
import { loadPendingRanked, savePendingRanked, rankedVerificationNotice, rankedSessionMatches } from '../src/save.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const config = {
  seed: 5, levels: Object.fromEntries(Object.keys(UPGRADES).map(key => [key, 0])),
  relics: [], round: 0, gifts: [], seal: false, open: false, lift: false,
};
const run = {
  runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountId: 'a', mode: 'campaign',
  config, day: '2026-01-01', replay: '', eligible: true, persisted: true, maxFrames: 18000,
};

test('gameplay persists each input before advancing and pauses on storage failure', () => {
  let value = null, fail = false, message = '';
  const storage = {
    getItem: () => value,
    setItem: (key, text) => { if (fail) throw new Error('quota'); value = text; },
  };
  savePendingRanked(storage, run);
  const game = createGame(config.seed, config.levels, config.relics, config);
  const context = vm.createContext({
    tutorialPaused: false,
    initialGame: game, initialRun: { ...run }, credentialStorage: storage, savePendingRanked,
    STEP, step, stepRanked, bossAwake, doorNear, readInput: () => ({ left: true }),
    setOnlineStatus: text => { message = text; }, setScene() {}, setDoor() {}, draw() {},
    sceneOf() {}, sfx() {}, requestAnimationFrame: () => 1, live: {},
  });
  vm.runInContext(`let game = initialGame, rankedRun = initialRun, watcher = { before() {}, after() { return []; } },
    lastTime = 0, pending = 0, raf = 0, dying = null, marking = null, viewHeight = 640;
    ${part('function frame(time) {', '\n// ▶ EMPIEZA LA MUERTE')}`, context);
  vm.runInContext('frame(40)', context);
  const recorded = loadPendingRanked(storage, 'a').replay;
  assert.ok(recorded.length > 0);
  assert.equal(restoreRankedGame('campaign', config, recorded).x, game.x);
  const before = { x: game.x, y: game.y, oxygen: game.oxygen };
  fail = true;
  vm.runInContext('frame(80)', context);
  assert.deepEqual({ x: game.x, y: game.y, oxygen: game.oxygen }, before);
  assert.equal(loadPendingRanked(storage, 'a').replay, recorded);
  assert.match(message, /pausa/);
});

test('a failed verification keeps the persisted replay available for retry', async () => {
  let retryVisible = false;
  const context = vm.createContext({
    cloud: { submitReplay: async () => { throw { code: 'network_error' }; } },
    setOnlineStatus() {}, setRankedRetry: visible => { retryVisible = visible; },
    errorText: () => 'Sin conexión', refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    rankedRun = { ...${JSON.stringify(run)}, session: 0 }, game = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}`, context);
  await vm.runInContext('finishRankedRun(rankedRun)', context);
  assert.equal(vm.runInContext('rankedRun.replay', context), '');
  assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);
  assert.equal(retryVisible, true);
});

test('a volatile replay stays in memory after failure and can be retried without a prompt or download', async () => {
  let submissions = 0, prompts = 0, downloads = 0, retryVisible = false;
  const statuses = [];
  const context = vm.createContext({
    cloud: {
      submitReplay: async () => {
        submissions++;
        if (submissions <= 2) throw { code: 'network_error' };
        return { classification: 'server-replayed', mode: 'campaign', day: run.day, outcome: { depth: 42 } };
      },
      getCampaignState: async () => ({}),
    },
    rankedVerificationNotice,
    setOnlineStatus: text => statuses.push(text),
    setRankedRetry: visible => { retryVisible = visible; },
    errorText: () => 'Sin conexión',
    confirm: () => { prompts++; return true; },
    downloadText: () => { downloads++; },
    refreshLeaderboard: async () => {}, showMenu() {}, refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, replay: '101', session: 0 },
    game = null, cloudCampaign, cloudCampaignMode = false;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);

  await vm.runInContext('finishRankedRun(rankedRun)', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 1);
  assert.equal(prompts, 0);
  assert.equal(downloads, 0);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);
  assert.equal(retryVisible, true);
  assert.match(statuses.at(-1), /memoria/i);
  assert.match(statuses.at(-1), /recargar/i);
  assert.match(statuses.at(-1), /perder/i);
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 2);
  assert.equal(retryVisible, true);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 3);
  assert.equal(retryVisible, false);
  assert.equal(vm.runInContext('rankedRun', context), null);
});

test('a network failure with unreadable credentials keeps a volatile replay retryable without crossing accounts', async () => {
  let reject, submissions = 0, retryVisible = false, unreadable = false, stored = 'token';
  const statuses = [];
  const first = new Promise((resolve, fail) => { reject = fail; });
  const context = vm.createContext({
    cloud: {
      credentials: { get: () => { if (unreadable) throw new Error('storage'); return stored; } },
      submitReplay: () => {
        submissions++;
        return submissions === 1 ? first : Promise.resolve({
          classification: 'server-replayed', mode: 'campaign', day: run.day, outcome: { depth: 42 },
        });
      },
      getCampaignState: async () => ({}),
    },
    rankedVerificationNotice, rankedSessionMatches,
    setOnlineStatus: text => statuses.push(text), setRankedRetry: visible => { retryVisible = visible; },
    errorText: () => 'Sin conexión', refreshLeaderboard: async () => {}, showMenu() {},
    refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    volatileCloudToken = false, volatilePreviousToken = null,
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, replay: '101', session: 0 },
    game = null, cloudCampaign, cloudCampaignMode = false;
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  unreadable = true;
  reject({ code: 'network_error' });
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 1);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);
  assert.equal(retryVisible, true);
  assert.match(statuses.at(-1), /Sin conexión/);
  assert.match(statuses.at(-1), /llave/i);
  assert.match(statuses.at(-1), /memoria/i);
  assert.match(statuses.at(-1), /recargar/i);

  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  assert.equal(submissions, 1);
  assert.equal(retryVisible, true);
  assert.match(statuses.at(-1), /llave/i);
  unreadable = false;
  stored = 'other-token';
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  assert.equal(submissions, 1);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  stored = 'token';
  vm.runInContext('resumeRankedForAccount({ id: "other" })', context);
  assert.equal(submissions, 1);
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 2);
  assert.equal(vm.runInContext('rankedRun', context), null);
});

test('a transient credential read failure does not silently repeat a failed submission', async () => {
  let reject, failRead = false, submissions = 0, retryVisible = false;
  const first = new Promise((resolve, fail) => { reject = fail; });
  const statuses = [];
  const context = vm.createContext({
    cloud: {
      credentials: { get: () => { if (failRead) { failRead = false; throw new Error('storage'); } return 'token'; } },
      submitReplay: () => { submissions++; return first; },
    },
    rankedSessionMatches, rankedVerificationNotice, errorText: () => 'Sin conexión',
    setOnlineStatus: text => statuses.push(text), setRankedRetry: visible => { retryVisible = visible; },
    refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    volatileCloudToken = false, volatilePreviousToken = null,
    rankedRun = { ...${JSON.stringify(run)}, replay: '101', session: 0 }, game = null;
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  failRead = true;
  reject({ code: 'network_error' });
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 1);
  assert.equal(retryVisible, true);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  assert.match(statuses.at(-1), /Sin conexión/);
  assert.match(statuses.at(-1), /guardado/);
});

test('a confirmed persisted replay waits for credential access without submitting twice', async () => {
  let resolve, unreadable = false, submissions = 0, cleared = 0, retryVisible = false;
  const reply = new Promise(done => { resolve = done; });
  const context = vm.createContext({
    cloud: {
      credentials: { get: () => { if (unreadable) throw new Error('storage'); return 'token'; } },
      submitReplay: () => { submissions++; return reply; }, getCampaignState: async () => ({}),
    },
    rankedSessionMatches, rankedVerificationNotice, setOnlineStatus() {},
    setRankedRetry: visible => { retryVisible = visible; },
    clearPendingRanked: () => { cleared++; return true; }, credentialStorage: {},
    refreshLeaderboard: async () => {}, showMenu() {}, refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    volatileCloudToken = false, volatilePreviousToken = null,
    rankedRun = { ...${JSON.stringify(run)}, replay: '101', session: 0 },
    game = null, cloudCampaign, cloudCampaignMode = false;
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  unreadable = true;
  resolve({ classification: 'server-replayed', mode: 'campaign', day: run.day, outcome: { depth: 42 } });
  await pending;
  assert.equal(submissions, 1);
  assert.equal(cleared, 0);
  assert.equal(retryVisible, true);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  unreadable = false;
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  await new Promise(done => setImmediate(done));
  assert.equal(submissions, 1);
  assert.equal(cleared, 1);
  assert.equal(vm.runInContext('rankedRun', context), null);
});

test('a 401 with unreadable credentials requires a fresh account confirmation before retry', async () => {
  let reject, unreadable = false, submissions = 0, confirmations = 0, retryVisible = false;
  const first = new Promise((resolve, fail) => { reject = fail; });
  const statuses = [];
  const context = vm.createContext({
    cloud: {
      credentials: { get: () => { if (unreadable) throw new Error('storage'); return 'token'; } },
      submitReplay: () => {
        submissions++;
        return submissions === 1 ? first : Promise.resolve({
          classification: 'server-replayed', mode: 'campaign', day: run.day, outcome: { depth: 42 },
        });
      },
      getAccount: async () => {
        confirmations++;
        if (confirmations === 1) return { id: 'other' };
        if (confirmations === 2) throw { status: 401 };
        return { id: 'a' };
      },
      getCampaignState: async () => ({}),
    },
    rankedSessionMatches, rankedVerificationNotice, errorText: error => error.status === 401 ? 'Llave rechazada' : 'Sin conexión',
    setOnlineStatus: text => statuses.push(text), setRankedRetry: visible => { retryVisible = visible; },
    refreshLeaderboard: async () => {}, showMenu() {}, refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    volatileCloudToken = false, volatilePreviousToken = null,
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, replay: '101', session: 0 },
    game = null, cloudCampaign, cloudCampaignMode = false;
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  unreadable = true;
  reject({ status: 401 });
  await pending;
  assert.match(statuses.at(-1), /cuenta/i);
  assert.match(statuses.at(-1), /memoria/i);
  assert.match(statuses.at(-1), /rechazada/i);
  assert.equal(retryVisible, true);
  await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
  assert.equal(confirmations, 0);
  unreadable = false;
  vm.runInContext('resumeRankedForAccount(cloudAccount, true)', context);
  await new Promise(done => setImmediate(done));
  assert.equal(submissions, 1);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
  assert.equal(confirmations, 1);
  assert.equal(submissions, 1);
  assert.match(statuses.at(-1), /no corresponde/i);
  await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
  assert.equal(confirmations, 2);
  assert.equal(submissions, 1);
  assert.match(statuses.at(-1), /rechazada/i);
  await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
  await new Promise(done => setImmediate(done));
  assert.equal(confirmations, 3);
  assert.equal(submissions, 2);
  assert.equal(vm.runInContext('rankedRun', context), null);
});

test('a network failure after confirming a new session waits for an explicit retry', async () => {
  let reject, submissions = 0, retryVisible = false;
  const first = new Promise((resolve, fail) => { reject = fail; });
  const statuses = [];
  const context = vm.createContext({
    cloud: {
      submitReplay: () => {
        submissions++;
        return submissions === 1 ? first : Promise.resolve({
          classification: 'server-replayed', mode: 'campaign', day: run.day, outcome: { depth: 42 },
        });
      },
      getCampaignState: async () => ({}),
    },
    rankedSessionMatches, rankedVerificationNotice, errorText: () => 'Sin conexión',
    setOnlineStatus: text => statuses.push(text), setRankedRetry: visible => { retryVisible = visible; },
    refreshLeaderboard: async () => {}, showMenu() {}, refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'old', cloudAccount = { id: 'a' },
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, replay: '101', session: 0 },
    game = null, cloudCampaign, cloudCampaignMode = false;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  vm.runInContext("cloudSession++; cloudAccountToken = 'new'; resumeRankedForAccount(cloudAccount, true)", context);
  reject({ code: 'network_error' });
  await pending;
  await new Promise(done => setImmediate(done));
  assert.equal(submissions, 1);
  assert.equal(retryVisible, true);
  assert.match(statuses.at(-1), /Sin conexión/);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  await new Promise(done => setImmediate(done));
  assert.equal(submissions, 2);
  assert.equal(vm.runInContext('rankedRun', context), null);
});

test('account restoration does not overwrite a pending replay error', async () => {
  const statuses = [];
  let submissions = 0;
  const context = vm.createContext({
    API_URL: 'https://example.invalid', credentialStorageError: null,
    cloud: {
      credentials: { get: () => 'token' }, getAccount: async () => ({ id: 'a', alias: 'A' }),
      submitReplay: () => { submissions++; },
    },
    setOnlineStatus: text => statuses.push(text), setRankedRetry() {}, showAccount() {},
    restoreCampaignState: async () => { statuses.push('Campaña cargada'); },
    refreshLeaderboard: async () => {}, showOnlineError() {},
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    volatileCloudToken = false, volatilePreviousToken = null, game = null,
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, replay: '101', session: 0,
      retryPending: true, awaitingCredential: true, retryNotice: 'Sin conexión: descenso pendiente' };
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}
    ${part('async function restoreCloudAccount()', '\nconst recoveryKeys = [];')}`, context);
  await vm.runInContext('restoreCloudAccount()', context);
  assert.equal(submissions, 0);
  assert.match(statuses.at(-1), /Sin conexión/);
});

test('a confirmed result and campaign update error remain visible when credential storage fails', async () => {
  let rejectCampaign, unreadable = false, submissions = 0, campaignReads = 0, retryVisible = false;
  const campaign = new Promise((resolve, reject) => { rejectCampaign = reject; });
  const statuses = [];
  const context = vm.createContext({
    cloud: {
      credentials: { get: () => { if (unreadable) throw new Error('storage'); return 'token'; } },
      submitReplay: async () => {
        submissions++;
        return { classification: 'server-replayed', mode: 'campaign', day: run.day, outcome: { depth: 42 } };
      },
      getCampaignState: () => { campaignReads++; return campaignReads === 1 ? campaign : Promise.resolve({}); },
    },
    rankedSessionMatches, rankedVerificationNotice, errorText: () => 'Sin conexión',
    setOnlineStatus: text => statuses.push(text), setRankedRetry: visible => { retryVisible = visible; },
    refreshLeaderboard: async () => {}, showMenu() {}, refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    volatileCloudToken = false, volatilePreviousToken = null,
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, replay: '101', session: 0 },
    game = null, cloudCampaign, cloudCampaignMode = false;
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  await new Promise(done => setImmediate(done));
  unreadable = true;
  rejectCampaign({ code: 'network_error' });
  await pending;
  assert.equal(submissions, 1);
  assert.equal(retryVisible, true);
  assert.match(statuses.at(-1), /verificado.*42/i);
  assert.match(statuses.at(-1), /progresión/i);
  assert.match(statuses.at(-1), /Sin conexión/);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  unreadable = false;
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  await new Promise(done => setImmediate(done));
  assert.equal(submissions, 1);
  assert.equal(campaignReads, 2);
  assert.equal(vm.runInContext('rankedRun', context), null);
});

for (const volatile of [false, true]) {
  for (const storageFails of [false, true]) {
    test(`campaign 401 requires reconfirmation after verification (${volatile ? 'volatile' : 'stored'} key, storage ${storageFails ? 'unreadable' : 'readable'})`, async () => {
      let rejectCampaign, unreadable = false, submissions = 0, campaignReads = 0, confirmations = 0, cleared = 0, retryVisible = false;
      const campaign = new Promise((resolve, reject) => { rejectCampaign = reject; });
      const statuses = [];
      const context = vm.createContext({
        cloud: {
          credentials: { get: () => { if (unreadable) throw new Error('storage'); return volatile ? null : 'token'; } },
          submitReplay: async () => {
            submissions++;
            return { classification: 'server-replayed', mode: 'campaign', day: run.day, outcome: { depth: 42 } };
          },
          getCampaignState: () => { campaignReads++; return campaignReads === 1 ? campaign : Promise.resolve({}); },
          getAccount: async () => {
            confirmations++;
            if (confirmations === 1) throw { status: 401 };
            return { id: 'a' };
          },
        },
        rankedSessionMatches, rankedVerificationNotice, errorText: () => 'Llave rechazada',
        setOnlineStatus: text => statuses.push(text), setRankedRetry: visible => { retryVisible = visible; },
        clearPendingRanked: () => { cleared++; return true; }, credentialStorage: {},
        refreshLeaderboard: async () => {}, showMenu() {}, refreshStart() {}, load: () => ({}),
      });
      vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
        volatileCloudToken = ${volatile}, volatilePreviousToken = null,
        rankedRun = { ...${JSON.stringify(run)}, persisted: ${!volatile}, replay: '101', session: 0 },
        game = null, cloudCampaign, cloudCampaignMode = false;
        ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
        ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
        ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
      const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
      await new Promise(done => setImmediate(done));
      unreadable = storageFails;
      rejectCampaign({ status: 401 });
      await pending;
      assert.equal(submissions, 1);
      assert.equal(campaignReads, 1);
      assert.equal(cleared, 0);
      assert.equal(retryVisible, true);
      assert.match(statuses.at(-1), /verificado.*42/i);
      assert.match(statuses.at(-1), /progresión/i);
      assert.match(statuses.at(-1), /rechazada/i);
      assert.equal(vm.runInContext('rankedRun.replay', context), '101');
      assert.equal(vm.runInContext('rankedRun.rejectedSession', context), 0);

      unreadable = false;
      vm.runInContext('resumeRankedForAccount(cloudAccount, true)', context);
      await new Promise(done => setImmediate(done));
      assert.equal(campaignReads, 1, 'a previous confirmation must not authorize the rejected session');
      await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
      assert.equal(confirmations, 1);
      assert.equal(campaignReads, 1, 'failed confirmation must not retry the campaign');
      await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
      await new Promise(done => setImmediate(done));
      assert.equal(confirmations, 2);
      assert.equal(submissions, 1, 'confirmed replay is not resubmitted');
      assert.equal(campaignReads, 2);
      assert.equal(cleared, volatile ? 0 : 1);
      assert.equal(vm.runInContext('rankedRun', context), null);
    });
  }
}

test('a campaign update failure after reconfirmation waits for retry without resubmitting', async () => {
  let rejectCampaign, submissions = 0, campaignReads = 0, retryVisible = false;
  const campaign = new Promise((resolve, reject) => { rejectCampaign = reject; });
  const statuses = [];
  const context = vm.createContext({
    cloud: {
      submitReplay: async () => {
        submissions++;
        return { classification: 'server-replayed', mode: 'campaign', day: run.day, outcome: { depth: 42 } };
      },
      getCampaignState: () => { campaignReads++; return campaignReads === 1 ? campaign : Promise.resolve({}); },
    },
    rankedSessionMatches, rankedVerificationNotice, errorText: () => 'Sin conexión',
    setOnlineStatus: text => statuses.push(text), setRankedRetry: visible => { retryVisible = visible; },
    refreshLeaderboard: async () => {}, showMenu() {}, refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'old', cloudAccount = { id: 'a' },
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, replay: '101', session: 0 },
    game = null, cloudCampaign, cloudCampaignMode = false;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  await new Promise(done => setImmediate(done));
  vm.runInContext("cloudSession++; cloudAccountToken = 'new'; resumeRankedForAccount(cloudAccount, true)", context);
  rejectCampaign({ code: 'network_error' });
  await pending;
  await new Promise(done => setImmediate(done));
  assert.equal(submissions, 1);
  assert.equal(campaignReads, 1);
  assert.equal(retryVisible, true);
  assert.match(statuses.at(-1), /verificado.*42/i);
  assert.match(statuses.at(-1), /progresión.*Sin conexión/i);
  vm.runInContext('resumeRankedForAccount(cloudAccount)', context);
  await new Promise(done => setImmediate(done));
  assert.equal(submissions, 1);
  assert.equal(campaignReads, 2);
  assert.equal(vm.runInContext('rankedRun', context), null);
});

test('a volatile replay awaiting credentials warns about reloading', async () => {
  let status = '', calls = 0;
  const context = vm.createContext({
    cloud: { submitReplay: async () => { calls++; throw { status: 401 }; } },
    rankedVerificationNotice, setOnlineStatus: text => { status = text; },
    setRankedRetry() {}, errorText: () => 'Llave rechazada', refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, session: 0 }, game = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}`, context);
  await vm.runInContext('finishRankedRun(rankedRun)', context);
  assert.equal(calls, 1);
  assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);
  assert.match(status, /cuenta/i);
  assert.match(status, /recargar/i);
  assert.match(status, /perder/i);
});

test('verification progress is shown to the player before the confirmed result', async () => {
  const statuses = [];
  const result = {
    classification: 'server-replayed', mode: 'campaign', day: run.day,
    outcome: { depth: 42, won: false, minerals: [], relics: [], bossSlain: false, frames: 201 },
  };
  const context = vm.createContext({
    cloud: {
      submitReplay: async (_id, _replay, _token, onProgress) => {
        onProgress(100);
        return result;
      },
      getCampaignState: async () => ({}),
    },
    setOnlineStatus: text => statuses.push(text),
    setRankedRetry() {},
    refreshLeaderboard: async () => {},
    showMenu() {},
    load: () => ({}),
    refreshStart() {},
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'a' },
    rankedRun = { ...${JSON.stringify(run)}, persisted: false, replay: '0'.repeat(201), session: 0 },
    game = null, cloudCampaign, cloudCampaignMode = false;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}`, context);

  await vm.runInContext('finishRankedRun(rankedRun)', context);

  assert.ok(statuses.includes('Comprobando descenso: 100 de 201 pasos.'));
  assert.equal(statuses.at(-1), 'Descenso verificado: 42 m.');
  assert.equal(vm.runInContext('rankedRun', context), null);
});
