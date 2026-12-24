import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { utcDay } from '../worker/core.js';
import { giftOffer, parseSave } from '../src/save.js';
import { CloudClient, CREDENTIAL_KEY } from '../src/cloud.js';

const TOKEN = 'test-cloud-token';
const digest = async text => [...new Uint8Array(await crypto.subtle.digest(
  'SHA-256', new TextEncoder().encode(text),
))].map(byte => byte.toString(16).padStart(2, '0')).join('');

function fixtureDatabase({ state = parseSave(null), legacy = null, usedModes = [], failRunInsert = null } = {}) {
  const account = {
    id: 'internal-id',
    public_id: 'public-id',
    alias: 'Miner',
    revision: 0,
    save_version: 1,
    legacy_save_json: legacy,
    server_state_json: JSON.stringify(state),
    state_revision: 0,
    progress_generation: 0,
    token_hash: null,
    credential_generation: 0,
  };
  let accountReads = 0;
  let runWrites = 0;
  const database = {
    get account() { return account; },
    get accountReads() { return accountReads; },
    get runWrites() { return runWrites; },
    prepare(sql) {
      return {
        bind(...values) {
          return {
            sql,
            values,
            async first() {
              if (sql.includes('FROM accounts WHERE token_hash')) {
                accountReads++;
                return values[0] === account.token_hash ? { ...account } : null;
              }
              if (sql.includes('SELECT token_hash, credential_generation FROM accounts')) {
                return values[0] === account.id
                  ? { token_hash: account.token_hash, credential_generation: account.credential_generation } : null;
              }
              if (sql.includes('INSERT INTO runs')) {
                if (failRunInsert instanceof Error) throw failRunInsert;
                if (failRunInsert) return null;
                runWrites++;
                return { id: values[0] };
              }
              if (sql.includes('FROM runs WHERE user_id = ? AND mode = ? AND day_utc = ?')) {
                return { count: values[0] === account.id && values[2] === utcDay() && usedModes.includes(values[1]) ? 1 : 0 };
              }
              if (sql.includes('SELECT state_revision FROM accounts')) {
                return { state_revision: account.state_revision };
              }
              if (sql.includes('FROM runs WHERE id = ?')) return null;
              throw new Error(`unexpected first query: ${sql}`);
            },
            async run() {
              if (sql.includes('SET server_state_json')) {
                const [serialized, accountId, expectedRevision, expectedHash, generation] = values;
                if (accountId !== account.id || expectedRevision !== account.state_revision
                  || expectedHash !== account.token_hash || generation !== account.credential_generation) return { meta: { changes: 0 } };
                account.server_state_json = serialized;
                account.state_revision++;
                return { meta: { changes: 1 } };
              }
              if (sql.includes('SET token_hash')) {
                const [nextHash, accountId, expectedHash, generation] = values;
                if (accountId !== account.id || expectedHash !== account.token_hash
                  || generation !== account.credential_generation) return { meta: { changes: 0 } };
                account.token_hash = nextHash;
                account.credential_generation++;
                return { meta: { changes: 1 } };
              }
              throw new Error(`unexpected run query: ${sql}`);
            },
          };
        },
      };
    },
  };
  return { database, account };
}

