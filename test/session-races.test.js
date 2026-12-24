import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parseSave, campaignStartPolicy, mergeCampaignRunStatus } from '../src/save.js';
import { UPGRADES } from '../src/game.js';
import { preparePendingRankedFixture } from './ranked-ui-fixture.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};

test('cambiar de cuenta invalida las consultas y mantiene la misma sesión al redibujar', () => {
  const context = vm.createContext({ $: () => null });
  vm.runInContext(`let cloudAccount = null, cloudSession = 0, cloudCampaignPending = true,
    onlineStartPending = true, campaignStatusCheckedDay = '2026-12-23', revealedKey = '',
    campaignRunStatus, cloudCampaign, cloudCampaignMode;
    ${part('function invalidateCloudSession()', 'function localSaveSnapshot()')}`, context);
  vm.runInContext('showAccount({ id: "A", alias: "A" })', context);
  assert.equal(vm.runInContext('cloudSession', context), 1);
  assert.equal(vm.runInContext('cloudCampaignPending || onlineStartPending', context), false);
  vm.runInContext('showAccount(cloudAccount)', context);
  assert.equal(vm.runInContext('cloudSession', context), 1);
  vm.runInContext(`campaignRunStatus = { mode: 'campaign', day: '2026-12-23', used: true };
    cloudCampaign = { state: 'A' }; cloudCampaignMode = true`, context);
  vm.runInContext('showAccount({ id: "B", alias: "B" })', context);
  assert.equal(vm.runInContext('cloudSession', context), 2);
  assert.equal(vm.runInContext('campaignRunStatus', context), null);
  assert.equal(vm.runInContext('cloudCampaign', context), null);
});

test('una restauración obsoleta no cambia ni libera el estado de otra sesión', async () => {
  const first = deferred(), second = deferred();
  let calls = 0, menus = 0;
  const context = vm.createContext({
    cloud: { getCampaignState: () => (++calls === 1 ? first.promise : second.promise),
      getRunStatus: async () => ({ day: '2026-12-23', used: false }) },
    utcDayKey: () => '2026-12-23', campaignRunUsed: () => false, mergeCampaignRunStatus,
    showMenu: () => { menus++; }, showAccount() {}, setOnlineStatus() {}, showOnlineError() {},
  });
  vm.runInContext(`let game = null, cloudCampaignPending = false, campaignRunStatus,
    campaignStatusCheckedDay, cloudCampaign, cloudCampaignMode, cloudAccount = {}, cloudSession = 0, campaignRestore = 0, cloudAccountToken = 'test';
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function restoreCampaignState(', 'async function refreshCampaignStatusAtUtcChange(')}`, context);
  const old = vm.runInContext('restoreCampaignState()', context);
  vm.runInContext('cloudSession++', context);
  const current = vm.runInContext('restoreCampaignState()', context);
  const before = menus;
  first.resolve({ state: 'old' });
  await old;
  assert.equal(vm.runInContext('cloudCampaignPending', context), true);
  assert.equal(vm.runInContext('cloudCampaign', context), undefined);
  assert.equal(menus, before);
  second.resolve({ state: 'new' });
  await current;
  assert.equal(vm.runInContext('cloudCampaign.state', context), 'new');
  assert.equal(vm.runInContext('cloudCampaignPending', context), false);
});

