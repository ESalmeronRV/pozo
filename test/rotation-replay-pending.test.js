import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { rankedVerificationNotice } from '../src/save.js';

test('rotar tras un fallo de verificación actualiza el botón al terminar el reintento', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  for (const succeeds of [true, false]) {
    let token = 'old', retryVisible = false;
    const sends = [], elements = {};
    const context = vm.createContext({
      $: selector => elements[selector] ??= { addEventListener(type, fn) { this.handler = fn; } },
      confirm: () => true, rankedVerificationNotice,
      cloud: {
        credentials: { get: () => token },
        submitReplay: async (_id, _inputs, credential) => {
          sends.push(credential);
          if (sends.length === 1 || !succeeds) throw { code: 'network_error' };
          return { classification: 'server-replayed', mode: 'campaign', day: '2026-12-23', outcome: { depth: 1 } };
        },
        rotateKey: async () => { token = 'new'; return { apiKey: token, credentialStored: true }; },
        getCampaignState: async () => ({}),
      },
      setRankedRetry: visible => { retryVisible = visible; },
      errorText: () => 'Sin conexión', setOnlineStatus() {}, refreshStart() {}, load: () => ({}),
      showAccount() {}, showOnlineError() {}, showMenu() {}, refreshLeaderboard: async () => {},
    });
    vm.runInContext(`let cloudAccount = { id: 'A' }, cloudAccountToken = 'old', volatileCloudToken = false,
      volatilePreviousToken = null, cloudSession = 0, cloudCampaign, cloudCampaignMode, revealedKey = '', game = null,
      rankedRun = { session: 0, accountId: 'A', runId: 'ticket', replay: '1', persisted: false,
        mode: 'campaign', day: '2026-12-23', eligible: true, submitted: false };
      function invalidateCloudSession() { cloudSession++; }
      ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
      ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
      ${part("$('#account-rotate')?.addEventListener", "\n$('#account-sync')")}`, context);
    await vm.runInContext('finishRankedRun(rankedRun)', context);
    assert.equal(retryVisible, true);
    assert.equal(vm.runInContext('rankedRun.replay', context), '1');
    await elements['#account-rotate'].handler();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sends, ['old', 'new']);
    assert.equal(retryVisible, !succeeds);
    assert.equal(vm.runInContext('rankedRun === null', context), succeeds);
    if (!succeeds) assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);
  }
});

test('rotar mientras se verifica conserva el resultado y no lo envía dos veces', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  let token = 'old', resolveReplay, sends = 0, campaignToken;
  const replay = new Promise(resolve => { resolveReplay = resolve; });
  const elements = {};
  const context = vm.createContext({
    $: selector => elements[selector] ??= { addEventListener(type, fn) { this.handler = fn; } },
    confirm: () => true,
    cloud: {
      credentials: { get: () => token },
      submitReplay: () => { sends++; return replay; },
      rotateKey: async options => {
        assert.equal(options.token, 'old');
        assert.equal(options.isCurrent(), true);
        token = 'new';
        return { apiKey: token, credentialStored: true };
      },
      getCampaignState: async t => { campaignToken = t; return {}; },
    },
    showAccount() {}, setOnlineStatus() {}, showOnlineError() {}, showMenu() {}, refreshLeaderboard: async () => {},
  });
  vm.runInContext(`let cloudAccount = { id: 'A' }, cloudAccountToken = 'old', volatileCloudToken = false,
    cloudSession = 0, onlineStartPending = false, cloudCampaignPending = false, campaignStatusCheckedDay = '',
    cloudCampaign, cloudCampaignMode, revealedKey = '', game = { over: true },
    rankedRun = { session: 0, accountId: 'A', runId: 'ticket', replay: '1',
      mode: 'campaign', day: '2026-12-23', eligible: true, submitted: false };
    function invalidateCloudSession() { cloudSession++; }
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
    ${part("$('#account-rotate')?.addEventListener", "\n$('#account-sync')")}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  await elements['#account-rotate'].handler();
  resolveReplay({ classification: 'server-replayed', mode: 'campaign', day: '2026-12-23', outcome: { depth: 1 } });
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sends, 1);
  assert.equal(campaignToken, 'new');
  assert.equal(vm.runInContext('rankedRun', context), null);
});

test('un 401 durante la rotación conserva el replay hasta confirmar la misma cuenta', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  for (const outcome of ['confirmed', 'unknown']) {
    let token = 'old', resolveRotation, rejectReplay, sends = [];
    const rotation = new Promise(resolve => { resolveRotation = resolve; });
    const replay = new Promise((resolve, reject) => { rejectReplay = reject; });
    const elements = {};
    const context = vm.createContext({
      $: selector => elements[selector] ??= { addEventListener(type, fn) { this.handler = fn; } },
      confirm: () => true,
      cloud: {
        credentials: { get: () => token },
        submitReplay: (id, inputs, credential) => {
          sends.push(credential);
          if (sends.length === 1) return replay;
          return Promise.resolve({ classification: 'server-replayed', mode: 'campaign', day: '2026-12-23', outcome: { depth: 1 } });
        },
        rotateKey: async () => {
          const result = await rotation;
          if (result.credentialStored) token = result.apiKey;
          return result;
        },
        getCampaignState: async () => ({}),
      },
      showAccount() {}, setOnlineStatus() {}, showOnlineError() {}, showMenu() {},
      refreshLeaderboard: async () => {}, offerRecoveryKey() {}, rankedVerificationNotice,
      setRankedRetry() {}, errorText: () => 'Llave rechazada',
    });
    vm.runInContext(`let cloudAccount = { id: 'A' }, cloudAccountToken = 'old', volatileCloudToken = false;
      let cloudSession = 0, cloudCampaign, cloudCampaignMode, revealedKey = '', game = { over: true };
      let rankedRun = { session: 0, accountId: 'A', runId: 'ticket', replay: '1',
        mode: 'campaign', day: '2026-12-23', eligible: true, submitted: false };
      function invalidateCloudSession() { cloudSession++; }
      ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
      ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
      ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}
      ${part("$('#account-rotate')?.addEventListener", "\n$('#account-sync')")}`, context);
    const rotating = elements['#account-rotate'].handler();
    const finishing = vm.runInContext('finishRankedRun(rankedRun)', context);
    rejectReplay({ status: 401 });
    await finishing;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sends, ['old']);
    assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);
    assert.equal(vm.runInContext('rankedRun.submitted', context), false);

    resolveRotation(outcome === 'confirmed'
      ? { apiKey: 'new', credentialStored: true }
      : { apiKey: 'new', credentialStored: false, recoveryRequired: true, outcomeUnknown: true });
    await rotating;
    if (outcome === 'unknown') {
      token = 'other';
      vm.runInContext("cloudSession++; cloudAccount = { id: 'B' }; cloudAccountToken = 'other'; resumeRankedForAccount(cloudAccount)", context);
      assert.deepEqual(sends, ['old']);
      assert.equal(vm.runInContext('rankedRun.awaitingCredential', context), true);
      token = 'new';
      vm.runInContext("cloudSession++; cloudAccount = { id: 'A' }; cloudAccountToken = 'new'; resumeRankedForAccount(cloudAccount)", context);
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sends, ['old', 'new']);
    assert.equal(vm.runInContext('rankedRun', context), null);
  }
});
