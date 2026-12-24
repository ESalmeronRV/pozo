import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient as BaseCloudClient, CloudError, CredentialStore, MAX_REPLAY_FRAMES } from '../src/cloud.js';
import { STOCK } from '../src/game.js';

const locks = { request: async (name, options, action) => (action ?? options)({ name }) };
class CloudClient extends BaseCloudClient {
  constructor(options) { super({ ...options, locks }); }
}

const response = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

test('URL vacía muestra error y nunca llama fetch', async () => {
  let calls = 0;
  const client = new CloudClient({
    baseUrl: '',
    storage: memoryStorage(),
    fetchImpl: async () => { calls++; throw new Error('fetch inesperado'); },
  });
  await assert.rejects(client.getLeaderboard('daily'), error =>
    error instanceof CloudError && error.code === 'url_not_configured');
  await assert.rejects(client.createAccount(), error =>
    error instanceof CloudError && error.code === 'url_not_configured');
  assert.equal(calls, 0);
});

test('createAccount invoca fetch con globalThis como receptor', async () => {
  let receiver;
  const client = new CloudClient({
    baseUrl: 'https://worker.example',
    storage: memoryStorage(),
    fetchImpl: async function fetchMock() {
      receiver = this;
      return response({ account: { id: 'public-id', alias: 'Miner', revision: 0 }, apiKey: 'key' });
    },
  });

  await client.createAccount('Miner');
  assert.equal(receiver, globalThis);
});

test('una respuesta de cuenta obsoleta no guarda su credencial', async () => {
    for (const action of ['create', 'link', 'rotate']) {
      let finish;
      const pending = new Promise(resolve => { finish = resolve; });
      const storage = memoryStorage({ 'pozo.cloud.credential': 'current' });
      const client = new CloudClient({ baseUrl: 'https://worker.example', storage, fetchImpl: () => pending });
      let current = true;
      const operation = action === 'create'
        ? client.createAccount('Miner', { isCurrent: () => current })
        : action === 'link' ? client.linkAccount('old-key', { isCurrent: () => current })
          : client.rotateKey({ isCurrent: () => current, confirmCandidate: async () => true });
      if (action === 'rotate') await new Promise(resolve => setImmediate(resolve));
      current = false;
      finish(response(action === 'create'
        ? { account: { id: 'old', alias: 'Miner', revision: 0 }, apiKey: 'old-key' }
        : action === 'link' ? { account: { id: 'old', alias: 'Miner', revision: 0, saveVersion: 1 } }
          : { apiKey: 'old-key' }));
      if (action !== 'link') {
        const result = await operation;
        if (action === 'create') assert.equal(result.apiKey, 'old-key');
        else assert.equal(typeof result.apiKey, 'string');
        assert.equal(result.recoveryRequired, true);
      } else {
        await assert.rejects(operation, { code: 'session_changed' });
      }
      assert.equal(storage.getItem('pozo.cloud.credential'), 'current');
    }
});

test('solo permite HTTP en loopback para evitar exponer llaves bearer', async () => {
  let calls = 0;
  const remoteHttp = new CloudClient({
    baseUrl: 'http://worker.example',
    storage: memoryStorage({ 'pozo.cloud.credential': 'secret' }),
    fetchImpl: async () => { calls++; return response({}); },
  });
  await assert.rejects(remoteHttp.getAccount(), { code: 'insecure_api_url' });
  assert.equal(calls, 0);

  const localHttp = new CloudClient({
    baseUrl: 'http://localhost:8787',
    storage: memoryStorage({ 'pozo.cloud.credential': 'test-token' }),
    fetchImpl: async () => {
      calls++;
      return response({ account: { id: 'id', alias: 'Miner', revision: 0, saveVersion: 1 } });
    },
  });
  await localHttp.getAccount();
  assert.equal(calls, 1);
});

