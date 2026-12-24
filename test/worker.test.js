import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { allowedOrigin, isUtcDay, simulateReplay } from '../worker/core.js';
import { createDaily, createGame, RANKED_VIEW, step, stepRanked, UPGRADES } from '../src/game.js';
import { canPlayDaily, dailySeed, dayKey, nextRunAt, parseSave, startDaily, startRun } from '../src/save.js';

test('CORS accepts exact configured origins only', () => {
  const allowlist = 'https://pozo.example, https://user.github.io';
  assert.equal(allowedOrigin('https://pozo.example', allowlist), 'https://pozo.example');
  for (const origin of [
    'https://pozo.example.attacker.test',
    'https://pozo.example/',
    'http://pozo.example',
    'null',
    'https://user.github.io.evil',
  ]) assert.equal(allowedOrigin(origin, allowlist), null, origin);
  assert.equal(allowedOrigin('https://pozo.example', '*'), null);
});

test('Worker rejects disallowed origins and answers allowed preflight without credentials', async () => {
  const denied = await worker.fetch(new Request('https://api.test/api/leaderboard', {
    headers: { Origin: 'https://evil.test' },
  }), { ALLOWED_ORIGINS: 'https://pozo.example' });
  assert.equal(denied.status, 403);

  const preflight = await worker.fetch(new Request('https://api.test/api/accounts', {
    method: 'OPTIONS',
    headers: { Origin: 'https://pozo.example', 'Access-Control-Request-Method': 'POST' },
  }), { ALLOWED_ORIGINS: 'https://pozo.example' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://pozo.example');
  assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), null);
});

test('Worker refuses missing bearer auth and does not expose server functionality', async () => {
  const response = await worker.fetch(new Request('https://api.test/api/account'), {});
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'unauthorized' });
});

test('account creation requires Cloudflare client IP and a D1 binding', async () => {
  let databaseUsed = false;
  const database = { prepare() { databaseUsed = true; throw new Error('must not be reached'); } };
  const request = headers => new Request('https://api.test/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({}),
  });

  const missingIp = await worker.fetch(request({ 'X-Forwarded-For': '198.51.100.7' }), { DB: database });
  assert.equal(missingIp.status, 400);
  assert.deepEqual(await missingIp.json(), { error: 'client_ip_unavailable' });
  assert.equal(databaseUsed, false, 'spoofable forwarding headers must not be used');

  const missingDb = await worker.fetch(request({ 'CF-Connecting-IP': '198.51.100.7' }), {
    IP_HASH_SECRET: 'public test fixture key, not a production secret',
  });
  assert.equal(missingDb.status, 503);
  assert.deepEqual(await missingDb.json(), { error: 'database_unavailable' });
});

test('account creation uses loopback only for LOCAL_DEV=true when the Cloudflare IP header is absent', async () => {
  const hashedIps = [];
  const createDatabase = () => ({
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              assert.match(sql, /INSERT INTO account_creation_limits/);
              hashedIps.push(values[1]);
              return { attempts: 1 };
            },
            async run() {
              assert.match(sql, /INSERT INTO accounts/);
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  });
  const request = headers => new Request('https://api.test/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({}),
  });
  const secret = 'x'.repeat(32);

  const local = await worker.fetch(request({}), {
    DB: createDatabase(), IP_HASH_SECRET: secret, LOCAL_DEV: 'true',
  });
  assert.equal(local.status, 201);

  const explicitLoopback = await worker.fetch(request({ 'CF-Connecting-IP': '127.0.0.1' }), {
    DB: createDatabase(), IP_HASH_SECRET: secret,
  });
  assert.equal(explicitLoopback.status, 201);
  assert.equal(hashedIps[0], hashedIps[1], 'the fallback is the fixed 127.0.0.1 loopback address');

  for (const localDev of [undefined, 'TRUE', 'false']) {
    let databaseUsed = false;
    const response = await worker.fetch(request({}), {
      DB: { prepare() { databaseUsed = true; throw new Error('must not be reached'); } },
      LOCAL_DEV: localDev,
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'client_ip_unavailable' });
    assert.equal(databaseUsed, false);
  }

  const invalidHeader = await worker.fetch(request({ 'CF-Connecting-IP': 'not-an-ip' }), {
    DB: createDatabase(), IP_HASH_SECRET: secret, LOCAL_DEV: 'true',
  });
  assert.equal(invalidHeader.status, 400, 'a present invalid header must not use the fallback');
});

