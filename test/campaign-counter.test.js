import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import {
  campaignRemainingText, campaignRunUsed, campaignStartPolicy, canPlay, canStartDaily, localCampaignRemaining, matchesConfirmedCampaignStatus, mergeCampaignRunStatus,
  parseSave, rankedCampaignRemaining, shownMark, shouldPollCampaignCounter,
} from '../src/save.js';

const day = '2026-12-24';
const status = attempts => ({ mode: 'campaign', day, generation: 4, limit: 3, attempts, used: attempts >= 3 });

test('el contador local respeta los tres intentos y el cambio de día UTC', () => {
  for (const [attempts, remaining, text] of [
    [0, 3, '3 descensos restantes'], [1, 2, '2 descensos restantes'],
    [2, 1, '1 descenso restante'], [3, 0, '0 descensos restantes'],
  ]) {
    const save = parseSave(JSON.stringify({ lastDay: day, attempts }));
    assert.equal(localCampaignRemaining(save, day), remaining);
    assert.equal(campaignRemainingText(remaining), text);
    assert.equal(localCampaignRemaining(save, '2026-12-25'), 3);
    assert.equal(localCampaignRemaining(save, '2026-12-23'), 0);
  }
  assert.equal(localCampaignRemaining(parseSave(null), day), 3);
  assert.equal(localCampaignRemaining(parseSave('{"lastDay":"2026-12-24"}'), day), 2);
  assert.equal(localCampaignRemaining(parseSave(null), 'ayer'), null);
});

test('el contador clasificado solo acepta cupos UTC y generación confirmables', () => {
  for (const attempts of [0, 1, 2, 3]) assert.equal(rankedCampaignRemaining(status(attempts), day, 4), 3 - attempts);
  for (const candidate of [
    null, { ...status(1), day: '2026-12-23' }, { ...status(1), generation: 3 },
    { ...status(1), mode: 'daily' }, { ...status(1), attempts: undefined },
    { ...status(1), limit: 1 }, { ...status(1), used: true },
  ]) assert.equal(rankedCampaignRemaining(candidate, day, 4), null);
  assert.equal(rankedCampaignRemaining(status(1), day, undefined), null);
  assert.equal(matchesConfirmedCampaignStatus(status(1), status(1), day, 4), true);
  assert.equal(matchesConfirmedCampaignStatus(status(1), status(2), day, 4), false);
  assert.equal(matchesConfirmedCampaignStatus(status(3), { ...status(3), attempts: undefined }, day, 4), true);
  assert.equal(matchesConfirmedCampaignStatus(status(3), { ...status(3), attempts: '3' }, day, 4), false);
  assert.equal(campaignRemainingText(2, true), '2 descensos restantes; dato desactualizado');
  assert.equal(campaignRemainingText(0, true), '0 descensos restantes; dato desactualizado');
});