test('endpoints, métodos, cabeceras y cuerpos respetan el contrato exacto', async () => {
  const storage = memoryStorage({ pozo: '{"local":"save"}' });
  storage.setItem('pozo.cloud.credential', 'secret-key');
  const requests = [];
  const campaign = {
    seed: 42, levels: { pick: 1 }, relics: [], round: 0,
    seal: false, open: false, gifts: [], lift: false,
  };
  const responses = [
    { account: { id: 'public-id', alias: 'Miner', revision: 0 }, apiKey: 'new-key' },
    { account: { id: 'public-id', alias: 'Miner', revision: 0, saveVersion: 1 } },
    { account: { id: 'public-id', alias: 'Miner 2', revision: 0 } },
    { version: 1, revision: 0, value: null, classification: 'legacy-unclassified' },
    { version: 1, revision: 1, value: { levels: {} }, classification: 'legacy-unclassified' },
    { runId: '123e4567-e89b-12d3-a456-426614174000', mode: 'daily', day: '2026-12-23', config: { seed: 42 }, replay: { encoding: 'digits', maxFrames: 18000 } },
    { runId: '223e4567-e89b-12d3-a456-426614174000', mode: 'campaign', day: '2026-12-23', config: campaign, replay: { encoding: 'digits', maxFrames: 18000 } },
    { mode: 'daily', day: '2026-12-23', outcome: { depth: 100, won: false, minerals: STOCK.map(() => 0), relics: [], bossSlain: false, frames: 4 }, classification: 'server-replayed' },
    { mode: 'daily', day: '2026-12-23', entries: [{ id: 'public-id', alias: 'Miner', depth: 100, updatedAt: '2026-12-23T12:00:00.000Z' }] },
  ];
  const client = new CloudClient({
    baseUrl: 'https://worker.example/',
    storage,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return response(responses.shift());
    },
  });

  const created = await client.createAccount(' Miner ');
  assert.equal(created.credentialStored, true);
  assert.equal(storage.getItem('pozo.cloud.credential'), 'new-key');
  assert.equal(storage.getItem('pozo'), '{"local":"save"}', 'la credencial usa una clave separada del progreso');
  await client.linkAccount('link-key');
  await client.updateAlias('Miner 2');
  await client.getSave();
  await client.putSave({ levels: {} }, 0);
  await client.startRun('daily', undefined, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  await client.startRun('campaign', undefined, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  await client.submitReplay('123e4567-e89b-12d3-a456-426614174000', '0127');
  await client.getLeaderboard('daily', '2026-12-23');

  assert.deepEqual(requests.map(({ url, init }) => [url, init.method]), [
    ['https://worker.example/api/accounts', 'POST'],
    ['https://worker.example/api/account', 'GET'],
    ['https://worker.example/api/account', 'PATCH'],
    ['https://worker.example/api/save', 'GET'],
    ['https://worker.example/api/save', 'PUT'],
    ['https://worker.example/api/runs', 'POST'],
    ['https://worker.example/api/runs', 'POST'],
    ['https://worker.example/api/runs/123e4567-e89b-12d3-a456-426614174000/replay', 'POST'],
    ['https://worker.example/api/leaderboard?mode=daily&day=2026-12-23', 'GET'],
  ]);
  assert.deepEqual(JSON.parse(requests[0].init.body), { alias: 'Miner' });
  assert.equal(requests[0].init.headers.Authorization, undefined);
  assert.deepEqual(requests[0].init.headers, { 'Content-Type': 'application/json' });
  assert.equal(requests[1].init.headers.Authorization, 'Bearer link-key');
  assert.deepEqual(requests[2].init.headers, {
    'Content-Type': 'application/json', Authorization: 'Bearer link-key',
  });
  assert.deepEqual(JSON.parse(requests[2].init.body), { alias: 'Miner 2' });
  assert.equal(requests[3].init.headers.Authorization, 'Bearer link-key');
  assert.deepEqual(JSON.parse(requests[4].init.body), { version: 1, revision: 0, value: { levels: {} } });
  assert.deepEqual(JSON.parse(requests[5].init.body), { mode: 'daily', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
  assert.deepEqual(JSON.parse(requests[6].init.body), { mode: 'campaign', requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
  assert.deepEqual(JSON.parse(requests[7].init.body), { replay: '0127' });
  assert.equal(requests[8].init.headers.Authorization, undefined);
  assert.equal(MAX_REPLAY_FRAMES, 18_000);
});

test('errores HTTP y cuerpos se parsean explícitamente con status y detalles', async () => {
  const client = new CloudClient({
    baseUrl: 'https://worker.example',
    storage: memoryStorage({ 'pozo.cloud.credential': 'token' }),
    fetchImpl: async () => response({ error: 'revision_conflict', details: { revision: 8 } }, 409),
  });
  await assert.rejects(client.putSave({}, 7), error => {
    assert.ok(error instanceof CloudError);
    assert.equal(error.code, 'revision_conflict');
    assert.equal(error.status, 409);
    assert.deepEqual(error.details, { revision: 8 });
    return true;
  });

  const invalidJson = new CloudClient({
    baseUrl: 'https://worker.example',
    storage: memoryStorage({ 'pozo.cloud.credential': 'token' }),
    fetchImpl: async () => new Response('not json', { status: 200 }),
  });
  await assert.rejects(invalidJson.getAccount(), { code: 'invalid_response' });

  const wrongClassification = new CloudClient({
    baseUrl: 'https://worker.example',
    storage: memoryStorage({ 'pozo.cloud.credential': 'token' }),
    fetchImpl: async () => response({ version: 1, revision: 0, value: null, classification: 'trusted' }),
  });
  await assert.rejects(wrongClassification.getSave(), { code: 'invalid_response' });
});

test('fallos de almacenamiento de credenciales nunca se silencian', async () => {
  const broken = {
    getItem() { throw new Error('private storage failure'); },
    setItem() { throw new Error('private storage failure'); },
    removeItem() { throw new Error('private storage failure'); },
  };
  const credentials = new CredentialStore(broken, locks);
  assert.throws(() => credentials.get(), { code: 'credential_storage_unavailable' });
  await assert.rejects(credentials.set('key'), { code: 'credential_storage_unavailable' });
  await assert.rejects(credentials.clear(), { code: 'credential_storage_unavailable' });
});

test('campaign server state/actions and key rotation use their own authoritative endpoints', async () => {
  const storage = memoryStorage({ 'pozo.cloud.credential': 'old-key', pozo: '{"local":"save"}' });
  const calls = [];
  const responses = [
    { revision: 3, state: { levels: { pick: 2 } }, classification: 'server-authoritative' },
    { revision: 4, state: { levels: { pick: 3 } }, classification: 'server-authoritative' },
  ];
  const client = new CloudClient({
    baseUrl: 'https://worker.example',
    storage,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response(url.endsWith('/rotate-key-recoverable') ? JSON.parse(init.body) : responses.shift());
    },
  });
  const state = await client.getCampaignState();
  assert.equal(state.revision, 3);
  const changed = await client.campaignAction('buy', { revision: state.revision, id: 'pick' });
  assert.equal(changed.revision, 4);
  const rotated = await client.rotateKey({ confirmCandidate: async () => true });
  assert.equal(rotated.credentialStored, true);
  assert.equal(storage.getItem('pozo.cloud.credential'), rotated.apiKey);
  assert.equal(storage.getItem('pozo'), '{"local":"save"}');
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method]), [
    ['https://worker.example/api/campaign/state', 'GET'],
    ['https://worker.example/api/campaign/actions', 'POST'],
    ['https://worker.example/api/account/rotate-key-recoverable', 'POST'],
  ]);
  assert.deepEqual(JSON.parse(calls[1].init.body), { revision: 3, id: 'pick', action: 'buy' });
  assert.deepEqual(JSON.parse(calls[2].init.body), { apiKey: rotated.apiKey });
});

test('getCampaignState acepta la llave recién creada aunque no se pudiera guardar localmente', async () => {
  let authorization;
  const client = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async (_url, init) => {
      authorization = init.headers.Authorization;
      return response({ revision: 0, state: {}, classification: 'server-authoritative' });
    },
  });
  await client.getCampaignState('new-account-key');
  assert.equal(authorization, 'Bearer new-account-key');
});

