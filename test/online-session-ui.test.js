import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { parseSave, campaignStartPolicy, reconcileCampaignTicket } from '../src/save.js';
import { UPGRADES } from '../src/game.js';
import { preparePendingRankedFixture } from './ranked-ui-fixture.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const deferred = () => {
  let resolve;
  const promise = new Promise(ok => { resolve = ok; });
  return { promise, resolve };
};

function startHarness(today) {
  const ticket = deferred(), save = parseSave(null), messages = [];
  const context = vm.createContext({
    $: () => null, API_URL: 'https://example.invalid', utcDayKey: () => typeof today === 'function' ? today() : today,
    campaignRunUsed: () => false, campaignStartPolicy, parseSave, reconcileCampaignTicket, UPGRADES,
    cloud: { getCampaignState: async () => ({}), startRun: () => ticket.promise },
    setOnlineStatus: text => messages.push(text), showOnlineError() {}, refreshStart() {}, load: () => save,
    start() {}, createGame: () => ({}), createWatcher: () => ({}), enter() {},
    setRankedRetry() {}, credentialStorage: {}, preparePendingRanked: preparePendingRankedFixture, restoreRankedGame: () => ({}),
    MAX_REPLAY_FRAMES: 100, campaignAttemptMessage: 'intento consumido',
  });
  vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = { id: 'A', alias: 'A' },
    onlineStartPending = false, runGeneration = 0, cloudSession = 0, cloudAccountToken = 'test', cloudCampaign, cloudCampaignMode,
    campaignRunStatus, campaignStatusCheckedDay, watcher, marking, revealedKey = '';
    function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
    ${part('function invalidateCloudSession()', 'function localSaveSnapshot()')}
    ${part('async function startOnline() {', '\nconst oreUrls')}`, context);
  return { context, ticket, save, messages };
}

test('cambiar alias durante el inicio clasificado no cancela ni libera el ticket', async () => {
  const { context, ticket, save } = startHarness('2026-12-23');
  const pending = vm.runInContext('startOnline()', context);
  await new Promise(resolve => setImmediate(resolve));
  vm.runInContext(`showAccount({ id: 'A', alias: 'Nuevo' })`, context);
  assert.equal(vm.runInContext('cloudSession', context), 0);
  assert.equal(vm.runInContext('onlineStartPending', context), true);
  ticket.resolve({ config: { ...save, seed: 1 }, day: '2026-12-23', runId: 'ticket', replay: { maxFrames: 100 } });
  await pending;
  assert.equal(vm.runInContext('rankedRun.runId', context), 'ticket');
});

test('un ticket de ayer recibido después de medianoche no crea partida', async () => {
  let today = '2026-12-23';
  const { context, ticket, save, messages } = startHarness(() => today);
  const pending = vm.runInContext('startOnline()', context);
  await new Promise(resolve => setImmediate(resolve));
  today = '2026-12-24';
  ticket.resolve({ config: { ...save, seed: 1 }, day: '2026-12-23', runId: 'ticket', replay: { maxFrames: 100 } });
  await pending;
  assert.equal(vm.runInContext('game', context), null);
  assert.equal(vm.runInContext('rankedRun', context), null);
  assert.match(messages.at(-1), /guardó/);
  assert.equal(vm.runInContext('onlineStartPending', context), false);
});

test('recuperar un ticket anterior no sustituye el estado UTC de hoy', async () => {
  const { context, ticket, save, messages } = startHarness('2026-12-24');
  vm.runInContext(`campaignRunStatus = { mode: 'campaign', day: '2026-12-24', used: true };
    campaignStatusCheckedDay = '2026-12-24'`, context);
  const pending = vm.runInContext('startOnline(true)', context);
  await new Promise(resolve => setImmediate(resolve));
  ticket.resolve({ config: { ...save, seed: 1 }, day: '2026-12-23', runId: 'ticket', replay: { maxFrames: 100 } });
  await pending;
  assert.equal(vm.runInContext('rankedRun.day', context), '2026-12-23');
  assert.equal(vm.runInContext('campaignRunStatus.day', context), '2026-12-24');
  assert.equal(vm.runInContext('campaignRunStatus.used', context), true);
  assert.equal(vm.runInContext('campaignStatusCheckedDay', context), '2026-12-24');
  assert.match(messages.at(-1), /2026-12-23.*UTC/);
});

test('cambiar la credencial en otra pestaña invalida sesión y recarga cuenta', () => {
  let listener, restored = 0, menus = 0;
  const storage = {};
  const context = vm.createContext({
    credentialStorage: storage, CREDENTIAL_KEY: 'pozo.cloud.credential',
    $: () => null,
    addEventListener: (type, handler) => { if (type === 'storage') listener = handler; },
    restoreCloudAccount: () => { restored++; }, clearCloudConflict() {}, showMenu: () => { menus++; },
  });
  vm.runInContext(`let cloudSession = 0, onlineStartPending = true, cloudCampaignPending = false,
    campaignStatusCheckedDay = '', campaignRunStatus = { used: true }, cloudCampaign = {}, cloudCampaignMode = true,
    cloudAccount = { id: 'old' }, revealedKey = 'old', game = null, ending = null;
    ${part('function invalidateCloudSession()', 'function localSaveSnapshot()')}
    ${part("addEventListener('storage',", '\nshowMenu();')}`, context);
  listener({ key: 'pozo.cloud.credential', storageArea: storage });
  assert.ok(vm.runInContext('cloudSession', context) > 0);
  assert.equal(vm.runInContext('cloudAccount', context), null);
  assert.equal(vm.runInContext('cloudCampaign', context), null);
  assert.equal(vm.runInContext('campaignRunStatus', context), null);
  assert.equal(vm.runInContext('onlineStartPending', context), false);
  assert.equal(restored, 1);
  assert.equal(menus, 1);
  listener({ key: 'pozo', storageArea: storage });
  assert.equal(restored, 1, 'otros cambios no recargan la cuenta');
});