const bearer = { Authorization: `Bearer ${TOKEN}` };
function request(path, { method = 'GET', body } = {}) {
  return new Request(`https://api.test${path}`, {
    method,
    headers: {
      ...bearer,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test('run status is authenticated and derives today UTC consumption from runs for this account and mode', async () => {
  const { database, account } = fixtureDatabase({ usedModes: ['campaign'] });
  account.token_hash = await digest(TOKEN);
  const env = { DB: database };

  const campaign = await worker.fetch(request('/api/runs/status?mode=campaign'), env);
  assert.equal(campaign.status, 200);
  assert.deepEqual(await campaign.json(), { mode: 'campaign', day: utcDay(), used: false, attempts: 1, limit: 3, generation: 0 });

  const daily = await worker.fetch(request('/api/runs/status?mode=daily'), env);
  assert.equal(daily.status, 200);
  assert.deepEqual(await daily.json(), { mode: 'daily', day: utcDay(), used: false, attempts: 0, limit: 1, generation: 0 });

  const invalidMode = await worker.fetch(request('/api/runs/status?mode=other'), env);
  assert.equal(invalidMode.status, 400);
  assert.deepEqual(await invalidMode.json(), { error: 'invalid_mode' });

  const unauthenticated = await worker.fetch(new Request('https://api.test/api/runs/status?mode=campaign'), env);
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(await unauthenticated.json(), { error: 'unauthorized' });
});

test('run insert distinguishes a duplicate ticket from a database failure', async () => {
  const { database, account } = fixtureDatabase({ failRunInsert: true });
  account.token_hash = await digest(TOKEN);
  const response = await worker.fetch(request('/api/runs', {
    method: 'POST', body: { mode: 'campaign', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', protocol: 2 },
  }), { DB: database, RANKED_ENABLED: 'true' });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: 'daily_attempt_used', details: { mode: 'campaign', day: utcDay(), generation: 0 },
  });

  const failed = fixtureDatabase({ failRunInsert: new Error('D1 unavailable') });
  failed.account.token_hash = await digest(TOKEN);
  const unavailable = await worker.fetch(request('/api/runs', {
    method: 'POST', body: { mode: 'campaign', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', protocol: 2 },
  }), { DB: failed.database, RANKED_ENABLED: 'true' });
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: 'storage_unavailable' });
});

test('ranked endpoints are disabled by default before attempts, replay simulation, or leaderboard reads', async () => {
  const { database, account } = fixtureDatabase();
  account.token_hash = await digest(TOKEN);
  const env = { DB: database };

  const start = await worker.fetch(request('/api/runs', { method: 'POST', body: { mode: 'campaign' } }), env);
  assert.equal(start.status, 503);
  assert.deepEqual(await start.json(), { error: 'ranked_disabled' });
  assert.equal(database.runWrites, 0);

  const replay = await worker.fetch(request('/api/runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/replay', {
    method: 'POST', body: { replay: '0' },
  }), env);
  assert.equal(replay.status, 503);
  assert.deepEqual(await replay.json(), { error: 'ranked_disabled' });

  const readsBeforeLeaderboard = database.accountReads;
  const leaderboard = await worker.fetch(new Request('https://api.test/api/leaderboard'), env);
  assert.equal(leaderboard.status, 503);
  assert.deepEqual(await leaderboard.json(), { error: 'ranked_disabled' });
  assert.equal(database.accountReads, readsBeforeLeaderboard);
});

test('campaign actions mutate only server state and use a revision CAS', async () => {
  const state = parseSave(null);
  state.minerals = state.minerals.map(() => 1000);
  state.relics = Array.from({ length: 15 }, (_, index) => index);
  state.gifts = ['lift'];
  const { database, account } = fixtureDatabase({ state, legacy: '{"unchanged":"legacy"}' });
  account.token_hash = await digest(TOKEN);
  const env = { DB: database };

  const read = await worker.fetch(request('/api/campaign/state'), env);
  assert.equal(read.status, 200);
  const initial = await read.json();
  assert.equal(initial.revision, 0);
  assert.equal(initial.classification, 'server-authoritative');
  assert.equal(initial.state.levels.pick, 0);

  const buy = await worker.fetch(request('/api/campaign/actions', {
    method: 'POST', body: { revision: 0, action: 'buy', id: 'pick' },
  }), env);
  assert.equal(buy.status, 200);
  let current = await buy.json();
  assert.equal(current.revision, 1);
  assert.equal(current.state.levels.pick, 1);

  const forge = await worker.fetch(request('/api/campaign/actions', {
    method: 'POST', body: { revision: 1, action: 'forge' },
  }), env);
  assert.equal(forge.status, 200);
  current = await forge.json();
  assert.equal(current.revision, 2);
  assert.equal(current.state.seal, true);

  const lift = await worker.fetch(request('/api/campaign/actions', {
    method: 'POST', body: { revision: 2, action: 'lift', enabled: true },
  }), env);
  assert.equal(lift.status, 200);
  current = await lift.json();
  assert.equal(current.revision, 3);
  assert.equal(current.state.lift, true);

  // Model a previously verified door crossing. The API still applies its normal newRound rules.
  const persisted = parseSave(account.server_state_json);
  persisted.seal = false;
  persisted.sealed = true;
  account.server_state_json = JSON.stringify(persisted);
  const gift = giftOffer(persisted)[0];
  const nextRound = await worker.fetch(request('/api/campaign/actions', {
    method: 'POST',
    body: { revision: 3, action: 'newRound', round: 0, gift, heir: '' },
  }), env);
  assert.equal(nextRound.status, 200);
  current = await nextRound.json();
  assert.equal(current.revision, 4);
  assert.equal(current.state.round, 1);
  assert.ok(current.state.gifts.includes(gift));

  const before = account.server_state_json;
  const stale = await worker.fetch(request('/api/campaign/actions', {
    method: 'POST', body: { revision: 3, action: 'buy', id: 'pick' },
  }), env);
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), {
    error: 'state_revision_conflict', details: { revision: 4 },
  });
  assert.equal(account.server_state_json, before);
  assert.equal(account.legacy_save_json, '{"unchanged":"legacy"}');

  const unaffordable = await worker.fetch(request('/api/campaign/actions', {
    method: 'POST', body: { revision: 4, action: 'buy', id: 'pick' },
  }), env);
  assert.equal(unaffordable.status, 409);
  assert.deepEqual(await unaffordable.json(), { error: 'action_rejected' });
  assert.equal(account.state_revision, 4);
  assert.equal(account.server_state_json, before);

  const invalidUpgrade = await worker.fetch(request('/api/campaign/actions', {
    method: 'POST', body: { revision: 4, action: 'buy', id: '__proto__' },
  }), env);
  assert.equal(invalidUpgrade.status, 400);
  assert.deepEqual(await invalidUpgrade.json(), { error: 'invalid_action' });
  assert.equal(account.state_revision, 4);
  assert.equal(account.server_state_json, before);
});