test('getRunStatus valida estrictamente el modo, el día UTC y el indicador de intento', async () => {
  let called;
  const client = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async (url, init) => {
      called = { url, init };
      return response({ mode: 'campaign', day: '2026-12-23', used: true });
    },
  });

  assert.deepEqual(await client.getRunStatus('campaign', 'account-key'), {
    mode: 'campaign', day: '2026-12-23', used: true,
  });
  assert.equal(called.url, 'https://worker.example/api/runs/status?mode=campaign');
  assert.equal(called.init.method, 'GET');
  assert.equal(called.init.headers.Authorization, 'Bearer account-key');

  for (const invalid of [
    { mode: 'daily', day: '2026-12-23', used: false },
    { mode: 'campaign', day: '2026-02-30', used: false },
    { mode: 'campaign', day: '2026-12-23', used: 'true' },
  ]) {
    const invalidClient = new CloudClient({
      baseUrl: 'https://worker.example',
      storage: memoryStorage({ 'pozo.cloud.credential': 'token' }),
      fetchImpl: async () => response(invalid),
    });
    await assert.rejects(invalidClient.getRunStatus('campaign'), { code: 'invalid_response' });
  }
});

test('startRun solicita explícitamente recuperar un intento anterior', async () => {
  const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let sent;
  const client = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async (url, init) => {
      sent = JSON.parse(init.body);
      return response({ runId: requestId, mode: 'daily', day: '2026-12-23',
        config: { seed: 20261223 }, replay: { maxFrames: 18000 } });
    },
  });
  const run = await client.startRun('daily', 'token', requestId, { resume: true });
  assert.deepEqual(sent, { mode: 'daily', requestId, resume: true });
  assert.equal(run.day, '2026-12-23');
});
