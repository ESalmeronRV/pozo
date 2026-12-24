import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient, CloudError } from '../src/cloud.js';
import { loadPendingRanked, savePendingRanked, syncRankedSegment, matchesRankedCheckpoint } from '../src/save.js';
import worker from '../worker/index.js';
import { fixture, token, runId } from './replay-block-fixture.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const sync = part('async function syncSegmentedRun(', '\nasync function finishSegmentedRun(');
const finish = part('async function finishSegmentedRun(', '\nasync function finishRankedRun(');
const resume = part('function resumeRankedForAccount(', 'async function restoreCloudAccount(');
const handlers = part("$('#ranked-retry')?.addEventListener", "$('#ranked-export')?.addEventListener");
const exportHandler = part("$('#ranked-export')?.addEventListener", "$('#journal summary').onclick");

function storage() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem(key, value) { if (this.fail) throw new Error('quota'); data.set(key, value); },
  };
}
function record(config, inputs) {
  return { protocol: 2, accountId: 'public-a', runId, mode: 'campaign', day: '2026-01-01',
    config, cursor: 0, checkpoint: null, inputs, inflight: null, result: null };
}

test('JSON final truncado tras confirmar en servidor se reintenta con el mismo segmento', async () => {
  const { db, sql, replay } = await fixture('campaign');
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const store = storage();
  let finalPosts = 0, completed = 0, now = 1000;
  let resolveFinished;
  const finished = new Promise(resolve => { resolveFinished = resolve; });
  const sent = [];
  const api = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async (url, init) => {
      const body = init.method === 'POST' ? JSON.parse(init.body) : null;
      const response = await worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' });
      if (body?.final) {
        sent.push(body);
        if (++finalPosts === 1) return new Response('{"classification":', { status: 200 });
      }
      return response;
    },
  });
  const run = { protocol: 2, record: record(config, replay), ended: true, runId,
    session: 0, accountId: 'public-a', mode: 'campaign', day: '2026-01-01' };
  savePendingRanked(store, run.record);
  while (run.record.inputs.length > 125) {
    // Los bloques previos no son finales aunque la simulación ya haya terminado.
    await syncRankedSegment({ storage: store, owner: run, current: () => true,
      post: segment => api.postRankedSegment(runId, segment, token),
      get: () => api.getRankedSegments(runId, token) });
  }
  const context = vm.createContext({
    initialRun: run, Date: { now: () => now }, RANKED_BLOCK_FRAMES: 125,
    syncRankedSegment, credentialStorage: store, cloud: api, currentCloudSession: () => true,
    rankedLiveNotice() {}, setOnlineStatus() {}, setRankedRetry() {}, queueMicrotask,
    finishRankedRun: async () => { completed++; resolveFinished(); },
  });
  vm.runInContext(`let rankedRun = initialRun, cloudAccount = { id: 'public-a' },
    cloudSession = 0, cloudAccountToken = ${JSON.stringify(token)}; ${sync} ${finish}`, context);
  await vm.runInContext('syncSegmentedRun(rankedRun)', context);
  const saved = loadPendingRanked(store, 'public-a');
  assert.ok(saved.inflight?.final);
  assert.equal(Boolean(run.conflict), false);
  assert.ok(sql.prepare('SELECT completed_at FROM runs').get().completed_at);
  now += 5001;
  await vm.runInContext('syncSegmentedRun(rankedRun)', context);
  await finished;
  assert.equal(finalPosts, 2);
  assert.deepEqual(sent[1], sent[0]);
  assert.equal(completed, 1);
  assert.equal(loadPendingRanked(store, 'public-a').result.classification, 'server-replayed');
});

test('solo JSON de éxito ilegible es reintentable; no se ocultan errores HTTP o respuestas inválidas', async () => {
  const { sql } = await fixture('campaign');
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const store = storage(), saved = record(config, '0'.repeat(125));
  savePendingRanked(store, saved);
  const owner = { record: saved, ended: false };
  const ack = { mode: saved.mode, day: saved.day, offset: 0, nextOffset: 125, classification: 'segment-verified' };
  const exchange = (post, get) => syncRankedSegment({ storage: store, owner, current: () => true, post, get });
  const truncated = status => new CloudError('invalid_response', { status, cause: new SyntaxError('JSON incompleto') });
  await assert.rejects(exchange(async () => { throw truncated(401); }, async () => {}), { code: 'invalid_response', status: 401 });
  await assert.rejects(exchange(async () => { throw new CloudError('invalid_response'); }, async () => {}), { code: 'invalid_response' });
  await assert.rejects(exchange(async () => ack, async () => { throw truncated(200); }), /network_error/);
  assert.deepEqual(loadPendingRanked(store, 'public-a'), owner.record);
  assert.equal(owner.record.cursor, 0);
  assert.equal(owner.record.inflight.inputs, saved.inputs);
});