test('account creation fails closed with an explicit error when the HMAC secret is missing', async () => {
  let databaseUsed = false;
  const response = await worker.fetch(new Request('https://api.test/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
    body: JSON.stringify({}),
  }), {
    DB: { prepare() { databaseUsed = true; throw new Error('must not be reached'); } },
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'ip_hash_secret_unavailable' });
  assert.equal(databaseUsed, false);
});

test('account creation rejects invalid or short HMAC secrets before using D1 and accepts 32 bytes', async () => {
  const request = () => new Request('https://api.test/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
    body: JSON.stringify({}),
  });
  const createDatabase = () => {
    let used = false;
    return {
      get used() { return used; },
      prepare() {
        used = true;
        return {
          bind() {
            return {
              async first() { return { attempts: 1 }; },
              async run() { return { meta: { changes: 1 } }; },
            };
          },
        };
      },
    };
  };

  for (const secret of [42, 'x'.repeat(31)]) {
    const database = createDatabase();
    const response = await worker.fetch(request(), { DB: database, IP_HASH_SECRET: secret });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'ip_hash_secret_unavailable' });
    assert.equal(database.used, false, 'invalid secrets must be rejected before any D1 access');
  }

  const database = createDatabase();
  const response = await worker.fetch(request(), { DB: database, IP_HASH_SECRET: 'x'.repeat(32) });
  assert.equal(response.status, 201);
  assert.equal(database.used, true);
});

test('account creation rate limit is configurable, durable, and atomic under concurrency', async () => {
  const testKey = 'public test fixture key, not a production secret';
  const attemptsByKey = new Map();
  const rateLimitBindings = [];
  const database = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              assert.match(sql, /ON CONFLICT \(day_utc, ip_hash\) DO UPDATE/);
              assert.match(sql, /WHERE account_creation_limits\.attempts < \?/);
              assert.match(sql, /RETURNING attempts/);
              const [day, ipHash, updatedAt, limit] = values;
              rateLimitBindings.push(values);
              const key = `${day}:${ipHash}`;
              const attempts = attemptsByKey.get(key) || 0;
              if (attempts >= limit) return null;
              attemptsByKey.set(key, attempts + 1);
              return { attempts: attempts + 1 };
            },
            async run() {
              assert.match(sql, /INSERT INTO accounts/);
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const request = () => new Request('https://api.test/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
    body: JSON.stringify({}),
  });

  const responses = await Promise.all(Array.from({ length: 12 }, () =>
    worker.fetch(request(), { DB: database, ACCOUNT_CREATE_DAILY_LIMIT: '3', IP_HASH_SECRET: testKey })));
  assert.deepEqual(responses.map(response => response.status).sort(), [
    201, 201, 201, 429, 429, 429, 429, 429, 429, 429, 429, 429,
  ]);
  assert.equal(attemptsByKey.size, 1);
  assert.equal([...attemptsByKey.values()][0], 3);
  assert.equal(rateLimitBindings.length, 12);
  const [day, ipHash, , limit] = rateLimitBindings[0];
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(ipHash, /^[0-9a-f]{64}$/);
  assert.notEqual(ipHash, '198.51.100.7');
  assert.equal(limit, 3);
  assert.ok(rateLimitBindings.every(values => values[0] === day && values[1] === ipHash));
  assert.ok(rateLimitBindings.every(values => !values.includes('198.51.100.7')));
});

