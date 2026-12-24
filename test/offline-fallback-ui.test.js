import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import {
  canPlay, canPlayDaily, canStartDaily, campaignRunUsed, campaignStartPolicy, dailySeed, dayKey,
  nextRunAt, parseSave, rankedReplayPending, reconcileCampaignTicket, seedFor, shownMark, startDaily, startRun, utcDayKey,
  localCampaignRemaining, rankedCampaignRemaining, campaignRemainingText,
} from '../src/save.js';
import { UPGRADES } from '../src/game.js';
import { preparePendingRankedFixture } from './ranked-ui-fixture.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const today = '2026-12-24';
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [`${today}T12:00:00Z`])); }
}

for (const linked of [false, true]) {
  test(`fallback agotado explica el límite y permite reintentar online (${linked ? 'con' : 'sin'} cuenta)`, async () => {
    const save = parseSave(null), elements = {}, marks = [{ classList: { toggle() {} } }, { classList: { toggle() {} } }];
    save.round = 1;
    let online = false, tickets = 0, message = '';
    const getElement = selector => elements[selector] ??= { firstChild: {}, classList: { add() {}, remove() {} } };
    const network = () => { throw { code: 'network_error' }; };
    const context = vm.createContext({
      Date: FixedDate, canPlay, canPlayDaily, canStartDaily, campaignRunUsed, campaignStartPolicy, dailySeed, dayKey,
      nextRunAt, parseSave, rankedReplayPending, reconcileCampaignTicket, seedFor, shownMark, startDaily, startRun,
      localCampaignRemaining, rankedCampaignRemaining, campaignRemainingText,
      utcDayKey: date => date ? utcDayKey(date) : today, UPGRADES,
      $: getElement, document: { querySelectorAll: () => marks }, API_URL: 'https://example.invalid',
      DAILY_LIMIT: true, challengeIcons: ['open', 'wait'], MAX_REPLAY_FRAMES: 18000,
      load: () => save, update: fn => fn(save),
      cloud: {
        getLeaderboard: async () => { if (!online) network(); return {}; },
        getCampaignState: async () => { if (!online) network(); return {}; },
        startRun: async () => { tickets++; return { day: today, runId: 'ticket', config: { ...parseSave(null), seed: 1 }, replay: { maxFrames: 18000 } }; },
      },
      createGame: () => ({ daily: false }), createDaily: () => ({ daily: true }), createWatcher: () => ({}),
      matchMedia: () => ({ matches: true }), helmetMarks: () => 0,
      setOnlineStatus: text => { message = text; }, showOnlineError: error => { throw error; },
      setRankedRetry() {}, credentialStorage: {}, preparePendingRanked: preparePendingRankedFixture,
      restoreRankedGame: () => ({ daily: false }),
      sfx() {}, setScene() {}, sceneOf() {}, menu: { classList: { remove() {} } },
      touchControls: {}, main: { classList: { add() {} } }, live: {},
      performance: { now: () => 0 }, requestAnimationFrame: () => 1, frame() {},
      campaignAttemptMessage: 'intento consumido',
    });
    vm.runInContext(`let game = null, rankedRun = null, cloudCampaignPending = false, cloudAccount = ${linked ? "{ id: 'A' }" : 'null'},
      onlineStartPending = false, marking, watcher, pending, lastTime, raf, runGeneration = 0, cloudSession = 0,
      cloudAccountToken = 'token', cloudCampaign, cloudCampaignMode = false, campaignRunStatus, campaignStatusCheckedDay, lateDay = '';
      function currentCloudSession(session, token) { return session === cloudSession && token === cloudAccountToken; }
      function showMenu() { refreshStart(load()); }
      ${part('function start() {', 'function downloadText(')}
      ${part('async function startOnline() {', '\nconst oreUrls')}
      ${part('const waitUntil = ', '\nconst challengeIcons')}
      ${part("$('#start').onclick = async () => {", "$('#challenge').onclick = startChallenge;")}`, context);

    await getElement('#start').onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(save.runs, 1);
    save.attempts = 3;
    assert.equal(vm.runInContext('game.daily', context), false);
    vm.runInContext('game = null; showMenu()', context);
    assert.equal(getElement('#start').disabled, false, 'la recuperación online sigue disponible');
    assert.match(getElement('#start').textContent, /límite local alcanzado/i);
    assert.doesNotMatch(getElement('#start').textContent, /\d descensos? restantes?/);
    await getElement('#start').onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(save.runs, 1);
    assert.equal(vm.runInContext('game', context), null);
    assert.match(message, /límite.*local.*alcanzado/i);
    assert.match(context.live.textContent, /límite.*local.*alcanzado/i);

    vm.runInContext('startChallenge()', context);
    assert.equal(vm.runInContext('game.daily', context), true, 'el reto sigue disponible');
    assert.equal(save.daily.day, today);
    vm.runInContext("game = null; cloudAccount = { id: 'A' }; showMenu()", context);
    online = true;
    await getElement('#start').onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tickets, 1, 'el límite local no bloquea la campaña online');
    assert.equal(vm.runInContext('rankedRun.runId', context), 'ticket');
    assert.equal(save.runs, 1);
  });
}