test('un fallo del sondeo marca la cifra online desactualizada hasta volver a confirmarla', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('cloud.confirmCampaignStatus ='), source.indexOf('\nfunction currentCloudSession('));
  const refresh = source.slice(source.indexOf('async function refreshCampaignStatusAtUtcChange('), source.indexOf('function resumeRankedForAccount('));
  const display = source.slice(source.indexOf('function refreshStart('), source.indexOf('\nconst challengeIcons'));
  let now = 0, fail = true, calls = 0;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [`${day}T12:00:00Z`])); } static now() { return now; } }
  const save = parseSave(null), nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { firstChild: {}, classList: { toggle() {} } });
    return nodes.get(selector);
  };
  const cloud = { getRunStatus: async () => {
    calls++;
    if (fail) throw new Error('red');
    return status(2);
  } };
  const context = vm.createContext({
    cloud, Date: Clock, API_URL: 'https://worker.example', utcDayKey: () => day, dayKey: () => day,
    matchesConfirmedCampaignStatus, mergeCampaignRunStatus, campaignRunUsed, canPlay, canStartDaily,
    parseSave, localCampaignRemaining, rankedCampaignRemaining, campaignRemainingText, shownMark,
    rankedReplayPending: () => false, dailyUnlocked: () => true, canStartRankedDaily: () => true,
    loadRankedDailyMarks: () => ({ day: '', today: 0, best: 0 }), nextRunAt: () => new Date(),
    waitUntil: () => '1 h', credentialStorage: {}, DAILY_LIMIT: true, challengeIcons: ['open', 'closed'],
    $: node, document: { querySelectorAll: () => [] }, load: () => save, setOnlineStatus() {}, showOnlineError() {},
  });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'token', cloudAccount = { id: 'a' }, runGeneration = 0;
    let cloudCampaign = { generation: 4, state: {} }, cloudCampaignPending = false, cloudCampaignMode = true, game = null;
    let campaignRunStatus = ${JSON.stringify(status(1))}, campaignStatusCheckedDay = '${day}', campaignStatusRetry = null;
    let rankedRun = null, onlineStartPending = false, lateDay = '';
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${confirm}\n${display}\n${refresh}`, context);
  vm.runInContext(`cloud.confirmCampaignStatus(${JSON.stringify(status(1))}, 1, 'token', 0); refreshStart(null)`, context);
  assert.match(node('#start').textContent, /2 descensos restantes/);
  assert.doesNotMatch(node('#start').textContent, /desactualizado/);
  now += 120_000;
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.match(node('#start').textContent, /2 descensos restantes; dato desactualizado/);
  assert.equal(cloud.campaignCounterRankedDisplayed, true, 'la política offline sigue protegiendo el cupo mostrado');
  assert.equal(vm.runInContext('campaignRunStatus.attempts', context), 1);
  fail = false;
  now += 120_000;
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 2);
  assert.match(node('#start').textContent, /1 descenso restante/);
  assert.doesNotMatch(node('#start').textContent, /desactualizado/);
});

test('un fallo tardío no marca desactualizada una confirmación más reciente', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('cloud.confirmCampaignStatus ='), source.indexOf('\nfunction currentCloudSession('));
  const refresh = source.slice(source.indexOf('async function refreshCampaignStatusAtUtcChange('), source.indexOf('function resumeRankedForAccount('));
  let rejectStatus, now = 0;
  class Clock extends Date { static now() { return now; } }
  const cloud = { getRunStatus: () => new Promise((_resolve, reject) => { rejectStatus = reject; }) };
  const context = vm.createContext({
    cloud, Date: Clock, API_URL: 'https://worker.example', utcDayKey: () => day,
    matchesConfirmedCampaignStatus, mergeCampaignRunStatus, campaignRunUsed,
    refreshStart() {}, load() {}, setOnlineStatus() {},
  });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'token', cloudAccount = { id: 'a' }, runGeneration = 0;
    let cloudCampaign = { generation: 4 }, cloudCampaignPending = false, game = null;
    let campaignRunStatus = ${JSON.stringify(status(1))}, campaignStatusCheckedDay = '${day}', campaignStatusRetry = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${confirm}\n${refresh}`, context);
  vm.runInContext(`cloud.confirmCampaignStatus(${JSON.stringify(status(1))}, 1, 'token', 0)`, context);
  now += 120_000;
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  vm.runInContext(`campaignRunStatus = ${JSON.stringify(status(2))};
    cloud.confirmCampaignStatus(${JSON.stringify(status(2))}, 1, 'token', 0)`, context);
  rejectStatus(new Error('respuesta tardía'));
  await pending;
  assert.equal(cloud.campaignStatusConfirmed.status.attempts, 2);
  assert.notEqual(cloud.campaignStatusConfirmed.stale, true);
});