test('conflicto con entradas insuficientes conserva Guardar copia tras volver al menú y reintentar', async () => {
  const { db, sql } = await fixture('campaign');
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  let posts = 0;
  const api = new CloudClient({ baseUrl: 'https://worker.example',
    fetchImpl: (url, init) => {
      if (init.method === 'POST') posts++;
      return worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' });
    } });
  await api.postRankedSegment(runId, { offset: 0, inputs: '0'.repeat(125), final: false }, token);
  const store = storage(), saved = record(config, '1'.repeat(10));
  savePendingRanked(store, saved);
  assert.equal(matchesRankedCheckpoint(saved, await api.getRankedSegments(runId, token)), false);
  const run = { protocol: 2, record: saved, ended: false, conflict: true, persisted: true,
    accountId: 'public-a', session: 0, mode: 'campaign', day: saved.day };
  const buttons = {}, handlersById = {};
  const context = vm.createContext({
    initialRun: run, credentialStorage: store, cloud: api, syncRankedSegment,
    RANKED_BLOCK_FRAMES: 125, currentCloudSession: () => true,
    $: selector => ({ addEventListener: (event, handler) => { handlersById[selector] = handler; } }),
    setRankedRetry: visible => { buttons.retry = visible; buttons.backup = visible; },
    setOnlineStatus() {}, rankedLiveNotice() {}, cancelAnimationFrame() {}, releaseAll() {}, returnToMenu() {},
    finishRankedRun() {}, restoreSegmentedRankedGame() { throw new Error('no debe reanudarse'); },
  });
  vm.runInContext(`let rankedRun = initialRun, game = {}, dying, marking, raf, onlineStartPending = false,
    cloudAccount = { id: 'public-a' }, cloudSession = 0, cloudAccountToken = ${JSON.stringify(token)};
    ${sync} ${resume} ${handlers}`, context);
  handlersById['#ranked-pause-menu']();
  assert.equal(buttons.backup, true);
  await handlersById['#ranked-retry']();
  assert.equal(run.conflict, true);
  assert.equal(buttons.retry, true);
  assert.equal(buttons.backup, true);
  assert.deepEqual(loadPendingRanked(store, 'public-a'), saved);
  assert.equal(posts, 1);
});

async function finalSegmentRetryHarness(brokenResponse, { failFinalSave = false, brokenStatus = null, reconfirmStatus = null, confirmationId = 'public-a', confirmationError = null } = {}) {
  const { db, sql, replay } = await fixture('campaign');
  const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
  const store = storage(), sent = [], handlersById = {};
  const state = { now: 1000, completed: 0, retry: false, confirmations: 0, backup: null, status: '' };
  let finalGets = 0;
  const api = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async (url, init) => {
      const body = init.method === 'POST' ? JSON.parse(init.body) : null;
      const response = await worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' });
      if (!body && sent.length && ++finalGets === 2 && reconfirmStatus) {
        return { ok: false, status: reconfirmStatus, text: async () => { throw new TypeError('terminated'); } };
      }
      if (!body && sent.length && brokenStatus) {
        const status = brokenStatus;
        brokenStatus = null;
        return { ok: false, status, text: async () => { throw new TypeError('terminated'); } };
      }
      if (!body && sent.length && failFinalSave) {
        store.fail = true;
        failFinalSave = false;
      }
      if (!body?.final) return response;
      sent.push(body);
      return brokenResponse(sent.length) ?? response;
    },
  });
  api.getAccount = async () => {
    state.confirmations++;
    if (confirmationError) throw confirmationError;
    return { id: confirmationId };
  };
  const run = { protocol: 2, record: record(config, replay), ended: true, runId,
    session: 0, accountId: 'public-a', mode: 'campaign', day: '2026-01-01' };
  savePendingRanked(store, run.record);
  while (run.record.inputs.length > 125) {
    await syncRankedSegment({ storage: store, owner: run, current: () => true,
      post: segment => api.postRankedSegment(runId, segment, token),
      get: () => api.getRankedSegments(runId, token) });
  }
  const context = vm.createContext({
    initialRun: run, Date: { now: () => state.now }, RANKED_BLOCK_FRAMES: 125,
    syncRankedSegment, credentialStorage: store, cloud: api, currentCloudSession: () => true,
    loadPendingRanked, downloadText: (_name, text) => { state.backup = JSON.parse(text); },
    $: selector => ({ addEventListener: (event, handler) => { handlersById[selector] = handler; } }),
    setRankedRetry: visible => { state.retry = visible; },
    rankedLiveNotice() {}, setOnlineStatus: message => { state.status = message; },
    errorText: () => 'Sin conexión con la cuenta.', queueMicrotask,
    finishRankedRun: async (_target, verified) => { if (verified) state.completed++; },
  });
  vm.runInContext(`let rankedRun = initialRun, game = null, cloudAccount = { id: 'public-a' },
    cloudSession = 0, cloudAccountToken = ${JSON.stringify(token)}; ${sync} ${finish} ${resume} ${handlers} ${exportHandler}`, context);
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  return {
    run, sent, state, store,
    attempt: async () => { await vm.runInContext('syncSegmentedRun(rankedRun)', context); await settle(); },
    click: async () => { await handlersById['#ranked-retry'](); await settle(); },
    export: () => handlersById['#ranked-export'](),
    resume: () => vm.runInContext("resumeRankedForAccount(cloudAccount)", context),
  };
}