test('account creation limit resets at UTC midnight', async () => {
  const RealDate = globalThis.Date;
  let now = RealDate.parse('2026-12-23T23:59:59.999Z');
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() { return now; }
  };

  const attemptsByKey = new Map();
  const days = [];
  const database = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              assert.match(sql, /ON CONFLICT \(day_utc, ip_hash\) DO UPDATE/);
              const [day, ipHash] = values;
              days.push(day);
              const key = `${day}:${ipHash}`;
              const attempts = attemptsByKey.get(key) || 0;
              if (attempts >= 1) return null;
              attemptsByKey.set(key, attempts + 1);
              return { attempts: attempts + 1 };
            },
            async run() { return { meta: { changes: 1 } }; },
          };
        },
      };
    },
  };
  const request = () => new Request('https://api.test/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
    body: JSON.stringify({}),
  });

  try {
    const beforeMidnight = await worker.fetch(request(), {
      DB: database, ACCOUNT_CREATE_DAILY_LIMIT: '1', IP_HASH_SECRET: 'x'.repeat(32),
    });
    now += 1;
    const afterMidnight = await worker.fetch(request(), {
      DB: database, ACCOUNT_CREATE_DAILY_LIMIT: '1', IP_HASH_SECRET: 'x'.repeat(32),
    });

    assert.deepEqual([beforeMidnight.status, afterMidnight.status], [201, 201]);
    assert.deepEqual(days, ['2026-12-23', '2026-12-24']);
    assert.equal(attemptsByKey.size, 2);
  } finally {
    globalThis.Date = RealDate;
  }
});

test('account IP HMAC is canonical for equivalent IPv6 forms', async () => {
  const testKey = 'public test fixture key, not a production secret';
  const stored = [];
  const database = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              assert.match(sql, /INSERT INTO account_creation_limits/);
              stored.push(values);
              return { attempts: stored.length };
            },
            async run() {
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const create = ip => worker.fetch(new Request('https://api.test/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify({}),
  }), { DB: database, IP_HASH_SECRET: testKey, ACCOUNT_CREATE_DAILY_LIMIT: '10' });

  const responses = await Promise.all([
    create('2001:0DB8:0:0:0:0:0:1'),
    create('2001:db8::1'),
  ]);
  assert.deepEqual(responses.map(response => response.status), [201, 201]);
  assert.equal(stored[0][0], stored[1][0], 'equivalent addresses use the same UTC day');
  assert.equal(stored[0][1], stored[1][1], 'equivalent addresses use the same pseudonym');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(testKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const expected = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`account-create:${stored[0][0]}:2001:db8::1`),
  );
  assert.equal(
    stored[0][1],
    [...new Uint8Array(expected)].map(byte => byte.toString(16).padStart(2, '0')).join(''),
  );
  assert.ok(stored.every(values => !values.includes('2001:db8::1')));
});

test('POST /api/runs authenticates before creating a daily attempt', async () => {
  const account = {
    id: 'internal-id',
    public_id: 'public-id',
    alias: 'Miner',
    revision: 0,
    save_version: 1,
    legacy_save_json: null,
    server_state_json: '{}',
    state_revision: 0,
  };
  let insertedRun = false;
  const database = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              if (sql.includes('FROM accounts WHERE token_hash')) return account;
              assert.match(sql, /INSERT INTO runs/);
              assert.match(sql, /ON CONFLICT \(user_id, day_utc, mode\) DO NOTHING RETURNING id/);
              assert.equal(values[2], 'daily');
              insertedRun = true;
              return { id: values[0] };
            },
          };
        },
      };
    },
  };
  const request = () => new Request('https://api.test/api/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'daily' }),
  });

  const unauthenticated = await worker.fetch(request(), { DB: database });
  assert.equal(unauthenticated.status, 401);
  assert.equal(insertedRun, false, 'unauthenticated request must not create an attempt');

  const authenticated = await worker.fetch(new Request('https://api.test/api/runs', {
    method: 'POST',
    headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'daily' }),
  }), { DB: database, RANKED_ENABLED: 'true' });
  assert.equal(authenticated.status, 201);
  const body = await authenticated.json();
  assert.equal(body.mode, 'daily');
  assert.ok(body.runId);
  assert.equal(body.config.seed, dailySeed(body.day));
  assert.equal(insertedRun, true);
});

