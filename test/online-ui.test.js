import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { canStartDaily, campaignStartPolicy, dailySeed, dayKey, mergeCampaignRunStatus, parseSave, rankedReplayPending, reconcileCampaignTicket, seedFor, startDaily, startRun } from '../src/save.js';
import { UPGRADES } from '../src/game.js';
import { preparePendingRankedFixture } from './ranked-ui-fixture.js';

test('el reto diario conserva su entrada y permite la modalidad clasificada', async () => {
  const [html, main] = await Promise.all([
    readFile(new URL('../index.html', import.meta.url), 'utf8'),
    readFile(new URL('../src/main.js', import.meta.url), 'utf8'),
  ]);
  assert.doesNotMatch(html, /online-daily-start|Empezar reto diario online/);
  assert.doesNotMatch(main, /online-daily-start|startOnline\(['"]daily['"]\)|Reto diario online/);
  assert.doesNotMatch(main, /online-\$\{mode\}-start/);
  assert.doesNotMatch(main, /createDaily\(run\.config\.seed\)/);
  assert.match(html, /id="challenge"/);
  assert.match(main, /\$\('#challenge'\)\.onclick = startChallenge/);
  assert.match(main, /createDaily\(dailySeed\(day\)\)/);
  assert.doesNotMatch(main.match(/function startChallenge\(\) \{[\s\S]*?\n\}/)?.[0] ?? '', /cloudCampaignPending/);
  assert.match(main, /\$\('#challenge'\)\.disabled = !canStartDaily/);
  assert.match(main, /policy === 'ranked'.*startOnline\(/);
  assert.match(main, /cloud\.startRun\(mode,\s*token,\s*id,\s*\{\s*\.\.\.options,\s*protocol:\s*2\s*\}\)/);
  assert.match(main, /arguments\[1\] === 'daily' \? 'daily' : 'campaign'/);
  assert.match(html, /data-mode="daily"/);
  assert.match(main, /cloud\.getLeaderboard\(mode/);
});

test('los avisos del descenso online explican los fallos sin exponer términos internos', async () => {
  const main = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');

  assert.match(main, /Esta partida ha durado demasiado para comprobar el resultado\. Puedes seguir jugando, pero no aparecerá en la clasificación\./);
  assert.doesNotMatch(main, /¿Descargar los datos para poder revisar el problema\?/);
  assert.doesNotMatch(main, /pozo-replay-\$\{run\.day\}\.json/);
  assert.match(main, /Descenso verificado:/);
  assert.doesNotMatch(main, /setOnlineStatus\(['"`][^'`]*replay|confirm\(['"`][^'`]*replay/i);
});

test('un fallo de red tardío no sustituye un reto local ni consume un descenso', async () => {
  const main = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const starts = main.slice(main.indexOf('function start() {'), main.indexOf('function downloadText('));
  const handler = main.slice(main.indexOf("$('#start').onclick = async () => {"), main.indexOf("$('#challenge').onclick = startChallenge;"));

  for (const endChallenge of [false, true, null]) {
    let rejectProbe;
    const probe = new Promise((_, reject) => { rejectProbe = reject; });
    const save = parseSave('{"round":1}');
    const button = {};
    const context = vm.createContext({
      Date, canStartDaily, campaignStartPolicy, dailySeed, dayKey, rankedReplayPending, seedFor, startDaily, startRun,
      $: () => button, cloud: { getLeaderboard: () => probe }, API_URL: 'https://example.invalid',
      load: () => save, update: fn => fn(save), DAILY_LIMIT: true,
      createDaily: () => ({ daily: true }), createGame: () => ({ daily: false }), createWatcher: () => ({}),
      matchMedia: () => ({ matches: true }), helmetMarks: () => 0,
      sfx() {}, setScene() {}, sceneOf() {}, showMenu() {}, setOnlineStatus() {}, showOnlineError() {},
      menu: { classList: { remove() {} } }, touchControls: {}, main: { classList: { add() {} } },
      live: {}, performance: { now: () => 0 }, requestAnimationFrame: () => 1, frame() {},
    });

    vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = null,
      onlineStartPending = false, marking, watcher, pending, lastTime, raf, runGeneration = 0;
      ${starts}\n${handler}`, context);
    const pendingStart = button.onclick();
    if (endChallenge !== null) {
      vm.runInContext('startChallenge()', context);
      assert.equal(vm.runInContext('game.daily', context), true);
      if (endChallenge) vm.runInContext('game = null', context);
    }
    rejectProbe({ code: 'network_error' });
    await pendingStart;
    assert.equal(save.runs, endChallenge === null ? 1 : 0, 'solo un sondeo vigente inicia el descenso');
    assert.equal(vm.runInContext('game?.daily ?? null', context), endChallenge === null ? false : endChallenge ? null : true);
  }
});

test('un sondeo anterior no interfiere con un inicio online pendiente, incluso si este falla', async () => {
      const main = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
      const starts = main.slice(main.indexOf('function start() {'), main.indexOf('function downloadText('));
      const online = main.slice(main.indexOf('async function startOnline() {'), main.indexOf('\nconst oreUrls'));
      const handler = main.slice(main.indexOf("$('#start').onclick = async () => {"), main.indexOf("$('#challenge').onclick = startChallenge;"));

      for (const outcome of ['online', 'error', 'network']) {
        let rejectProbe, resolveCampaign, rejectCampaign;
        const probe = new Promise((_, reject) => { rejectProbe = reject; });
        const campaign = new Promise((resolve, reject) => { resolveCampaign = resolve; rejectCampaign = reject; });
        const save = parseSave(null);
        const button = {};
        const config = { ...save, seed: 1 };
        const context = vm.createContext({
          Date, canStartDaily, campaignStartPolicy, dailySeed, dayKey, parseSave, rankedReplayPending, reconcileCampaignTicket, seedFor, startDaily, startRun, UPGRADES,
          utcDayKey: () => '2026-12-23',
          $: () => button, API_URL: 'https://example.invalid',
          cloud: {
            getLeaderboard: () => probe, getCampaignState: () => campaign,
            startRun: async () => ({ config, day: '2026-12-23', runId: 'test', replay: { maxFrames: 100 } }),
          },
          load: () => save, update: fn => fn(save), DAILY_LIMIT: true, campaignRunUsed: () => false,
          createDaily: () => ({ daily: true }), createGame: () => ({ daily: false }), createWatcher: () => ({}),
          matchMedia: () => ({ matches: true }), helmetMarks: () => 0,
          sfx() {}, setScene() {}, sceneOf() {}, showMenu() {}, refreshStart() {}, setOnlineStatus() {}, showOnlineError() {},
          setRankedRetry() {}, credentialStorage: {}, preparePendingRanked: preparePendingRankedFixture,
          restoreRankedGame: () => ({ daily: false }),
          menu: { classList: { remove() {} } }, touchControls: {}, main: { classList: { add() {} } },
          live: {}, performance: { now: () => 0 }, requestAnimationFrame: () => 1, frame() {},
          MAX_REPLAY_FRAMES: 100, campaignAttemptMessage: '',
        });
        vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = null,
          onlineStartPending = false, marking, watcher, pending, lastTime, raf, runGeneration = 0, cloudSession = 0, cloudAccountToken = 'test',
          cloudCampaign, cloudCampaignMode, campaignRunStatus, campaignStatusCheckedDay;
          function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
          ${starts}\n${online}\n${handler}`, context);
        const pendingProbe = button.onclick();
        vm.runInContext(`cloudAccount = { id: 'A' }`, context);
        const pendingOnline = vm.runInContext('startOnline()', context);
        vm.runInContext('cloudAccount = null', context);
        assert.equal(vm.runInContext('onlineStartPending', context), true);
        vm.runInContext('startChallenge()', context);
        assert.equal(save.daily.day, '', 'el reto no comienza durante el inicio clasificado');
        if (outcome === 'online') {
          rejectProbe({ code: 'network_error' });
          await pendingProbe;
          assert.equal(save.runs, 0, 'el sondeo no debe iniciar una partida local');
          vm.runInContext(`cloudAccount = { id: 'A' }`, context);
          resolveCampaign({});
          await pendingOnline;
          assert.equal(vm.runInContext('Boolean(rankedRun)', context), true);
        } else {
          rejectCampaign(outcome === 'network' ? { code: 'network_error' } : { code: 'ranked_disabled', status: 403 });
          await pendingOnline;
          assert.equal(save.runs, outcome === 'network' ? 1 : 0, 'solo el inicio online puede hacer su propio fallback');
          vm.runInContext('game = null', context);
          rejectProbe({ code: 'network_error' });
          await pendingProbe;
          assert.equal(save.runs, outcome === 'network' ? 1 : 0, 'el sondeo obsoleto no inicia otro descenso');
        }
      }
});

test('una cuenta conectada mientras espera el sondeo invalida el fallback local', async () => {
  const main = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const handler = main.slice(main.indexOf("$('#start').onclick = async () => {"), main.indexOf("$('#challenge').onclick = startChallenge;"));
  let rejectProbe, started = 0;
  const probe = new Promise((_, reject) => { rejectProbe = reject; });
  const button = {};
  const context = vm.createContext({
    $: () => button, campaignStartPolicy, API_URL: 'https://example.invalid',
    cloud: { getLeaderboard: () => probe }, start: () => { started++; }, setOnlineStatus() {},
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = null,
    onlineStartPending = false, runGeneration = 0;\n${handler}`, context);
  const pendingProbe = button.onclick();
  vm.runInContext('cloudAccount = {}', context);
  rejectProbe({ code: 'network_error' });
  await pendingProbe;
  assert.equal(started, 0);
});

test('restaurar campaña durante un reto no reabre el menú', async () => {
  const main = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const restore = main.slice(main.indexOf('async function restoreCampaignState('), main.indexOf('async function refreshCampaignStatusAtUtcChange('));
  let finishCampaign, menuCalls = 0;
  const pending = new Promise(resolve => { finishCampaign = resolve; });
  const context = vm.createContext({
    cloud: { getCampaignState: () => pending, getRunStatus: async () => ({ day: '2026-12-23' }) },
    utcDayKey: () => '2026-12-23', campaignRunUsed: () => false, mergeCampaignRunStatus,
    showMenu: () => { menuCalls++; }, showAccount() {}, setOnlineStatus() {}, showOnlineError() {},
  });
  vm.runInContext(`let game = { daily: true }, cloudCampaignPending = false, campaignRunStatus,
    campaignStatusCheckedDay, cloudCampaign, cloudCampaignMode, cloudAccount = {}, cloudSession = 0, campaignRestore = 0, cloudAccountToken = 'test';
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }\n${restore}`, context);
  const restoring = vm.runInContext('restoreCampaignState()', context);
  assert.equal(menuCalls, 0);
  finishCampaign({});
  await restoring;
  assert.equal(menuCalls, 0);
});