test('el inicio online descarta respuestas de una sesión anterior en ambos awaits', async () => {
  for (const stage of ['campaign', 'ticket', 'error']) {
    const campaign = deferred(), ticket = deferred();
    const saved = parseSave(null);
    let ticketCalls = 0, created = 0, fallback = 0;
    const context = vm.createContext({
      API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23', campaignRunUsed: () => false, campaignStartPolicy, parseSave, UPGRADES,
      cloud: { getCampaignState: () => campaign.promise, startRun: () => { ticketCalls++; return ticket.promise; } },
      setOnlineStatus() {}, showOnlineError() {}, refreshStart() {}, load: () => saved,
      start: () => { fallback++; }, createGame: () => { created++; return {}; },
      setRankedRetry() {}, credentialStorage: {}, preparePendingRanked: preparePendingRankedFixture,
      restoreRankedGame: () => { created++; return {}; },
      createWatcher: () => ({}), enter() {}, MAX_REPLAY_FRAMES: 100, campaignAttemptMessage: '',
    });
    vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = {},
      onlineStartPending = false, runGeneration = 0, cloudSession = 0, cloudAccountToken = 'test', cloudCampaign, cloudCampaignMode,
      campaignRunStatus, campaignStatusCheckedDay, watcher, marking;
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${part('async function startOnline() {', '\nconst oreUrls')}`, context);
    const running = vm.runInContext('startOnline()', context);
    if (stage !== 'campaign') {
      campaign.resolve({ state: 'old' });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(ticketCalls, 1);
    }
    vm.runInContext('cloudSession++; onlineStartPending = true; cloudCampaign = { state: "new" }', context);
    if (stage === 'campaign') campaign.resolve({ state: 'old' });
    else if (stage === 'error') ticket.reject({ code: 'network_error' });
    else ticket.resolve({ config: { ...saved, seed: 1 }, day: '2026-12-23', runId: 'old', replay: { maxFrames: 100 } });
    await running;
    assert.equal(created, 0);
    assert.equal(fallback, 0);
    assert.equal(vm.runInContext('game', context), null);
    assert.equal(vm.runInContext('rankedRun', context), null);
    assert.equal(vm.runInContext('onlineStartPending', context), true);
    assert.equal(vm.runInContext('cloudCampaign.state', context), 'new');
    if (stage === 'campaign') assert.equal(ticketCalls, 0);
  }
});

test('la consulta UTC no aplica respuestas de otra sesión ni de otro día', async () => {
  for (const change of ['session', 'day']) {
    const request = deferred();
    let day = '2026-12-23', refreshed = 0;
    const context = vm.createContext({
      API_URL: 'https://example.invalid', utcDayKey: () => day, campaignStatusRetry: null,
      cloud: { getRunStatus: () => request.promise }, campaignRunUsed: () => false, mergeCampaignRunStatus,
      setOnlineStatus() {}, showOnlineError() {}, refreshStart: () => { refreshed++; }, load: () => ({}),
    });

    vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
      campaignRunStatus = { day: 'old', used: false };
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}`, context);
    const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    if (change === 'session') vm.runInContext('cloudSession++', context);
    if (change === 'day') day = '2026-12-24';
    request.resolve({ day: '2026-12-23', used: true });
    await pending;
    assert.equal(vm.runInContext('campaignRunStatus.day', context), 'old');
    assert.equal(refreshed, 0);
  }
});

test('una diferencia con el día UTC del servidor solo provoca un reintento pese a múltiples ticks', async () => {
  for (const serverDay of ['2026-12-22', '2026-12-24']) {
    let day = '2026-12-23', calls = 0, retry, refreshed = 0;
    const context = vm.createContext({
      API_URL: 'https://example.invalid', utcDayKey: () => day, campaignStatusRetry: null,
      cloud: { getRunStatus: async () => { calls++; return { day: calls <= 2 ? serverDay : day, used: false }; } },
      setTimeout: (callback, delay) => { assert.equal(delay, 5000); retry = callback; },
      campaignRunUsed: () => false, mergeCampaignRunStatus, setOnlineStatus() {}, showOnlineError() {},
      refreshStart: () => { refreshed++; }, load: () => ({}),
    });
    vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
      campaignRunStatus = { day: 'old', used: false };
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}`, context);
    const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof retry, 'function', serverDay);
    for (let tick = 0; tick < 10; tick++) await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    assert.equal(calls, 1);
    retry();
    await pending;
    for (let tick = 0; tick < 10; tick++) await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    assert.equal(calls, 2);
    assert.equal(vm.runInContext('campaignRunStatus.day', context), 'old');
    assert.equal(refreshed, 0);
    day = '2026-12-24';
    await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    assert.equal(calls, 3);
    assert.equal(vm.runInContext('campaignRunStatus.day', context), day);
    assert.equal(refreshed, 1);
  }
});

test('el fallo y la diferencia de día comparten el mismo reintento UTC', async () => {
  for (const outcome of ['mismatch-success', 'mismatch-failure', 'failure-mismatch']) {
    let calls = 0, retry, errors = 0, refreshed = 0;
    const context = vm.createContext({
      API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23', campaignStatusRetry: null,
      cloud: { getRunStatus: async () => {
        calls++;
        if ((outcome === 'failure-mismatch' && calls === 1) || (outcome === 'mismatch-failure' && calls === 2)) {
          throw new Error('offline');
        }
        return { day: outcome === 'mismatch-success' && calls === 2 ? '2026-12-23' : '2026-12-22', used: false };
      } },
      setTimeout: callback => { retry = callback; }, campaignRunUsed: () => false, mergeCampaignRunStatus,
      setOnlineStatus() {}, showOnlineError: () => { errors++; },
      refreshStart: () => { refreshed++; }, load: () => ({}),
    });
    vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
      campaignRunStatus = { day: 'old', used: false };
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}`, context);
    const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    await new Promise(resolve => setImmediate(resolve));
    retry();
    await pending;
    for (let tick = 0; tick < 10; tick++) await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    assert.equal(calls, 2, outcome);
    assert.equal(refreshed, outcome === 'mismatch-success' ? 1 : 0, outcome);
    assert.equal(errors, outcome === 'mismatch-failure' ? 1 : 0, outcome);
    assert.equal(vm.runInContext('campaignRunStatus.day', context),
      outcome === 'mismatch-success' ? '2026-12-23' : 'old', outcome);
  }
});