test('el botón distingue local y clasificado, sin cifras online provisionales ni alterar avisos', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const refresh = source.slice(source.indexOf('function refreshStart('), source.indexOf('\nconst challengeIcons'));
  const nodes = new Map(), save = parseSave(JSON.stringify({ lastDay: day, attempts: 2 }));
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { firstChild: {}, classList: { toggle() {} } });
    return nodes.get(selector);
  };
  const cloud = {};
  let today = day;
  const context = vm.createContext({
    cloud, $: node, document: { querySelectorAll: () => [] }, DAILY_LIMIT: true, challengeIcons: ['open', 'closed'],
    dayKey: () => today, utcDayKey: () => today, load: () => save, parseSave, campaignRunUsed,
    canPlay, canStartDaily, rankedReplayPending: () => false, shownMark, localCampaignRemaining,
    rankedCampaignRemaining, campaignRemainingText, dailyUnlocked: () => true, canStartRankedDaily: () => true,
    loadRankedDailyMarks: () => ({ day: '', today: 0, best: 0 }), nextRunAt: () => new Date(),
    waitUntil: () => '1 h', credentialStorage: {},
  });
  vm.runInContext(`let API_URL = '', cloudAccount = null, cloudCampaignMode = false, cloudCampaign = null;
    let cloudSession = 1, cloudAccountToken = 'token', runGeneration = 0, cloudCampaignPending = false;
    let campaignRunStatus = null, campaignStatusCheckedDay = '', onlineStartPending = false, rankedRun = null, game = null, lateDay = '';
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${refresh}`, context);
  vm.runInContext('refreshStart(null)', context);
  assert.match(node('#start').textContent, /local: 1 descenso restante/);
  vm.runInContext(`API_URL = 'https://worker.example'; cloudAccount = { id: 'a' }; cloudCampaignMode = true;
    cloudCampaign = { generation: 4, state: {} };
    campaignRunStatus = ${JSON.stringify(status(1))}`, context);
  vm.runInContext('refreshStart(null)', context);
  assert.equal(node('#start').textContent, 'Campaña clasificada', 'sin confirmación no se muestra cifra');
  vm.runInContext(`cloud.campaignStatusConfirmed = { status: campaignRunStatus, snapshot: campaignRunStatus,
    session: cloudSession, token: cloudAccountToken, runGeneration }`, context);
  vm.runInContext('refreshStart(null)', context);
  assert.match(node('#start').textContent, /Campaña clasificada.*2 descensos restantes/);
  assert.equal(cloud.campaignCounterRankedDisplayed, true);
  vm.runInContext('cloud.rankedRetryVisible = true; refreshStart(null)', context);
  assert.equal(node('#start').textContent, 'Campaña clasificada', 'una partida pendiente oculta el contador');
  vm.runInContext('cloud.rankedRetryVisible = false', context);
  for (const [attempts, text] of [[0, '3 descensos restantes'], [2, '1 descenso restante'], [3, '0 descensos restantes']]) {
    vm.runInContext(`campaignRunStatus = ${JSON.stringify(status(attempts))};
      cloud.campaignStatusConfirmed = { status: campaignRunStatus, snapshot: campaignRunStatus,
        session: cloudSession, token: cloudAccountToken, runGeneration };
      refreshStart(null)`, context);
    assert.ok(node('#start').textContent.includes(text), text);
  }
  today = '2026-12-25';
  vm.runInContext('refreshStart(null)', context);
  assert.doesNotMatch(node('#start').textContent, /\d descensos? restantes?/);
  today = day;
  vm.runInContext(`campaignRunStatus = ${JSON.stringify(status(1))};
    cloud.campaignStatusConfirmed = { status: campaignRunStatus, snapshot: campaignRunStatus,
      session: cloudSession, token: cloudAccountToken, runGeneration }`, context);
  vm.runInContext('runGeneration++; refreshStart(null)', context);
  assert.equal(node('#start').textContent, 'Campaña clasificada', 'una partida nueva invalida la confirmación');
  vm.runInContext('cloudCampaignPending = true; refreshStart(null)', context);
  assert.equal(node('#start').textContent, 'Cargando progresión clasificada');
  vm.runInContext('cloudCampaignPending = false; rankedRun = {}; refreshStart(null)', context);
  assert.equal(node('#start').textContent, 'Partida online ocupada');
  vm.runInContext('rankedRun = null; cloudCampaignMode = false; cloud.campaignLocalFallback = true; refreshStart(null)', context);
  assert.doesNotMatch(node('#start').textContent, /\d descensos? restantes?/);
  assert.equal(cloud.campaignCounterRankedDisplayed, false);
  today = '2026-12-25';
  vm.runInContext('refreshStart(null)', context);
  assert.doesNotMatch(node('#start').textContent, /\d descensos? restantes?/);
  vm.runInContext('cloud.campaignLocalFallback = false; refreshStart(null)', context);
  assert.doesNotMatch(node('#start').textContent, /\d descensos? restantes?/);
});

