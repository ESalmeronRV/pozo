import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createGame, restoreSegmentedRankedGame, rankedCheckpoint, step, stepRanked, STEP, UPGRADES, bossAwake, doorNear } from '../src/game.js';
import { appendSegmentedInput, loadPendingRanked, savePendingRanked, syncRankedSegment, rankedNoticeShouldClear } from '../src/save.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const frame = source.slice(source.indexOf('function frame(time) {'), source.indexOf('\n// ▶ EMPIEZA LA MUERTE'));
const sync = source.slice(source.indexOf('async function syncSegmentedRun('), source.indexOf('\nasync function finishSegmentedRun('));
const notice = source.slice(source.indexOf('function rankedLiveNotice('), source.indexOf('\nasync function syncSegmentedRun('));
const config = {
  seed: 5, levels: Object.fromEntries(Object.keys(UPGRADES).map(key => [key, 0])),
  relics: [], round: 0, gifts: [], seal: false, open: false, lift: false,
};

test('the game records keyboard or touch input before stepping and pauses when storage fills', () => {
  let value = null, fail = false, message = '', input = { left: true }, sends = 0;
  const storage = {
    getItem: () => value,
    setItem: (key, text) => { if (fail) throw new Error('quota'); value = text; },
  };
  const record = {
    protocol: 2, runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountId: 'a', mode: 'campaign',
    config, day: '2026-01-01', cursor: 0, checkpoint: null, inputs: '', inflight: null, result: null,
  };
  savePendingRanked(storage, record);
  const game = createGame(config.seed, config.levels, config.relics, config);
  const context = vm.createContext({
    tutorialPaused: false,
    initialGame: game, initialRun: { protocol: 2, record, accountId: 'a', session: 0 },
    credentialStorage: storage, appendSegmentedInput, STEP, step, stepRanked, bossAwake, doorNear,
    readInput: () => input, currentCloudSession: () => true,
    rankedLiveNotice: text => { message = text; }, syncSegmentedRun: () => { sends++; },
    setOnlineStatus() {}, setScene() {}, setDoor() {}, draw() {}, sceneOf() {}, sfx() {},
    requestAnimationFrame: () => 1, live: {},
  });

  vm.runInContext(`let game = initialGame, rankedRun = initialRun, watcher = { before() {}, after() { return []; } },
    cloudAccount = { id: 'a' }, cloudSession = 0, cloudAccountToken = 'key',
    lastTime = 0, pending = 0, raf = 0, dying = null, marking = null, viewHeight = 640;
    ${frame}`, context);
  vm.runInContext('frame(40)', context);
  input = { right: true, jet: true };
  vm.runInContext('frame(80)', context);
  const saved = loadPendingRanked(storage, 'a');
  assert.match(saved.inputs, /^1+6+$/);
  assert.equal(restoreSegmentedRankedGame('campaign', config, null, saved.inputs).x, game.x);
  assert.ok(sends > 0);
  const before = { x: game.x, y: game.y, oxygen: game.oxygen };
  fail = true;
  vm.runInContext('frame(120)', context);
  assert.deepEqual({ x: game.x, y: game.y, oxygen: game.oxygen }, before);
  assert.deepEqual(loadPendingRanked(storage, 'a'), saved);
  assert.match(message, /pausa/i);
});

test('a network failure does not pause a descent while inputs can still be stored', async () => {
  let value = null, message = '';
  const storage = { getItem: () => value, setItem: (key, text) => { value = text; } };
  const record = {
    protocol: 2, runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountId: 'a', mode: 'campaign',
    config, day: '2026-01-01', cursor: 0, checkpoint: null, inputs: '0'.repeat(125),
    inflight: { offset: 0, inputs: '0'.repeat(125), final: false }, result: null,
  };
  savePendingRanked(storage, record);
  const game = restoreSegmentedRankedGame('campaign', config, null, record.inputs);
  const context = vm.createContext({
    tutorialPaused: false,
    initialGame: game, initialRun: { protocol: 2, record, accountId: 'a', session: 0 },
    credentialStorage: storage, appendSegmentedInput, STEP, step, stepRanked, bossAwake, doorNear,
    RANKED_BLOCK_FRAMES: 125, readInput: () => ({ left: true }), currentCloudSession: () => true,
    syncRankedSegment: async () => { throw { code: 'network_error' }; },
    rankedLiveNotice: text => { message = text; }, setOnlineStatus: text => { message = text; },
    setScene() {}, setDoor() {}, draw() {}, sceneOf() {}, sfx() {},
    requestAnimationFrame: () => 1, live: {}, cloud: {},
  });
  vm.runInContext(`let game = initialGame, rankedRun = initialRun, watcher = { before() {}, after() { return []; } },
    cloudAccount = { id: 'a' }, cloudSession = 0, cloudAccountToken = 'key',
    lastTime = 0, pending = 0, raf = 0, dying = null, marking = null, viewHeight = 640;
    ${sync}
    ${frame}`, context);
  await vm.runInContext('syncSegmentedRun(rankedRun)', context);
  assert.equal(vm.runInContext('Boolean(rankedRun.storageBlocked)', context), false);
  assert.match(message, /continúa/);
  vm.runInContext('frame(40)', context);
  assert.ok(loadPendingRanked(storage, 'a').inputs.length > 125);
});

function storageFailureHarness(failure) {
  let value = null, maxSize = Infinity, status = '', released = 0, posts = 0, writes = 0;
  const record = {
    protocol: 2, runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountId: 'a', mode: 'campaign',
    config, day: '2026-01-01', cursor: 0, checkpoint: null, inputs: '0'.repeat(125),
    inflight: failure === 'ack' ? { offset: 0, inputs: '0'.repeat(125), final: false } : null,
    result: null,
  };
  const storage = {
    getItem: () => value,
    setItem: (key, text) => {
      writes++;
      const saved = JSON.parse(text);
      if (text.length > maxSize || (failure === 'stage' && saved.inflight && !record.inflight)
        || (failure === 'ack' && saved.cursor > 0)) throw new Error('quota');
      value = text;
    },
  };
  savePendingRanked(storage, record);
  const game = restoreSegmentedRankedGame('campaign', config, null, record.inputs);
  const paragraph = {}, overlay = { hidden: true, querySelector: () => paragraph };
  const context = vm.createContext({
    tutorialPaused: false,
    initialGame: game, initialRun: { protocol: 2, record, runId: record.runId, accountId: 'a', session: 0 },
    credentialStorage: storage, appendSegmentedInput, syncRankedSegment, rankedNoticeShouldClear,
    STEP, step, stepRanked, bossAwake, doorNear, RANKED_BLOCK_FRAMES: 125,
    readInput: () => ({ left: true }), currentCloudSession: () => true,
    $: () => overlay, releaseAll: () => { released++; },
    setOnlineStatus: text => { status = text; }, setRankedRetry() {},
    cloud: {
      postRankedSegment: async () => {
        posts++;
        return { mode: 'campaign', day: record.day, offset: 0, nextOffset: 125, classification: 'segment-verified' };
      },
      getRankedSegments: async () => ({
        mode: 'campaign', day: record.day, offset: 125, checkpoint: 'x'.repeat(4096), outcome: null,
      }),
    },
    setScene() {}, setDoor() {}, draw() {}, sceneOf() {}, sfx() {},
    requestAnimationFrame: () => 1, live: {},
  });
  vm.runInContext(`let game = initialGame, rankedRun = initialRun, watcher = { before() {}, after() { return []; } },
    cloudAccount = { id: 'a' }, cloudSession = 0, cloudAccountToken = 'key',
    lastTime = 0, pending = 0, raf = 0, dying = null, marking = null, viewHeight = 640;
    ${notice}
    ${sync}
    ${frame}`, context);
  return {
    context, game, overlay, storage, record, paragraph,
    get status() { return status; }, get released() { return released; },
    get posts() { return posts; }, get writes() { return writes; },
    fill() { maxSize = value.length; },
  };
}

for (const failure of ['stage', 'ack']) test(`a ${failure} write failure keeps playing without a false pause`, async () => {
  const h = storageFailureHarness(failure);
  await vm.runInContext('syncSegmentedRun(rankedRun)', h.context);
  const saved = loadPendingRanked(h.storage, 'a');
  const attempts = h.writes, posts = h.posts;
  assert.equal(h.overlay.hidden, true);
  assert.equal(h.released, 0);
  assert.equal(vm.runInContext('Boolean(rankedRun.storageBlocked)', h.context), false);
  assert.match(h.status, /continúa/i);
  vm.runInContext('frame(20)', h.context);
  const after = loadPendingRanked(h.storage, 'a');
  assert.equal(after.inputs, saved.inputs + '1');
  assert.deepEqual(after.inflight, saved.inflight);
  assert.equal(h.writes, attempts + 1); // No vuelve a preparar ni enviar durante el backoff.
  assert.equal(h.posts, posts);
  assert.equal(h.overlay.hidden, true);
  assert.equal(rankedCheckpoint(h.game), rankedCheckpoint(
    restoreSegmentedRankedGame('campaign', config, null, after.inputs),
  ));
});

test('after an acknowledgement failure, inability to save the next input really pauses before stepping', async () => {
  const h = storageFailureHarness('ack');
  await vm.runInContext('syncSegmentedRun(rankedRun)', h.context);
  const saved = loadPendingRanked(h.storage, 'a');
  const before = rankedCheckpoint(h.game);
  h.fill();
  vm.runInContext('frame(20)', h.context);
  assert.equal(h.overlay.hidden, false);
  assert.match(h.paragraph.textContent, /pausa/i);
  assert.equal(h.released, 1);
  assert.equal(vm.runInContext('rankedRun.storageBlocked', h.context), true);
  assert.equal(rankedCheckpoint(h.game), before);
  assert.deepEqual(loadPendingRanked(h.storage, 'a'), saved);
});

for (const inflight of [false, true]) test(`quota recovery tests the next input with inflight=${inflight}`, () => {
  let value = null, limit = Infinity, message = '';
  const storage = {
    getItem: () => value,
    setItem: (key, text) => { if (text.length > limit) throw new Error('quota'); value = text; },
  };
  const record = {
    protocol: 2, runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountId: 'a', mode: 'campaign',
    config, day: '2026-01-01', cursor: 0, checkpoint: null, inputs: '0'.repeat(125),
    inflight: inflight ? { offset: 0, inputs: '0'.repeat(125), final: false } : null, result: null,
  };
  savePendingRanked(storage, record);
  limit = value.length;
  const game = restoreSegmentedRankedGame('campaign', config, null, record.inputs);
  const context = vm.createContext({
    tutorialPaused: false,
    initialGame: game, initialRun: { protocol: 2, record, accountId: 'a', session: 0 },
    credentialStorage: storage, appendSegmentedInput, STEP, step, stepRanked, bossAwake, doorNear,
    readInput: () => ({ left: true }), currentCloudSession: () => true,
    rankedLiveNotice: text => { message = text; }, syncSegmentedRun() {}, setOnlineStatus() {},
    setScene() {}, setDoor() {}, draw() {}, sceneOf() {}, sfx() {},
    requestAnimationFrame: () => 1, live: {},
  });
  vm.runInContext(`let game = initialGame, rankedRun = initialRun, watcher = { before() {}, after() { return []; } },
    cloudAccount = { id: 'a' }, cloudSession = 0, cloudAccountToken = 'key',
    lastTime = 0, pending = 0, raf = 0, dying = null, marking = null, viewHeight = 640;
    ${frame}`, context);
  vm.runInContext('frame(40)', context);
  assert.equal(vm.runInContext('rankedRun.storageBlocked', context), true);
  assert.match(message, /pausa/i);
  const checkpoint = rankedCheckpoint(game);
  savePendingRanked(storage, record); // El registro actual cabe, pero la siguiente entrada no.
  vm.runInContext('frame(80)', context);
  assert.equal(vm.runInContext('rankedRun.storageBlocked', context), true);
  assert.equal(rankedCheckpoint(game), checkpoint);
  assert.deepEqual(loadPendingRanked(storage, 'a'), record);
  limit += 100;
  vm.runInContext('frame(100)', context);
  const recovered = loadPendingRanked(storage, 'a');
  assert.equal(recovered.inputs.length, 126);
  assert.deepEqual(recovered.inflight, record.inflight);
  assert.equal(vm.runInContext('rankedRun.storageBlocked', context), false);
  assert.equal(rankedCheckpoint(game), rankedCheckpoint(
    restoreSegmentedRankedGame('campaign', config, null, recovered.inputs),
  ));
});

test('returning from the menu keeps the recovered descent paused until an input is saved', async () => {
  const handlerSource = source.slice(source.indexOf("$('#ranked-retry')?.addEventListener"),
    source.indexOf("$('#ranked-pause-menu')?.addEventListener"));
  let handler, notice = '', entered = false;
  const run = {
    protocol: 2, accountId: 'a', storageBlocked: true, mode: 'campaign', config,
    record: { checkpoint: null, inputs: '' },
  };
  const context = vm.createContext({
    run, $: () => ({ addEventListener: (event, fn) => { handler = fn; } }),
    retryRankedForAccount: async () => {}, currentCloudSession: () => true,
    claimRankedFirstDescent: () => false,
    restoreSegmentedRankedGame: () => ({ over: false }), createWatcher: () => ({}),
    setRankedRetry() {}, enter: () => { entered = true; }, rankedLiveNotice: text => { notice = text; },
  });
  vm.runInContext(`let rankedRun = run, cloudAccount = { id: 'a' }, cloudSession = 0,
    cloudAccountToken = 'key', game = null, watcher; ${handlerSource}`, context);
  await handler();
  assert.equal(entered, true);
  assert.equal(run.storageBlocked, true);
  assert.match(notice, /pausa/i);
});

test('a stale campaign conflict pauses without discarding its queued segment', async () => {
  let value = null, message = '';
  const storage = { getItem: () => value, setItem: (key, text) => { value = text; } };
  const record = {
    protocol: 2, runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountId: 'a', mode: 'campaign',
    config, day: '2026-01-01', cursor: 0, checkpoint: null, inputs: '0'.repeat(125),
    inflight: { offset: 0, inputs: '0'.repeat(125), final: false }, result: null,
  };
  savePendingRanked(storage, record);
  const context = vm.createContext({
    initialRun: { protocol: 2, record, accountId: 'a', session: 0 }, credentialStorage: storage,
    currentCloudSession: () => true, RANKED_BLOCK_FRAMES: 125,
    syncRankedSegment: async () => { throw { code: 'stale_campaign_state', status: 409 }; },
    rankedLiveNotice: text => { message = text; }, setRankedRetry() {}, setOnlineStatus() {},
  });
  vm.runInContext(`let rankedRun = initialRun, cloudAccount = { id: 'a' }, cloudSession = 0, cloudAccountToken = 'key'; ${sync}`, context);
  await vm.runInContext('syncSegmentedRun(rankedRun)', context);
  assert.equal(vm.runInContext('rankedRun.conflict', context), true);
  assert.deepEqual(loadPendingRanked(storage, 'a'), record);
  assert.match(message, /pausa/i);
});

test('a forged locally persisted outcome is not shown or discarded', async () => {
  const finish = source.slice(source.indexOf('async function finishSegmentedRun('), source.indexOf('\nasync function finishRankedRun('));
  let value = null, finished = false, message = '';
  const storage = { getItem: () => value, setItem: (key, text) => { value = text; } };
  const record = {
    protocol: 2, runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accountId: 'a', mode: 'campaign',
    config, day: '2026-01-01', cursor: 1, checkpoint: null, inputs: '', inflight: null,
    result: { outcome: { depth: 9999 } },
  };
  savePendingRanked(storage, record);
  const context = vm.createContext({
    initialRun: { protocol: 2, record, runId: record.runId, accountId: 'a', session: 0, mode: record.mode, day: record.day },
    cloud: { getRankedSegments: async () => ({
      mode: 'campaign', day: record.day, offset: 1, checkpoint: null, outcome: { depth: 10 },
    }) },
    currentCloudSession: () => true, setRankedRetry() {},
    rankedLiveNotice: text => { message = text; },
    finishRankedRun: async () => { finished = true; },
  });
  vm.runInContext(`let rankedRun = initialRun, cloudAccount = { id: 'a' }, cloudSession = 0, cloudAccountToken = 'key'; ${finish}`, context);
  await vm.runInContext('finishSegmentedRun(rankedRun)', context);
  assert.equal(finished, false);
  assert.equal(vm.runInContext('rankedRun.conflict', context), true);
  assert.deepEqual(loadPendingRanked(storage, 'a'), record);
  assert.match(message, /no coinciden/);
});

test('space activates the pause-menu button without moving the miner', () => {
  const keydown = source.slice(source.indexOf("addEventListener('keydown'"), source.indexOf("addEventListener('keyup'"));
  let handler, prevented = false;
  const context = vm.createContext({ tutorialPaused: false, addEventListener: (name, fn) => { handler = fn; } });
  vm.runInContext(`const KEYS = { Space: 'jet' }, keys = new Set();
    let game = {}, ending = null, dying = null, marking = null, held = false;
    const onSound = e => Boolean(e.target.closest?.('#sound'));
    ${keydown}`, context);
  handler({
    target: { closest: selector => selector === '#ranked-pause' }, code: 'Space', key: ' ',
    preventDefault: () => { prevented = true; },
  });
  assert.equal(prevented, false);
  assert.equal(vm.runInContext('keys.size', context), 0);
});