test('tras dos fallos UTC, actualizar clasificación permite un único reintento manual', async () => {
  const manual = deferred();
  let calls = 0, retry, leaderboardCalls = 0, refreshed = 0, handler, message = '';
  const context = vm.createContext({
    API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23',
    cloud: { getRunStatus: () => ++calls <= 2 ? Promise.reject(new Error('offline')) : manual.promise },
    setTimeout: (callback, delay) => { assert.equal(delay, 5000); retry = callback; },
    $: () => ({ addEventListener: (type, callback) => { handler = callback; } }),
    refreshLeaderboard: () => { leaderboardCalls++; },
    campaignRunUsed: () => false, mergeCampaignRunStatus,
    setOnlineStatus: text => { message = text; }, showOnlineError: () => { message = 'Sin conexión'; },
    refreshStart: () => { refreshed++; }, load: () => ({}),
  });
  vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
    campaignStatusRetry = null, campaignRunStatus = { day: 'old', used: false };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}
    ${part("$('#leaderboard-refresh')?.addEventListener", "\n$('#start').onclick")}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  await new Promise(resolve => setImmediate(resolve));
  retry();
  await pending;
  assert.equal(message, 'Sin conexión');
  for (let tick = 0; tick < 10; tick++) await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 2);
  handler();
  assert.equal(calls, 3);
  handler();
  assert.equal(calls, 3);
  manual.resolve({ day: '2026-12-23', used: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(vm.runInContext('campaignRunStatus.day', context), '2026-12-23');
  assert.equal(message, 'Estado de campaña actualizado.');
  assert.equal(refreshed, 1);
  assert.equal(leaderboardCalls, 2);
  for (let tick = 0; tick < 10; tick++) await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 3);
});

test('el éxito del reintento UTC solo reemplaza su propio aviso', async () => {
  for (const phase of ['none', 'before', 'during']) {
    for (const [otherError, previousUsed] of [
      ['Error de sincronización', false], ['Sin conexión', false],
      ['Error de sincronización', true], ['Sin conexión', true],
    ]) {
      const manual = deferred();
      let calls = 0, retry, handler;
      const statusNode = { textContent: '' };
      const context = vm.createContext({
        API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23',
        cloud: { getRunStatus: () => ++calls <= 2 ? Promise.reject(new Error('Sin conexión')) : manual.promise },
        setTimeout: callback => { retry = callback; },
        $: selector => selector === '#online-status' ? statusNode : { addEventListener: (type, callback) => { handler = callback; } },
        refreshLeaderboard() {}, campaignRunUsed: () => false, mergeCampaignRunStatus,
        refreshStart() {}, load: () => ({}),
      });
      vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
        campaignStatusRetry = null, campaignRunStatus = { day: '2026-12-22', used: ${previousUsed} };
        function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
        ${part('const setOnlineStatus =', 'const errorText =')}
        const errorText = error => error.message;
        const showOnlineError = error => setOnlineStatus(errorText(error));
        ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}
        ${part("$('#leaderboard-refresh')?.addEventListener", "\n$('#start').onclick")}`, context);
      const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
      await new Promise(resolve => setImmediate(resolve));
      retry();
      await pending;
      if (phase === 'before') vm.runInContext(`showOnlineError(new Error(${JSON.stringify(otherError)}))`, context);
      handler();
      if (phase === 'during') vm.runInContext(`showOnlineError(new Error(${JSON.stringify(otherError)}))`, context);
      manual.resolve({ mode: 'campaign', day: '2026-12-23', used: false });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls, 3);
      const expected = phase !== 'none' ? otherError : previousUsed
        ? 'Ha cambiado el día: ya puedes iniciar otro descenso de campaña.'
        : 'Estado de campaña actualizado.';
      assert.equal(statusNode.textContent, expected, `${phase}: ${otherError}, usado=${previousUsed}`);
      assert.equal(vm.runInContext('campaignRunStatus.day', context), '2026-12-23');
    }
  }
});

test('el cambio automático de día sigue anunciando un nuevo intento de campaña', async () => {
  let message = '';
  const context = vm.createContext({
    API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23',
    cloud: { getRunStatus: async () => ({ mode: 'campaign', day: '2026-12-23', used: false }) },
    campaignRunUsed: () => false, mergeCampaignRunStatus,
    setOnlineStatus: text => { message = text; }, showOnlineError() {}, refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
    campaignStatusRetry = null, campaignRunStatus = { mode: 'campaign', day: '2026-12-22', used: true };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}`, context);
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(message, 'Ha cambiado el día: ya puedes iniciar otro descenso de campaña.');
});