test('fallo al guardar el recibo final conserva la copia y la ofrece hasta confirmar', async () => {
  const h = await finalSegmentRetryHarness(() => null, { failFinalSave: true });
  await h.attempt();
  const saved = loadPendingRanked(h.store, 'public-a');
  assert.ok(saved.inflight?.final);
  assert.deepEqual(h.run.record, saved);
  assert.equal(h.state.completed, 0);
  assert.equal(h.state.retry, true);
  h.export();
  assert.deepEqual(h.state.backup, saved);
  h.resume();
  assert.equal(h.state.retry, true);
  h.store.fail = false;
  await h.click();
  assert.deepEqual(h.sent[1], h.sent[0]);
  assert.equal(h.state.completed, 1);
  h.resume();
  assert.equal(h.state.retry, true);
  h.export();
  assert.equal(h.state.backup.result.classification, 'server-replayed');
});

for (const status of [401, 409, 503]) {
  test(`body HTTP ${status} con TypeError conserva el segmento sin declarar conflicto`, async () => {
    const h = await finalSegmentRetryHarness(count => count === 1
      ? { ok: false, status, text: async () => { throw new TypeError('terminated'); } }
      : null);
    await h.attempt();
    const saved = loadPendingRanked(h.store, 'public-a');
    assert.ok(saved.inflight?.final);
    assert.equal(Boolean(h.run.conflict), false);
    assert.equal(h.state.completed, 0);
    assert.equal(h.state.retry, true);
    if (status === 401) {
      assert.equal(h.run.awaitingCredential, true);
      assert.equal(h.state.confirmations, 0);
    } else {
      assert.equal(h.run.retryAt, h.state.now + 5000);
      await h.attempt();
      assert.equal(h.sent.length, 1);
    }
    await h.click();
    if (status === 401) assert.equal(h.state.confirmations, 1);
    assert.deepEqual(h.sent[1], h.sent[0]);
    assert.equal(h.state.completed, 1);
  });
}

test('body de checkpoint HTTP 503 interrumpido reintenta sin aceptar el acuse por sí solo', async () => {
  const h = await finalSegmentRetryHarness(() => null, { brokenStatus: 503 });
  await h.attempt();
  const saved = loadPendingRanked(h.store, 'public-a');
  assert.ok(saved.inflight?.final);
  assert.equal(Boolean(h.run.conflict), false);
  assert.equal(h.state.completed, 0);
  assert.equal(h.run.retryAt, h.state.now + 5000);
  await h.click();
  assert.deepEqual(h.sent[1], h.sent[0]);
  assert.equal(h.state.completed, 1);
});

test('una llave que confirma otra cuenta no reenvía el segmento tras HTTP 401', async () => {
  const h = await finalSegmentRetryHarness(count => count === 1
    ? { ok: false, status: 401, text: async () => { throw new TypeError('terminated'); } }
    : null, { confirmationId: 'other' });
  await h.attempt();
  const saved = loadPendingRanked(h.store, 'public-a');
  await h.click();
  assert.equal(h.state.confirmations, 1);
  assert.equal(h.sent.length, 1);
  assert.equal(h.run.awaitingCredential, true);
  assert.match(h.state.status, /Llave rechazada.*La llave no corresponde a la cuenta/);
  assert.doesNotMatch(h.state.status, /undefined/);
  assert.deepEqual(loadPendingRanked(h.store, 'public-a'), saved);
});