test('si se mostró cupo clasificado y cae la red, no se gasta el local sin otra pulsación', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const implementation = source.slice(source.indexOf('async function startOnline() {'), source.indexOf('\nconst oreUrls'));
  let localStarts = 0, message = '';
  const cloud = { campaignCounterRankedDisplayed: true,
    getCampaignState: async () => { throw { code: 'network_error' }; } };
  const context = vm.createContext({
    cloud, API_URL: 'https://worker.example', campaignRunUsed, campaignStartPolicy,
    utcDayKey: () => day, setOnlineStatus: text => { message = text; },
    start: () => { localStarts++; }, refreshStart() {}, load() {},
    deferLocalFallback: () => { cloud.campaignCounterRankedDisplayed = false; message = 'No se ha iniciado ningún descenso'; },
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = { id: 'a' };
    let onlineStartPending = false, runGeneration = 0, cloudSession = 0, cloudAccountToken = 'token';
    let cloudCampaignMode = true, cloudCampaign = { generation: 4 }, campaignRunStatus = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${implementation}`, context);
  await vm.runInContext('startOnline()', context);
  assert.equal(localStarts, 0);
  assert.match(message, /no se ha iniciado/i);
  await vm.runInContext('startOnline()', context);
  assert.equal(localStarts, 1);
});

test('el contador online se recupera tras un reto y refleja intentos de otro dispositivo', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('cloud.confirmCampaignStatus ='), source.indexOf('\nfunction currentCloudSession('));
  const refresh = source.slice(source.indexOf('async function refreshCampaignStatusAtUtcChange('), source.indexOf('function resumeRankedForAccount('));
  let now = 0, calls = 0, attempts = 0;
  class Clock extends Date { static now() { return now; } }
  const cloud = { getRunStatus: async () => { calls++; return status(attempts); } };
  const context = vm.createContext({
    cloud, Date: Clock, API_URL: 'https://worker.example', utcDayKey: () => day,
    matchesConfirmedCampaignStatus, mergeCampaignRunStatus, campaignRunUsed,
    setOnlineStatus() {}, refreshStart() {}, load() {}, showOnlineError() {},
  });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'token', cloudAccount = { id: 'a' }, runGeneration = 0;
    let cloudCampaign = { generation: 4 }, cloudCampaignPending = false, game = null;
    let campaignRunStatus = ${JSON.stringify(status(0))}, campaignStatusCheckedDay = '${day}', campaignStatusRetry = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${confirm}\n${refresh}`, context);
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(cloud.campaignStatusConfirmed.runGeneration, 0);
  vm.runInContext('runGeneration += 2', context); // entrada y salida de un reto
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 2, 'se vuelve a confirmar después del reto');
  assert.equal(cloud.campaignStatusConfirmed.runGeneration, 2);
  attempts = 2;
  now += 119_999;
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 2, 'no sondear cada segundo');
  now++;
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 3);
  assert.equal(cloud.campaignStatusConfirmed.status.attempts, 2);
  assert.equal(rankedCampaignRemaining(cloud.campaignStatusConfirmed.status, day, 4), 1);
});

test('una consulta en vuelo no aplica cupo anterior a un inicio ni duplica el cambio de día', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('cloud.confirmCampaignStatus ='), source.indexOf('\nfunction currentCloudSession('));
  const refresh = source.slice(source.indexOf('async function refreshCampaignStatusAtUtcChange('), source.indexOf('function resumeRankedForAccount('));
  let resolveStatus, calls = 0;
  const cloud = { getRunStatus: () => { calls++; return new Promise(resolve => { resolveStatus = resolve; }); } };
  const context = vm.createContext({
    cloud, API_URL: 'https://worker.example', utcDayKey: () => day,
    matchesConfirmedCampaignStatus, mergeCampaignRunStatus, campaignRunUsed,
    setOnlineStatus() {}, refreshStart() {}, load() {}, showOnlineError() {},
  });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'token', cloudAccount = { id: 'a' }, runGeneration = 0;
    let cloudCampaign = { generation: 4 }, cloudCampaignPending = false, game = null;
    let campaignRunStatus = ${JSON.stringify(status(0))}, campaignStatusCheckedDay = '2026-12-23', campaignStatusRetry = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${confirm}\n${refresh}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(calls, 1);
  vm.runInContext(`runGeneration++; campaignRunStatus = ${JSON.stringify(status(2))}`, context);
  resolveStatus(status(0));
  await pending;
  assert.equal(vm.runInContext('campaignRunStatus.attempts', context), 2);
  assert.equal(cloud.campaignStatusConfirmed, undefined);
  const next = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  resolveStatus(status(2));
  await next;
  assert.equal(cloud.campaignStatusConfirmed.status.attempts, 2);
});

