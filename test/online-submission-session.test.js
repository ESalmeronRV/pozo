import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { canStartDaily, parseSave, rankedVerificationNotice } from '../src/save.js';

test('una partida clasificada nunca consulta ni envía con la sesión cambiada', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const finish = source.slice(source.indexOf('async function finishRankedRun('), source.indexOf('\nlet onlineStartPending'));
  for (const change of ['before', 'during']) {
    let resolve, submissions = 0, campaignReads = 0, refreshes = 0;
    const reply = new Promise(ok => { resolve = ok; });
    const context = vm.createContext({
      cloud: {
        submitReplay: () => { submissions++; return reply; },
        getCampaignState: () => { campaignReads++; return {}; },
      },
      setOnlineStatus() {}, refreshLeaderboard() {}, showMenu() {},
      load: () => ({}), refreshStart: () => { refreshes++; }, rankedVerificationNotice,
    });
    vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'test', cloudAccount = { id: 'A' },
      rankedRun = { session: 0, accountId: 'A', mode: 'campaign', day: '2026-12-23',
      runId: 'old', replay: '', eligible: true }, cloudCampaign, cloudCampaignMode, game = null;
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${finish}`, context);
    if (change === 'before') vm.runInContext('cloudSession++', context);
    const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
    if (change === 'during') {
      vm.runInContext('cloudSession++', context);
      resolve({ classification: 'server-replayed', mode: 'campaign', day: '2026-12-23', outcome: { depth: 10 } });
    }
    await pending;
    assert.equal(submissions, change === 'before' ? 0 : 1);
    assert.equal(campaignReads, 0);
    assert.equal(vm.runInContext('rankedRun.runId', context), 'old');
    assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);
    assert.equal(vm.runInContext('Boolean(rankedRun.submitted)', context), false);
    assert.equal(refreshes, 1);
    assert.equal(canStartDaily(parseSave('{"round":1}'), '2026-12-23', {
      rankedRun: true, rankedRunPending: vm.runInContext('rankedRun.awaitingCredential', context),
    }), true);
  }
});

test('si la misma cuenta ya confirmó su nueva sesión, reutiliza el resultado sin reenviar', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const finish = source.slice(source.indexOf('async function finishRankedRun('), source.indexOf('\nlet onlineStartPending'));
  let resolve, submissions = 0, campaignToken;
  const reply = new Promise(ok => { resolve = ok; });
  const context = vm.createContext({
    cloud: {
      submitReplay: () => { submissions++; return reply; },
      getCampaignState: token => { campaignToken = token; return {}; },
    },
    setOnlineStatus() {}, refreshLeaderboard: async () => {}, showMenu() {},
    load: () => ({}), refreshStart() {},
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'old', cloudAccount = { id: 'A' },
    rankedRun = { session: 0, accountId: 'A', mode: 'campaign', day: '2026-12-23',
    runId: 'old', replay: '', eligible: true }, cloudCampaign, cloudCampaignMode, game = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${finish}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  vm.runInContext("cloudSession++; cloudAccountToken = 'new'; rankedRun.session = cloudSession", context);
  resolve({ classification: 'server-replayed', mode: 'campaign', day: '2026-12-23', outcome: { depth: 10 } });
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions, 1);
  assert.equal(campaignToken, 'new');
  assert.equal(vm.runInContext('rankedRun', context), null);
});

test('un fallo del envío durante el reto se atiende al regresar al menú, sin reenviar ni preguntar', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  let reject, submissions = 0, prompts = 0, retryVisible = false;
  const reply = new Promise((resolve, fail) => { reject = fail; });
  const context = vm.createContext({
    cloud: { submitReplay: () => { submissions++; return reply; } },
    setOnlineStatus() {}, errorText: () => 'error', rankedVerificationNotice,
    setRankedRetry: visible => { retryVisible = visible; }, refreshStart() {}, load: () => ({}),
    confirm: () => { prompts++; return false; },
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'key', cloudAccount = { id: 'A' },
    rankedRun = { session: 0, accountId: 'A', mode: 'campaign', day: '2026-12-23',
    runId: 'old', replay: '101', eligible: true }, game = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  vm.runInContext('game = { daily: true, over: false }', context);
  reject({ status: 503 });
  await pending;
  assert.equal(prompts, 0);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  vm.runInContext('game.over = true; resumeRankedForAccount(cloudAccount)', context);
  assert.equal(submissions, 1);
  assert.equal(prompts, 0);
  await vm.runInContext('game = null; finishRankedRun(rankedRun)', context);
  assert.equal(submissions, 1);
  assert.equal(prompts, 0);
  assert.equal(retryVisible, true);
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
});