test('error al confirmar la llave tras HTTP 401 muestra el aviso pendiente', async () => {
  const h = await finalSegmentRetryHarness(count => count === 1
    ? { ok: false, status: 401, text: async () => { throw new TypeError('terminated'); } }
    : null, { confirmationError: new Error('network_error') });
  await h.attempt();
  const saved = loadPendingRanked(h.store, 'public-a');
  await h.click();
  assert.equal(h.state.confirmations, 1);
  assert.equal(h.sent.length, 1);
  assert.equal(h.run.awaitingCredential, true);
  assert.match(h.state.status, /Llave rechazada.*Sin conexión con la cuenta/);
  assert.doesNotMatch(h.state.status, /undefined/);
  assert.deepEqual(loadPendingRanked(h.store, 'public-a'), saved);
});

test('HTTP 401 en la comprobación final también conserva el aviso al confirmar otra cuenta', async () => {
  const h = await finalSegmentRetryHarness(() => null, { reconfirmStatus: 401, confirmationId: 'other' });
  await h.attempt();
  const saved = loadPendingRanked(h.store, 'public-a');
  assert.ok(saved.result);
  assert.equal(h.run.awaitingCredential, true);
  await h.click();
  assert.equal(h.sent.length, 1);
  assert.equal(h.state.completed, 0);
  assert.match(h.state.status, /Llave rechazada.*La llave no corresponde a la cuenta/);
  assert.doesNotMatch(h.state.status, /undefined/);
  assert.deepEqual(loadPendingRanked(h.store, 'public-a'), saved);
});

test('fallo TypeError al leer la respuesta final es reintentable aunque el servidor la confirmó', async () => {
  const h = await finalSegmentRetryHarness(count => count === 1
    ? { ok: true, status: 200, text: async () => { throw new TypeError('terminated'); } }
    : null);
  await h.attempt();
  const saved = loadPendingRanked(h.store, 'public-a');
  assert.ok(saved.inflight?.final);
  assert.equal(Boolean(h.run.conflict), false);
  assert.ok(h.sent.length === 1);
  assert.equal(h.state.retry, true);

  await h.click();
  assert.equal(h.sent.length, 2);
  assert.deepEqual(h.sent[1], h.sent[0]);
  assert.equal(h.state.completed, 1);
  assert.equal(loadPendingRanked(h.store, 'public-a').result.classification, 'server-replayed');
});

test('un fallo de red en una partida activa no muestra Reintentar', async () => {
  const run = { protocol: 2, ended: false, session: 0, accountId: 'public-a',
    record: { inputs: '0'.repeat(125), inflight: null, result: null } };
  let visible = false;
  const context = vm.createContext({
    initialRun: run, RANKED_BLOCK_FRAMES: 125, credentialStorage: null,
    currentCloudSession: () => true, syncRankedSegment: async () => { throw new Error('network_error'); },
    setRankedRetry: value => { visible = value; }, setOnlineStatus() {},
  });
  vm.runInContext(`let rankedRun = initialRun, cloudAccount = { id: 'public-a' },
    cloudSession = 0, cloudAccountToken = 'x'; ${sync}`, context);
  await vm.runInContext('syncSegmentedRun(rankedRun)', context);
  assert.equal(visible, false);
});

test('JSON final válido pero incompleto conserva el vuelo y permite reenviar desde Reintentar', async () => {
  const h = await finalSegmentRetryHarness(count => count < 3 ? new Response('{}', { status: 200 }) : null);
  await h.attempt();
  const saved = loadPendingRanked(h.store, 'public-a');
  assert.ok(saved.inflight?.final);
  assert.equal(h.run.conflict, true);
  assert.equal(h.state.completed, 0);

  await h.click();
  assert.equal(h.sent.length, 2);
  assert.deepEqual(loadPendingRanked(h.store, 'public-a'), saved);
  assert.equal(h.run.conflict, true);
  assert.equal(h.state.retry, true);
  assert.equal(h.state.completed, 0);

  await h.click();
  assert.equal(h.sent.length, 3);
  assert.deepEqual(h.sent[2], h.sent[0]);
  assert.equal(h.state.completed, 1);
  assert.equal(loadPendingRanked(h.store, 'public-a').result.classification, 'server-replayed');
});