test('un resultado que llega a pestaña oculta no lanza restauraciones ni sondeos extra', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const refresh = source.slice(source.indexOf('async function refreshCampaignStatusAtUtcChange('), source.indexOf('function resumeRankedForAccount('));
  let resolveStatus, calls = 0, restores = 0, inView = true;
  const document = { hidden: false }, menu = { hidden: false };
  const cloud = { getRunStatus: () => { calls++; return new Promise(resolve => { resolveStatus = resolve; }); } };
  const context = vm.createContext({
    cloud, document, menu, API_URL: 'https://worker.example', utcDayKey: () => day,
    mergeCampaignRunStatus, campaignRunUsed, restoreCampaignState: () => { restores++; },
    campaignCounterIsVisible: () => inView,
  });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'token', cloudAccount = { id: 'a' }, runGeneration = 0;
    let cloudCampaign = { generation: 4 }, cloudCampaignPending = false;
    let campaignRunStatus = ${JSON.stringify(status(0))}, campaignStatusCheckedDay = '${day}', campaignStatusRetry = null;
    function currentCloudSession() { return true; }
    ${refresh}`, context);
  const pending = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  document.hidden = true;
  resolveStatus({ ...status(0), generation: 5 });
  await pending;
  assert.equal(calls, 1);
  assert.equal(restores, 0);
  document.hidden = false;
  const second = vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  inView = false;
  resolveStatus({ ...status(0), generation: 5 });
  await second;
  assert.equal(calls, 2);
  assert.equal(restores, 0, 'desplazarse fuera del contador también evita restauraciones');
});

test('el sondeo periódico solo se activa con el contador clasificado visible en primer plano', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const interval = source.slice(source.indexOf('function campaignCounterIsVisible()'), source.indexOf("addEventListener('storage'"));
  let tick, calls = 0;
  const cloud = {}, document = { hidden: false, documentElement: { clientWidth: 400, clientHeight: 700 } };
  let bounds = { top: 100, bottom: 150, left: 10, right: 200 };
  const menu = { hidden: false, getBoundingClientRect: () => ({ top: 50, bottom: 600, left: 0, right: 400 }) };
  const context = vm.createContext({
    cloud, document, menu, API_URL: 'https://worker.example', shouldPollCampaignCounter,
    $: () => ({ getBoundingClientRect: () => bounds }),
    setInterval: fn => { tick = fn; }, refreshStart() {}, load() {},
    refreshCampaignStatusAtUtcChange: () => { calls++; }, refreshDailyRunStatus() {},
    localProgressFence: () => '', progressLeaseReady: () => true,
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudAccount = { id: 'a' }, cloudCampaignMode = true;
    let cloudCampaign = { generation: 4 }, cloudCampaignPending = false, onlineStartPending = false;
    ${interval}`, context);
  tick();
  assert.equal(calls, 1);
  document.hidden = true; tick();
  document.hidden = false; menu.hidden = true; tick();
  menu.hidden = false;
  bounds = { top: 610, bottom: 660, left: 10, right: 200 }; tick();
  bounds = { top: 100, bottom: 150, left: 10, right: 200 };
  vm.runInContext('game = {}', context); tick();
  vm.runInContext('game = null; rankedRun = {}', context); tick();
  vm.runInContext('rankedRun = null; cloud.rankedRetryVisible = true', context); tick();
  vm.runInContext('cloud.rankedRetryVisible = false; cloudCampaignPending = true', context); tick();
  assert.equal(calls, 1);
});