test('un estado de campaña confirmado después de los fallos invalida el reintento y su error tardío', async () => {
  for (const phase of ['before', 'during']) {
    for (const used of [false, true]) {
      const manual = deferred();
      let calls = 0, retry, handler, errors = 0;
      const context = vm.createContext({
        API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23',
        cloud: {
          getCampaignState: async () => ({}),
          getRunStatus: () => {
            calls++;
            if (calls <= 2) return Promise.reject(new Error('offline'));
            if (phase === 'during' && calls === 3) return manual.promise;
            return Promise.resolve({ mode: 'campaign', day: '2026-12-23', used: false });
          },
        },
        setTimeout: callback => { retry = callback; },
        $: () => ({ addEventListener: (type, callback) => { handler = callback; } }),
        refreshLeaderboard() {}, campaignRunUsed: status => status?.used === true, mergeCampaignRunStatus,
        campaignAttemptMessage: '', setOnlineStatus() {}, showOnlineError: () => { errors++; },
        showMenu() {}, showAccount() {}, refreshStart() {}, load: () => ({}),
      });
      vm.runInContext(`let game = null, cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignRestore = 0,
        cloudCampaignPending = false, cloudCampaign, cloudCampaignMode, campaignStatusCheckedDay = '',
        campaignStatusRetry = null, campaignRunStatus = { mode: 'campaign', day: '2026-12-23', used: ${used} };
        function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
        ${part('async function restoreCampaignState(', 'async function restoreCloudAccount()')}
        ${part("$('#leaderboard-refresh')?.addEventListener", "\n$('#start').onclick")}`, context);
      const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
      await new Promise(resolve => setImmediate(resolve));
      retry();
      await pending;
      assert.equal(errors, 1);
      if (phase === 'during') handler();
      await vm.runInContext('restoreCampaignState()', context);
      if (phase === 'during') {
        manual.reject(new Error('offline'));
        await new Promise(resolve => setImmediate(resolve));
      }
      handler();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls, phase === 'during' ? 4 : 3, `${phase}, usado=${used}`);
      assert.equal(errors, 1, `${phase}, usado=${used}`);
      assert.equal(vm.runInContext('campaignRunStatus.used', context), used);
    }
  }
});