test('POST /api/runs distinguishes a duplicate attempt from database failure', async () => {
  const account = {
    id: 'internal-id',
    public_id: 'public-id',
    alias: 'Miner',
    revision: 0,
    save_version: 1,
    legacy_save_json: null,
    server_state_json: '{}',
    state_revision: 0,
  };
  const request = () => new Request('https://api.test/api/runs', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer test-key',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ mode: 'daily' }),
  });
  const database = insertResult => ({
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM accounts WHERE token_hash')) return account;
              assert.match(sql, /INSERT INTO runs/);
              if (insertResult instanceof Error) throw insertResult;
              return insertResult;
            },
          };
        },
      };
    },
  });
  const env = insertResult => ({ DB: database(insertResult), RANKED_ENABLED: 'true' });

  const duplicate = await worker.fetch(request(), env(null));
  assert.equal(duplicate.status, 409);
  const duplicateBody = await duplicate.json();
  assert.equal(duplicateBody.error, 'daily_attempt_used');
  assert.equal(duplicateBody.details.mode, 'daily');
  assert.ok(isUtcDay(duplicateBody.details.day));

  const unavailable = await worker.fetch(request(), env(new Error('D1 unavailable')));
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: 'storage_unavailable' });
});

test('request body limit cancels an oversized stream without Content-Length', async () => {
  let cancelled = false;
  const chunks = [new Uint8Array(256 * 1024), new Uint8Array([0])];
  const request = new Request('https://api.test/api/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: new ReadableStream({
      pull(controller) {
        const chunk = chunks.shift();
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
      cancel() { cancelled = true; },
    }),
    duplex: 'half',
  });

  const response = await worker.fetch(request, {});
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: 'body_too_large' });
  assert.equal(cancelled, true);
});