test('una consulta anterior al inicio no confirma la cifra provisional ni borra una confirmación más reciente', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('cloud.confirmCampaignStatus ='), source.indexOf('\nfunction currentCloudSession('));
  const cloud = {}, context = vm.createContext({ cloud, utcDayKey: () => day, matchesConfirmedCampaignStatus });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'token', runGeneration = 0;
    let cloudCampaign = { generation: 4 }, campaignRunStatus = ${JSON.stringify(status(0))};
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${confirm}`, context);
  vm.runInContext(`cloud.confirmCampaignStatus(${JSON.stringify(status(0))}, 1, 'token', 0)`, context);
  assert.equal(cloud.campaignStatusConfirmed.status.attempts, 0);
  vm.runInContext(`runGeneration = 1; campaignRunStatus = ${JSON.stringify(status(1))};
    cloud.confirmCampaignStatus(${JSON.stringify(status(0))}, 1, 'token', 0)`, context);
  assert.equal(cloud.campaignStatusConfirmed.runGeneration, 0);
  vm.runInContext(`cloud.confirmCampaignStatus(${JSON.stringify(status(1))}, 1, 'token', 1)`, context);
  assert.equal(cloud.campaignStatusConfirmed.status.attempts, 1);
  vm.runInContext(`cloud.confirmCampaignStatus(${JSON.stringify(status(0))}, 1, 'token', 0)`, context);
  assert.equal(cloud.campaignStatusConfirmed.status.attempts, 1, 'la respuesta obsoleta no borra el dato nuevo');
  vm.runInContext(`cloud.confirmCampaignStatus(${JSON.stringify(status(0))}, 1, 'token', 1)`, context);
  assert.equal(cloud.campaignStatusConfirmed, null, 'una respuesta incompatible no confirma un contador');
});

test('la restauración marca solo respuestas del cupo recibidas sin otro inicio concurrente', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('cloud.confirmCampaignStatus ='), source.indexOf('\nfunction currentCloudSession('));
  const restore = source.slice(source.indexOf('async function restoreCampaignState('), source.indexOf('async function refreshCampaignStatusAtUtcChange('));
  let resolveStatus;
  const cloud = {
    getCampaignState: async () => ({ generation: 4, state: {} }),
    getRunStatus: () => new Promise(resolve => { resolveStatus = resolve; }),
  };
  const context = vm.createContext({
    cloud, utcDayKey: () => day, matchesConfirmedCampaignStatus, mergeCampaignRunStatus, campaignRunUsed,
    setOnlineStatus() {}, showOnlineError() {}, showMenu() {}, showAccount() {},
  });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'token', cloudAccount = { id: 'a' }, runGeneration = 0;
    let cloudCampaign = { generation: 4 }, campaignRunStatus = null, campaignStatusCheckedDay = '';
    let campaignRestore = 0, cloudCampaignMode = false, cloudCampaignPending = false, game = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${confirm}\n${restore}`, context);
  let pending = vm.runInContext("restoreCampaignState('token')", context);
  resolveStatus(status(1));
  await pending;
  assert.equal(cloud.campaignStatusConfirmed.status.attempts, 1);
  pending = vm.runInContext("restoreCampaignState('token')", context);
  vm.runInContext(`runGeneration++; campaignRunStatus = ${JSON.stringify(status(2))}`, context);
  resolveStatus(status(1));
  await pending;
  assert.equal(cloud.campaignStatusConfirmed.runGeneration, 0, 'la petición anterior no confirma el nuevo estado');
  assert.notEqual(cloud.campaignStatusConfirmed.snapshot, vm.runInContext('campaignRunStatus', context));
});

test('el sondeo confirma cero tras un rechazo sin atribuirle una cifra inventada', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const confirm = source.slice(source.indexOf('cloud.confirmCampaignStatus ='), source.indexOf('\nfunction currentCloudSession('));
  const refresh = source.slice(source.indexOf('async function refreshCampaignStatusAtUtcChange('), source.indexOf('function resumeRankedForAccount('));
  const cloud = { getRunStatus: async () => status(3) };
  const context = vm.createContext({
    cloud, API_URL: 'https://worker.example', utcDayKey: () => day, matchesConfirmedCampaignStatus,
    mergeCampaignRunStatus, campaignRunUsed, setOnlineStatus() {}, showOnlineError() {}, refreshStart() {}, load() {},
  });
  vm.runInContext(`let cloudSession = 1, cloudAccountToken = 'token', cloudAccount = { id: 'a' }, runGeneration = 0;
    let cloudCampaign = { generation: 4 }, cloudCampaignPending = false, game = null;
    let campaignRunStatus = { mode: 'campaign', day: '${day}', generation: 4, used: true };
    let campaignStatusCheckedDay = '${day}', campaignStatusRetry = null;
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${confirm}\n${refresh}`, context);
  await vm.runInContext('refreshCampaignStatusAtUtcChange()', context);
  assert.equal(cloud.campaignStatusConfirmed.status.attempts, 3);
  assert.equal(rankedCampaignRemaining(cloud.campaignStatusConfirmed.status, day, 4), 0);
});

test('la recuperación pendiente conserva sus controles y oculta el contador', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const retry = source.slice(source.indexOf('const setRankedRetry ='), source.indexOf('\nconst errorText'));
  const cloud = {}, nodes = new Map([
    ['#ranked-retry', { hidden: true }], ['#ranked-export', { hidden: true }],
  ]);
  const context = vm.createContext({ cloud, $: selector => nodes.get(selector) });
  vm.runInContext(`${retry}\nsetRankedRetry(true)`, context);
  assert.equal(cloud.rankedRetryVisible, true);
  assert.equal(nodes.get('#ranked-retry').hidden, false);
  assert.equal(nodes.get('#ranked-export').hidden, false);
  vm.runInContext('setRankedRetry(false)', context);
  assert.equal(cloud.rankedRetryVisible, false);
  assert.equal(nodes.get('#ranked-retry').hidden, true);
  assert.equal(nodes.get('#ranked-export').hidden, true);
});