test('campaign revision CAS allows only one concurrent action', async () => {
  const state = parseSave(null);
  state.relics = Array.from({ length: 15 }, (_, index) => index);
  state.gifts = ['lift'];
  const { database, account } = fixtureDatabase({ state });
  account.token_hash = await digest(TOKEN);
  const apply = enabled => worker.fetch(request('/api/campaign/actions', {
    method: 'POST', body: { revision: 0, action: 'lift', enabled },
  }), { DB: database });

  const results = await Promise.all([apply(true), apply(false)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal(account.state_revision, 1);
});

test('key rotation returns a replacement once and invalidates the previous bearer key', async () => {
  const { database, account } = fixtureDatabase();
  account.token_hash = await digest(TOKEN);
  const rotated = await worker.fetch(request('/api/account/rotate-key', { method: 'POST' }), { DB: database });
  assert.equal(rotated.status, 200);
  const body = await rotated.json();
  assert.match(body.apiKey, /^[\da-f-]{36}$/i);
  assert.equal(account.token_hash, await digest(body.apiKey));

  const oldKey = await worker.fetch(request('/api/account'), { DB: database });
  assert.equal(oldKey.status, 401);
});

test('una respuesta de rotación perdida se recupera con la misma llave sin reactivar la anterior', async () => {
  for (const loss of ['after', 'before']) {
    const { database, account } = fixtureDatabase();
    account.token_hash = await digest(TOKEN);
    let stored = TOKEN, calls = 0;
    const storage = {
      getItem: () => stored,
      setItem: (key, value) => { assert.equal(key, CREDENTIAL_KEY); stored = value; },
    };
    const client = new CloudClient({
      baseUrl: 'https://api.test', storage,
      locks: { request: async (name, action) => action() },
      fetchImpl: async (url, init) => {
        calls++;
        if (calls === 1 && loss === 'before') throw Error('response lost before sending');
        const result = await worker.fetch(new Request(url, init), { DB: database });
        if (calls === 1) throw Error('response lost after processing');
        return result;
      },
    });

    const rotated = await client.rotateKey({ confirmCandidate: async () => true });
    assert.equal(rotated.credentialStored, true);
    assert.equal(stored, rotated.apiKey);
    assert.equal(account.token_hash, await digest(rotated.apiKey));
    assert.equal(calls, loss === 'after' ? 2 : 3);
    assert.equal((await worker.fetch(request('/api/account'), { DB: database })).status, 401);
    const retry = await worker.fetch(new Request('https://api.test/api/account/rotate-key-recoverable', {
      method: 'POST',
      headers: { Authorization: `Bearer ${rotated.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: rotated.apiKey }),
    }), { DB: database });
    assert.equal(retry.status, 200);
    assert.equal(account.token_hash, await digest(rotated.apiKey));
  }
});

test('tras reiniciar se puede enlazar la llave guardada antes de una respuesta que nunca llegó', async () => {
  const { database, account } = fixtureDatabase();
  account.token_hash = await digest(TOKEN);
  let stored = TOKEN, saved, requests = 0;
  let release, applied;
  const delayed = new Promise(resolve => { release = resolve; });
  const workerDone = new Promise(resolve => { applied = resolve; });
  const locks = { request: async (name, action) => action() };
  const client = new CloudClient({
    baseUrl: 'https://api.test', locks, rotationTimeoutMs: 50,
    storage: { getItem: () => stored, setItem: (key, value) => { stored = value; } },
    fetchImpl: async (url, init) => {
      requests++;
      assert.ok(saved, 'no se envía hasta que se guarden ambas llaves');
      await delayed;
      const response = await worker.fetch(new Request(url, init), { DB: database });
      applied();
      return response;
    },
  });
  const result = await client.rotateKey({
    confirmCandidate: async (key, previous) => {
      assert.equal(requests, 0);
      saved = { key, previous };
      return true;
    },
  });
  assert.equal(result.outcomeUnknown, true);
  assert.equal(stored, TOKEN);
  assert.equal(saved.previous, TOKEN);
  assert.equal(account.token_hash, await digest(TOKEN));
  stored = 'other-tab';
  release();
  await workerDone;
  assert.equal(account.token_hash, await digest(saved.key));
  assert.equal(stored, 'other-tab');

  let restored = null;
  const restarted = new CloudClient({
    baseUrl: 'https://api.test', locks,
    storage: { getItem: () => restored, setItem: (key, value) => { restored = value; } },
    fetchImpl: (url, init) => worker.fetch(new Request(url, init), { DB: database }),
  });
  const linked = await restarted.linkAccount(saved.key);
  assert.equal(linked.id, account.public_id);
  assert.equal(restored, saved.key);
});