test('una restauración confirmada durante el reintento automático descarta su fallo tardío', async () => {
  const second = deferred();
  let calls = 0, retry, errors = 0;
  const context = vm.createContext({
    API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23',
    cloud: {
      getCampaignState: async () => ({}),
      getRunStatus: () => {
        calls++;
        if (calls === 1) return Promise.reject(new Error('offline'));
        if (calls === 2) return second.promise;
        return Promise.resolve({ mode: 'campaign', day: '2026-12-23', used: false });
      },
    },
    setTimeout: callback => { retry = callback; }, campaignRunUsed: status => status?.used === true,
    mergeCampaignRunStatus, campaignAttemptMessage: '', setOnlineStatus() {}, showOnlineError: () => { errors++; },
    showMenu() {}, showAccount() {}, refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let game = null, cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignRestore = 0,
    cloudCampaignPending = false, cloudCampaign, cloudCampaignMode, campaignStatusCheckedDay = '',
    campaignStatusRetry = null, campaignRunStatus = { mode: 'campaign', day: '2026-12-23', used: true };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function restoreCampaignState(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  await new Promise(resolve => setImmediate(resolve));
  retry();
  await new Promise(resolve => setImmediate(resolve));
  await vm.runInContext('restoreCampaignState()', context);
  second.reject(new Error('offline'));
  await pending;
  assert.equal(errors, 0);
  assert.equal(vm.runInContext('campaignStatusRetry', context), null);
  assert.equal(vm.runInContext('campaignRunStatus.used', context), true);
});

test('el reintento manual fallido espera otra acción y no usa una sesión obsoleta', async () => {
  for (const change of ['none', 'session', 'token', 'day']) {
    let day = '2026-12-23', calls = 0, timers = 0, retry, handler;
    const context = vm.createContext({
      API_URL: 'https://example.invalid', utcDayKey: () => day,
      cloud: { getRunStatus: async () => {
        calls++;
        if (calls <= 3) throw new Error('offline');
        return { day, used: false };
      } },
      setTimeout: callback => { timers++; retry = callback; },
      $: () => ({ addEventListener: (type, callback) => { handler = callback; } }),
      refreshLeaderboard() {}, campaignRunUsed: () => false, mergeCampaignRunStatus,
      setOnlineStatus() {}, showOnlineError() {}, refreshStart() {}, load: () => ({}),
    });
    vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
      campaignStatusRetry = null, campaignRunStatus = { day: 'old', used: false };
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}
      ${part("$('#leaderboard-refresh')?.addEventListener", "\n$('#start').onclick")}`, context);
    const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    await new Promise(resolve => setImmediate(resolve));
    retry();
    await pending;
    if (change === 'session') vm.runInContext('cloudSession++', context);
    if (change === 'token') vm.runInContext('cloudAccountToken = "other"', context);
    if (change === 'day') day = '2026-12-24';
    handler();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, change === 'none' ? 3 : 2, change);
    if (change !== 'none') continue;
    for (let tick = 0; tick < 10; tick++) await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    assert.equal(calls, 3);
    assert.equal(timers, 1);
    handler();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 4);
    assert.equal(vm.runInContext('campaignRunStatus.day', context), day);
  }
});

test('la consulta UTC reintenta una sola vez y descarta el reintento obsoleto', async () => {
  for (const outcome of ['success', 'failure', 'session', 'token', 'day', 'superseded']) {
    let day = '2026-12-23', calls = 0, errors = 0, refreshed = 0, retry;
    const context = vm.createContext({
      API_URL: 'https://example.invalid', utcDayKey: () => day, campaignStatusRetry: null,
      cloud: { getRunStatus: async () => {
        calls++;
        if (calls === 1 || outcome === 'failure') throw new Error('offline');
        return { day, used: false };
      } },
      setTimeout: (callback, delay) => { assert.equal(delay, 5000); retry = callback; },
      campaignRunUsed: () => false, mergeCampaignRunStatus,
      setOnlineStatus() {}, showOnlineError: () => { errors++; },
      refreshStart: () => { refreshed++; }, load: () => ({}),
    });
    vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
      campaignRunStatus = { day: 'old', used: false };
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}`, context);
    const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1, outcome);
    assert.equal(typeof retry, 'function', outcome);
    await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    assert.equal(calls, 1, outcome);
    if (outcome === 'session') vm.runInContext('cloudSession++', context);
    if (outcome === 'token') vm.runInContext('cloudAccountToken = "other"', context);
    if (outcome === 'day') day = '2026-12-24';
    if (outcome === 'superseded') vm.runInContext('campaignStatusCheckedDay = "other"', context);
    retry();
    await pending;
    if (outcome === 'success' || outcome === 'failure') {
      await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
    }
    if (outcome === 'success') {
      assert.equal(calls, 2);
      assert.equal(vm.runInContext('campaignRunStatus.day', context), day);
      assert.equal(refreshed, 1);
      assert.equal(errors, 0);
    } else if (outcome === 'failure') {
      assert.equal(calls, 2);
      assert.equal(errors, 1);
      assert.equal(refreshed, 0);
    } else {
      assert.equal(calls, 1);
      assert.equal(refreshed, 0);
      assert.equal(errors, 0);
    }
  }
});