test('UTC day validation and local save day helpers use UTC boundaries', () => {
  assert.ok(isUtcDay('2024-02-29'));
  for (const value of ['2025-02-29', '2026-13-01', '2026-12-1', 'yesterday']) assert.ok(!isUtcDay(value));
  assert.equal(dayKey(new Date('2026-12-23T23:30:00-02:00')), '2026-12-24');
  assert.equal(nextRunAt({ lastDay: '2026-12-31' }).toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(parseSave('{"lastDay":"2025-02-29"}').lastDay, '');
  const save = parseSave(null);
  assert.equal(startRun(save, '2025-02-29'), false);
  assert.equal(startDaily(save, '2026-13-01'), false);
  assert.equal(canPlayDaily(save, 'not-a-day'), false);
});

test('same campaign parameters and frame replay produce identical server outcomes', () => {
  const levels = Object.fromEntries(Object.entries(UPGRADES).map(([id]) => [id, 0]));
  const config = { seed: 1234, levels, relics: [], round: 0, seal: false, open: false, gifts: [], lift: false };
  const game = createGame(config.seed, levels);
  const frames = [];
  while (!game.over && frames.length < 5000) {
    frames.push('0');
    step(game, {});
  }
  assert.ok(game.over);
  const replay = frames.join('');
  const first = simulateReplay('campaign', config, replay);
  const second = simulateReplay('campaign', config, replay);
  assert.deepEqual(first, second);
  assert.equal(first.depth, game.depth);
  assert.throws(() => simulateReplay('campaign', config, replay.slice(0, -1)), /replay_incomplete/);
  assert.throws(() => simulateReplay('campaign', config, '8'), /invalid_replay/);
});

test('only the campaign replay that wins the state CAS can be completed or ranked', async () => {
  const levels = Object.fromEntries(Object.entries(UPGRADES).map(([id]) => [id, 0]));
  const config = { seed: 1234, levels, relics: [], round: 0, seal: false, open: false, gifts: [], lift: false };
  const game = createGame(config.seed, levels);
  const frames = [];
  while (!game.over && frames.length < 5000) {
    frames.push('0');
    step(game, {});
  }
  assert.ok(game.over);
  const replay = frames.join('');
  const account = {
    id: 'internal-id',
    public_id: 'public-id',
    alias: 'Miner',
    revision: 0,
    save_version: 1,
    legacy_save_json: null,
    server_state_json: '{}',
    state_revision: 0,
    campaign_state_run_id: null,
  };
  const runs = new Map([
    ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', mode: 'campaign', day_utc: '2026-12-22',
      config_json: JSON.stringify(config), state_revision: 0, completed_at: null,
    }],
    ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', mode: 'campaign', day_utc: '2026-12-23',
      config_json: JSON.stringify(config), state_revision: 0, completed_at: null,
    }],
  ]);
  const leaderboard = [];
  let waitingBatches = 0;
  let releaseBatches;
  const bothBatches = new Promise(resolve => { releaseBatches = resolve; });
  const database = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              if (sql.includes('FROM accounts WHERE token_hash')) return { ...account };
              if (sql.includes('FROM runs WHERE id = ? AND user_id = ?')) return runs.get(values[0]) || null;
              throw new Error(`unexpected first query: ${sql}`);
            },
            sql,
            values,
          };
        },
      };
    },
    async batch(statements) {
      waitingBatches++;
      if (waitingBatches === 2) releaseBatches();
      await bothBatches;

      const [stateWrite, runWrite, leaderboardWrite] = statements;
      assert.match(stateWrite.sql, /campaign_state_run_id = \?/);
      const [stateJson, casRunId, accountId, expectedRevision] = stateWrite.values;
      assert.equal(accountId, account.id);
      let stateChanged = false;
      if (account.state_revision === expectedRevision) {
        account.server_state_json = stateJson;
        account.state_revision++;
        account.campaign_state_run_id = casRunId;
        stateChanged = true;
      }

      assert.match(runWrite.sql, /campaign_state_run_id = \?/);
      const [submittedReplay, outcomeJson, replayHash, completedAt, runId, gateAccountId, gateRevision, gateRunId] = runWrite.values;
      const run = runs.get(runId);
      const runChanged = Boolean(
        run && !run.completed_at && gateAccountId === account.id
        && account.state_revision === gateRevision && account.campaign_state_run_id === gateRunId
        && gateRunId === runId && stateChanged,
      );
      if (runChanged) Object.assign(run, {
        replay: submittedReplay, outcome_json: outcomeJson, replay_hash: replayHash, completed_at: completedAt,
      });
      if (runChanged) leaderboard.push(leaderboardWrite.values);
      return [
        { meta: { changes: stateChanged ? 1 : 0 } },
        { meta: { changes: runChanged ? 1 : 0 } },
        { meta: { changes: runChanged ? 1 : 0 } },
      ];
    },
  };
  const submit = runId => worker.fetch(new Request(`https://api.test/api/runs/${runId}/replay`, {
    method: 'POST',
    headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ replay }),
  }), { DB: database, RANKED_ENABLED: 'true' });

  const responses = await Promise.all([
    submit('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    submit('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal(account.state_revision, 1);
  assert.equal([...runs.values()].filter(run => run.completed_at).length, 1);
  assert.equal(leaderboard.length, 1);
});

test('a losing concurrent replay cannot rank its deeper outcome', async () => {
  const runId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const replayFor = mask => {
    const game = createDaily(20261223);
    const frames = [];
    while (!game.over && frames.length < 18_000) {
      frames.push(String(mask));
      step(game, { left: mask === 1 }, RANKED_VIEW);
    }
    assert.ok(game.over);
    return frames.join('');
  };
  const shallowReplay = replayFor(0);
  const deeperReplay = replayFor(1);
  assert.ok(simulateReplay('daily', { seed: 20261223 }, shallowReplay).depth
    < simulateReplay('daily', { seed: 20261223 }, deeperReplay).depth);
  const run = {
    id: runId,
    mode: 'daily',
    day_utc: '2026-12-23',
    config_json: JSON.stringify({ seed: 20261223 }),
    state_revision: 0,
    completed_at: null,
    replay_hash: null,
  };
  const account = {
    id: 'internal-id',
    public_id: 'public-id',
    alias: 'Miner',
    revision: 0,
    save_version: 1,
    legacy_save_json: null,
    server_state_json: '{}',
    state_revision: 0,
  };
  let batchCount = 0;
  let releaseBatches;
  const bothBatches = new Promise(resolve => { releaseBatches = resolve; });
  let releaseFirstBatch;
  const firstBatchDone = new Promise(resolve => { releaseFirstBatch = resolve; });
  const entries = [];
  const database = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() {
              if (sql.includes('FROM accounts WHERE token_hash')) return { ...account };
              if (sql.includes('FROM runs WHERE id = ? AND user_id = ?')) return { ...run };
              throw new Error(`unexpected first query: ${sql}`);
            },
            sql,
            values,
          };
        },
      };
    },
    async batch(statements) {
      const order = statements[0].values[0] === shallowReplay ? 0 : 1;
      batchCount++;
      if (batchCount === 2) releaseBatches();
      await bothBatches;
      if (order > 0) await firstBatchDone;

      const [runWrite, leaderboardWrite] = statements;
      const [replay, outcomeJson, replayHash, completedAt, targetRunId] = runWrite.values;
      const runChanged = targetRunId === run.id && run.completed_at === null;
      if (runChanged) Object.assign(run, { replay, outcome_json: outcomeJson, replay_hash: replayHash, completed_at: completedAt });

      assert.match(leaderboardWrite.sql, /AND replay_hash = \?/);
      const [userId, mode, day, depth, updatedAt, rankedRunId, rankedAt, rankedHash] = leaderboardWrite.values;
      if (run.id === rankedRunId && run.completed_at === rankedAt && run.replay_hash === rankedHash) {
        entries.push({ userId, mode, day, depth, updatedAt });
      }
      if (order === 0) releaseFirstBatch();
      return [
        { meta: { changes: runChanged ? 1 : 0 } },
        { meta: { changes: runChanged && entries.at(-1)?.depth === depth ? 1 : 0 } },
      ];
    },
  };
  const submit = replay => worker.fetch(new Request(`https://api.test/api/runs/${runId}/replay`, {
    method: 'POST',
    headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ replay }),
  }), { DB: database, RANKED_ENABLED: 'true' });

  const RealDate = globalThis.Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : ['2026-12-23T12:00:00.000Z']));
    }
  };
  let winner;
  let loser;
  try {
    [winner, loser] = await Promise.all([submit(shallowReplay), submit(deeperReplay)]);
  } finally {
    globalThis.Date = RealDate;
  }
  assert.equal(winner.status, 200);
  assert.equal(loser.status, 409);
  assert.equal(run.replay, shallowReplay);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].depth, 27);
});

