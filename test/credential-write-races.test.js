import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { RANKED_BLOCK_FRAMES } from '../src/game.js';
import { fixture, token, runId } from './replay-block-fixture.js';

const nextKey = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const oldKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const startId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const digest = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');

function call(db, path, method, body, key = token) {
  return worker.fetch(new Request(`https://api.test${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { DB: db, RANKED_ENABLED: 'true' });
}

function pause(db, match, afterRead = false) {
  let release, reached;
  const waiting = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { reached = resolve; });
  let once = false;
  async function wait() {
    if (once) return;
    once = true;
    reached();
    await waiting;
  }
  return {
    entered, release,
    db: {
      prepare(query) {
        const prepared = db.prepare(query);
        return { bind(...args) {
          const bound = prepared.bind(...args);
          if (!match(query)) return bound;
          return {
            ...bound,
            async first() {
              if (!afterRead) { await wait(); return bound.first(); }
              const result = await bound.first();
              await wait();
              return result;
            },
            async run() { await wait(); return bound.run(); },
          };
        } };
      },
      async batch(statements) {
        if (match('BATCH')) await wait();
        return db.batch(statements);
      },
    },
  };
}

async function rotate(db, from = token, to = nextKey) {
  const response = await call(db, '/api/account/rotate-key-recoverable', 'POST', { apiKey: to }, from);
  assert.equal(response.status, 200, await response.clone().text());
}

async function unauthorized(response) {
  assert.equal(response.status, 401, await response.clone().text());
  assert.deepEqual(await response.json(), { error: 'unauthorized' });
}

async function reached(gate, pending) {
  await Promise.race([gate.entered, pending.then(async response => {
    throw new Error(`request finished before reaching the gate: ${response.status} ${await response.clone().text()}`);
  })]);
}

const segment = (db, body, key = token) => call(db, `/api/runs/${runId}/segments`, 'POST', body, key);
const firstBlock = { offset: 0, inputs: '0'.repeat(RANKED_BLOCK_FRAMES), final: false };

test('rotation before a checkpoint batch rejects the old key and the new key retries safely', async () => {
  const { db, sql } = await fixture('campaign');
  const gate = pause(db, query => query === 'BATCH');
  const pending = segment(gate.db, firstBlock);
  await reached(gate, pending);
  await rotate(db);
  gate.release();
  await unauthorized(await pending);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 0);
  const accepted = await segment(db, firstBlock, nextKey);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await (await segment(db, firstBlock, nextKey)).json(), await accepted.json());
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 1);
});

test('an old in-flight duplicate does not confirm the new credential’s receipt', async () => {
  const { db } = await fixture('campaign');
  const gate = pause(db, query => query === 'BATCH');
  const pending = segment(gate.db, firstBlock);
  await reached(gate, pending);
  await rotate(db);
  const accepted = await segment(db, firstBlock, nextKey);
  assert.equal(accepted.status, 200);
  gate.release();
  await unauthorized(await pending);
  assert.deepEqual(await (await segment(db, firstBlock, nextKey)).json(), await accepted.json());
});

for (const mode of ['campaign', 'daily']) {
  test(`rotation before a ${mode} final batch leaves progress, receipt and ranking unchanged`, async () => {
    const { db, sql, replay } = await fixture(mode);
    const offset = Math.floor((replay.length - 1) / RANKED_BLOCK_FRAMES) * RANKED_BLOCK_FRAMES;
    for (let i = 0; i < offset; i += RANKED_BLOCK_FRAMES) {
      assert.equal((await segment(db, { offset: i, inputs: replay.slice(i, i + RANKED_BLOCK_FRAMES), final: false })).status, 200);
    }
    const final = { offset, inputs: replay.slice(offset), final: true };
    const beforeRun = sql.prepare('SELECT * FROM runs').get();
    const beforeAccount = sql.prepare('SELECT server_state_json, state_revision FROM accounts').get();
    const beforeCount = sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n;
    const gate = pause(db, query => query === 'BATCH');
    const pending = segment(gate.db, final);
    await reached(gate, pending);
    await rotate(db);
    gate.release();
    await unauthorized(await pending);
    assert.deepEqual(sql.prepare('SELECT * FROM runs').get(), beforeRun);
    assert.deepEqual(sql.prepare('SELECT server_state_json, state_revision FROM accounts').get(), beforeAccount);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, beforeCount);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 0);
    const result = await segment(db, final, nextKey);
    assert.equal(result.status, 200, await result.clone().text());
    assert.deepEqual(await (await segment(db, final, nextKey)).json(), await result.json());
    assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 1);
    assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, mode === 'campaign' ? 1 : 0);
  });
}

test('a stale final batch cannot confirm another credential’s completed result', async () => {
  const { db, sql, replay } = await fixture('campaign');
  const offset = Math.floor((replay.length - 1) / RANKED_BLOCK_FRAMES) * RANKED_BLOCK_FRAMES;
  for (let i = 0; i < offset; i += RANKED_BLOCK_FRAMES) {
    assert.equal((await segment(db, { offset: i, inputs: replay.slice(i, i + RANKED_BLOCK_FRAMES), final: false })).status, 200);
  }
  const final = { offset, inputs: replay.slice(offset), final: true };
  const gate = pause(db, query => query === 'BATCH');
  const pending = segment(gate.db, final);
  await reached(gate, pending);
  await rotate(db);
  const winner = await segment(db, final, nextKey);
  assert.equal(winner.status, 200);
  gate.release();
  await unauthorized(await pending);
  assert.deepEqual(await (await segment(db, final, nextKey)).json(), await winner.json());
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts WHERE frame_offset = ?').get(offset).n, 1);
});

test('rotation before start does not consume an attempt or acknowledge an existing ticket', async () => {
  const { db, sql } = await fixture();
  const body = { mode: 'campaign', requestId: startId, protocol: 2 };
  const gate = pause(db, query => query.includes('INSERT INTO runs'));
  const pending = call(gate.db, '/api/runs', 'POST', body);
  await reached(gate, pending);
  await rotate(db);
  const accepted = await call(db, '/api/runs', 'POST', body, nextKey);
  assert.equal(accepted.status, 201);
  gate.release();
  await unauthorized(await pending);
  const retried = await call(db, '/api/runs', 'POST', body, nextKey);
  assert.deepEqual(await retried.json(), await accepted.json());
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 1);
});

test('rotation before a fresh start does not consume an attempt', async () => {
  const { db, sql } = await fixture();
  const body = { mode: 'campaign', requestId: startId, protocol: 2 };
  const gate = pause(db, query => query.includes('INSERT INTO runs'));
  const pending = call(gate.db, '/api/runs', 'POST', body);
  await reached(gate, pending);
  await rotate(db);
  gate.release();
  await unauthorized(await pending);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 0);
  assert.equal((await call(db, '/api/runs', 'POST', body, nextKey)).status, 201);
});

test('a ticket retry cannot be acknowledged after rotation between its credential check and lookup', async () => {
  const { db } = await fixture();
  const body = { mode: 'campaign', requestId: startId, protocol: 2 };
  assert.equal((await call(db, '/api/runs', 'POST', body)).status, 201);
  const gate = pause(db, query => query.includes('SELECT id, mode, day_utc, config_json, protocol_version'));
  const pending = call(gate.db, '/api/runs', 'POST', body);
  await reached(gate, pending);
  await rotate(db);
  gate.release();
  await unauthorized(await pending);
  assert.equal((await call(db, '/api/runs', 'POST', body, nextKey)).status, 201);
});

test('a receipt lookup itself is guarded when rotation occurs after authentication', async () => {
  const { db } = await fixture('campaign');
  const accepted = await segment(db, firstBlock);
  assert.equal(accepted.status, 200);
  const gate = pause(db, query => query.includes('FROM replay_segment_receipts'));
  const pending = segment(gate.db, firstBlock);
  await reached(gate, pending);
  await rotate(db);
  gate.release();
  await unauthorized(await pending);
  assert.deepEqual(await (await segment(db, firstBlock, nextKey)).json(), await accepted.json());
});

test('an obsolete save write returns 401 even when the new key has advanced the revision', async () => {
  const { db, sql } = await fixture();
  const body = { version: 1, revision: 0, value: { marker: 'new' } };
  const gate = pause(db, query => query.includes('SET legacy_save_json'));
  const pending = call(gate.db, '/api/save', 'PUT', { ...body, value: { marker: 'old' } });
  await reached(gate, pending);
  await rotate(db);
  assert.equal((await call(db, '/api/save', 'PUT', body, nextKey)).status, 200);
  gate.release();
  await unauthorized(await pending);
  assert.equal(sql.prepare('SELECT revision FROM accounts').get().revision, 1);
  assert.deepEqual(JSON.parse(sql.prepare('SELECT legacy_save_json FROM accounts').get().legacy_save_json), body.value);
});

test('a rotated credential takes priority over an already stale revision', async () => {
  const { db } = await fixture();
  const gate = pause(db, query => query.includes('FROM accounts WHERE token_hash'), true);
  const pending = call(gate.db, '/api/save', 'PUT', { version: 1, revision: 99, value: null });
  await reached(gate, pending);
  await rotate(db);
  gate.release();
  await unauthorized(await pending);
});

for (const path of ['/api/account/rotate-key', '/api/account/rotate-key-recoverable']) {
  test(`concurrent ${path} rotation cannot overwrite the winning credential`, async () => {
    const { db, sql } = await fixture();
    const gate = pause(db, query => query.includes('SET token_hash'));
    const body = path.endsWith('recoverable') ? { apiKey: oldKey } : undefined;
    const pending = call(gate.db, path, 'POST', body);
    await reached(gate, pending);
    await rotate(db);
    gate.release();
    await unauthorized(await pending);
    assert.equal(sql.prepare('SELECT token_hash FROM accounts').get().token_hash, await digest(nextKey));
  });
}

for (const entry of [
  { path: '/api/account', method: 'PATCH', body: { alias: 'Nuevo' }, match: 'SET alias', column: 'alias' },
  { path: '/api/save', method: 'PUT', body: { version: 1, revision: 0, value: { marker: 1 } }, match: 'SET legacy_save_json', column: 'legacy_save_json' },
  { path: '/api/campaign/actions', method: 'POST', body: { revision: 0, action: 'lift', enabled: true }, match: 'SET server_state_json', column: 'server_state_json' },
]) {
  test(`rotation prevents stale ${entry.path} writes`, async () => {
    const { db, sql } = await fixture();
    if (entry.path === '/api/campaign/actions') {
      const state = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts').get().server_state_json);
      state.relics = Array.from({ length: 15 }, (_, index) => index);
      state.gifts = ['lift'];
      sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify(state));
    }
    const before = sql.prepare(`SELECT ${entry.column} FROM accounts`).get()[entry.column];
    const gate = pause(db, query => query.includes(entry.match));
    const pending = call(gate.db, entry.path, entry.method, entry.body);
    await reached(gate, pending);
    await rotate(db);
    gate.release();
    await unauthorized(await pending);
    assert.equal(sql.prepare(`SELECT ${entry.column} FROM accounts`).get()[entry.column], before);
    assert.equal((await call(db, entry.path, entry.method, entry.body, nextKey)).status, 200);
  });
}

test('a stale recoverable-rotation no-op cannot confirm an obsolete key', async () => {
  const { db, sql } = await fixture();
  sql.prepare('UPDATE accounts SET token_hash = ?').run(await digest(oldKey));
  const gate = pause(db, query => query.includes('FROM accounts WHERE token_hash'), true);
  const pending = call(gate.db, '/api/account/rotate-key-recoverable', 'POST', { apiKey: oldKey }, oldKey);
  await reached(gate, pending);
  await rotate(db, oldKey, nextKey);
  gate.release();
  await unauthorized(await pending);
  assert.equal(sql.prepare('SELECT token_hash FROM accounts').get().token_hash, await digest(nextKey));
  assert.equal((await call(db, '/api/account/rotate-key-recoverable', 'POST', { apiKey: nextKey }, nextKey)).status, 200);
});

test('a stale key cannot acknowledge a receipt obtained after authentication', async () => {
  const { db } = await fixture('campaign');
  const gate = pause(db, query => query.includes('FROM accounts WHERE token_hash'), true);
  const pending = segment(gate.db, firstBlock);
  await reached(gate, pending);
  await rotate(db);
  const accepted = await segment(db, firstBlock, nextKey);
  assert.equal(accepted.status, 200);
  gate.release();
  await unauthorized(await pending);
  assert.deepEqual(await (await segment(db, firstBlock, nextKey)).json(), await accepted.json());
});

test('a rotated key receives 401 when the new key already advanced the segment', async () => {
  const { db, sql } = await fixture('campaign');
  const gate = pause(db, query => query.includes('FROM accounts WHERE token_hash'), true);
  const observed = [];
  const observedDb = {
    prepare(query) {
      const prepared = gate.db.prepare(query);
      return { bind(...args) {
        const bound = prepared.bind(...args);
        return {
          ...bound,
          async first() {
            const result = await bound.first();
            if (query.includes('SELECT id, mode, day_utc, config_json, state_revision, completed_at')) {
              observed.push(['offset', result?.verified_frames]);
            } else if (query.includes('FROM replay_segment_receipts')) {
              observed.push(['receipt', result !== null]);
            } else if (query.includes('SELECT token_hash, credential_generation FROM accounts')) {
              observed.push(['credential', result?.credential_generation]);
            }
            return result;
          },
        };
      } };
    },
    batch(statements) {
      observed.push(['batch']);
      return gate.db.batch(statements);
    },
  };
  const pending = segment(observedDb, firstBlock);
  await reached(gate, pending);
  await rotate(db);
  const accepted = await segment(db, firstBlock, nextKey);
  assert.equal(accepted.status, 200);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, RANKED_BLOCK_FRAMES);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 1);
  gate.release();
  await unauthorized(await pending);
  assert.deepEqual(observed, [['offset', undefined], ['credential', 1]]);
  assert.deepEqual(await (await segment(db, firstBlock, nextKey)).json(), await accepted.json());
  const conflict = await segment(db, { ...firstBlock, offset: RANKED_BLOCK_FRAMES + 1 }, nextKey);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error, 'segment_offset_conflict');
});

test('old protocol tickets remain unavailable with the current credential', async () => {
  const { db, sql } = await fixture();
  sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify({ round: 1 }));
  sql.prepare('UPDATE runs SET protocol_version = 1').run();
  await rotate(db);
  const response = await segment(db, firstBlock, nextKey);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'replay_protocol_unavailable');
  const resumed = await call(db, '/api/runs', 'POST', {
    mode: 'daily', requestId: runId, protocol: 2, resume: true,
  }, nextKey);
  assert.equal(resumed.status, 409);
  assert.equal((await resumed.json()).error, 'replay_protocol_unavailable');
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 1);
});

test('rotating away and back to the same key cannot revive an earlier in-flight write', async () => {
  const { db, sql } = await fixture('campaign');
  sql.prepare('UPDATE accounts SET token_hash = ?').run(await digest(oldKey));
  const gate = pause(db, query => query === 'BATCH');
  const pending = segment(gate.db, firstBlock, oldKey);
  await reached(gate, pending);
  await rotate(db, oldKey, nextKey);
  await rotate(db, nextKey, oldKey);
  gate.release();
  await unauthorized(await pending);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
  assert.equal((await segment(db, firstBlock, oldKey)).status, 200);
});