test('la respuesta tardía del reintento UTC no modifica otra sesión', async () => {
  const second = deferred();
  let calls = 0, retry, refreshed = 0;
  const context = vm.createContext({
    API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23', campaignStatusRetry: null,
    cloud: { getRunStatus: () => ++calls === 1 ? Promise.reject(new Error('offline')) : second.promise },
    setTimeout: callback => { retry = callback; }, mergeCampaignRunStatus,
    campaignRunUsed: () => false, setOnlineStatus() {}, showOnlineError() {},
    refreshStart: () => { refreshed++; }, load: () => ({}),
  });
  vm.runInContext(`let cloudAccount = {}, cloudSession = 0, cloudAccountToken = 'test', campaignStatusCheckedDay = '',
    campaignRunStatus = { day: 'old', used: false };
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('async function refreshCampaignStatusAtUtcChange(', 'async function restoreCloudAccount()')}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  await new Promise(resolve => setImmediate(resolve));
  retry();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  vm.runInContext('cloudSession++', context);
  second.resolve({ day: '2026-12-23', used: false });
  await pending;
  assert.equal(vm.runInContext('campaignRunStatus.day', context), 'old');
  assert.equal(refreshed, 0);
});

test('crear o enlazar no reabre una cuenta después de cambiar de sesión', async () => {
      for (const action of ['create', 'link']) {
        const request = deferred();
        const elements = Object.fromEntries(['account-create', 'account-link', 'account-key', 'account-alias']
          .map(id => [id, { value: 'demo', addEventListener(type, fn) { this.handler = fn; } }]));
        let updates = 0, recovered = 0;
        const context = vm.createContext({
          $: selector => elements[selector.slice(1)],
          cloud: { credentials: { get: () => null }, createAccount: () => request.promise, linkAccount: () => request.promise },
          showAccount: () => { updates++; }, setOnlineStatus: () => { updates++; },
          showOnlineError: () => { updates++; }, restoreCampaignState: () => { updates++; },
          offerRecoveryKey: () => { recovered++; },
        });
        vm.runInContext(`let rankedRun = null, cloudSession = 0, accountOperation = 0, revealedKey = '';
          ${part("$('#account-create')?.addEventListener", "$('#account-copy')?.addEventListener")}`, context);
        const pending = elements[`account-${action}`].handler({ preventDefault() {} });
        vm.runInContext('cloudSession++', context);
        request.resolve(action === 'create'
          ? { account: { id: 'old' }, apiKey: 'old', credentialStored: true }
          : { id: 'old' });
        await pending;
        assert.equal(updates, 0);
        assert.equal(recovered, action === 'create' ? 1 : 0);
        assert.equal(vm.runInContext('revealedKey', context), '');
      }
    });

    test('las consultas anteriores no revierten un intento ya consumido el mismo día', async () => {
      for (const operation of ['restore', 'refresh']) {
        const status = deferred();
        const context = vm.createContext({
          API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23', mergeCampaignRunStatus, campaignAttemptMessage: '', campaignStatusRetry: null,
          cloud: { getCampaignState: async () => ({}), getRunStatus: () => status.promise },
          campaignRunUsed: value => value?.used === true,
          setOnlineStatus() {}, showOnlineError() {}, showAccount() {}, showMenu() {}, refreshStart() {}, load: () => ({}),
        });
        vm.runInContext(`let game = null, cloudAccount = {}, cloudSession = 0, campaignRestore = 0, cloudAccountToken = 'test',
          cloudCampaignPending = false, campaignStatusCheckedDay = '', cloudCampaign, cloudCampaignMode, campaignRunStatus;
          function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
          ${part('async function restoreCampaignState(', 'async function restoreCloudAccount()')}`, context);
        const pending = vm.runInContext(operation === 'restore' ? 'restoreCampaignState()' : 'refreshCampaignStatusAtUtcChange()', context);
        vm.runInContext(`campaignRunStatus = { mode: 'campaign', day: '2026-12-23', used: true };
          campaignStatusCheckedDay = '2026-12-23'`, context);
        status.resolve({ mode: 'campaign', day: '2026-12-23', used: false });
        await pending;
        assert.equal(vm.runInContext('campaignRunStatus.used', context), true, operation);
      }
      assert.equal(mergeCampaignRunStatus({ mode: 'campaign', day: '2026-12-23', used: true },
        { mode: 'campaign', day: '2026-12-24', used: false }).used, false);
    });