test('ranked client replays at different viewport heights match accepted server replays', () => {
  const levels = Object.fromEntries(Object.entries(UPGRADES).map(([id]) => [id, 0]));
  const config = { seed: 2, levels, relics: [], round: 0, seal: false, open: false, gifts: [], lift: false };
  const inputAt = frame => {
    const left = Math.floor(frame / 60) % 2 === 0;
    return { left, right: !left };
  };
  const replayClientRun = (viewportHeight, ranked) => {
    const game = createGame(config.seed, levels);
    const frames = [];
    while (!game.over && frames.length < 18_000) {
      const frame = frames.length;
      const input = inputAt(frame);
      frames.push(input.left ? '1' : '2');
      if (ranked) stepRanked(game, input, viewportHeight);
      else step(game, input, viewportHeight);
    }
    assert.ok(game.over, `client run at ${viewportHeight}px should finish`);
    return {
      game,
      replay: frames.join(''),
      outcome: {
        depth: game.depth,
        won: game.won,
        minerals: [...game.minerals],
        relics: [...game.relics],
        bossSlain: Boolean(game.bossDown),
        frames: frames.length,
      },
    };
  };

  // Reproduce the pre-fix client: it stopped at frame 1004/depth 53, but the server
  // keeps simulating at 2,000 px and correctly rejected this truncated replay.
  const legacy = replayClientRun(600, false);
  assert.equal(legacy.replay.length, 1004);
  assert.equal(legacy.outcome.depth, 53);
  assert.throws(() => simulateReplay('campaign', config, legacy.replay), /replay_incomplete/);

  const at600 = replayClientRun(600, true);
  const at1500 = replayClientRun(1500, true);
  assert.equal(at600.replay, at1500.replay);
  assert.notEqual(at600.replay, legacy.replay);

  // The actual client simulations use stepRanked; the verifier independently
  // reconstructs and executes their replay using the same canonical API.
  const serverOutcome = simulateReplay('campaign', config, at600.replay);
  assert.deepEqual(at600.outcome, serverOutcome);
  assert.deepEqual(at1500.outcome, serverOutcome);
});

test('daily replay uses the same deterministic game and rejects an incomplete result', () => {
  const config = { seed: 20261223 };
  const game = createDaily(config.seed);
  const frames = [];
  while (!game.over && frames.length < 6000) {
    frames.push('4');
    step(game, { jet: true }, RANKED_VIEW);
  }
  assert.ok(game.over);
  const replay = frames.join('');
  assert.deepEqual(simulateReplay('daily', config, replay), simulateReplay('daily', config, replay));
  assert.throws(() => simulateReplay('daily', config, replay.slice(0, -1)), /replay_incomplete/);
});
