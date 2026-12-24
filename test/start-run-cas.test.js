import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { RELICS } from '../src/lore.js';
import { parseSave } from '../src/save.js';
import { fixture, token } from './replay-block-fixture.js';

const ticketId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const request = (path, body) => new Request(`https://api.test${path}`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const startRequest = (resume = false) => request('/api/runs', {
  mode: 'campaign', requestId: ticketId, protocol: 2, ...(resume ? { resume: true } : {}),
});

async function setup() {
  const { sql, db } = await fixture();
  sql.prepare('DELETE FROM runs').run();
  const state = parseSave(null);
  state.relics = RELICS.map((_, index) => index);
  state.sealed = true;
  sql.prepare('UPDATE accounts SET server_state_json = ? WHERE id = ?').run(JSON.stringify(state), 'a');
  return { sql, db };
}

function pauseAfterAuthentication(db) {
  let release, notify;
  const waiting = new Promise(resolve => { release = resolve; });
  const authenticated = new Promise(resolve => { notify = resolve; });
  return {
    authenticated,
    release,
    database: {
      prepare(query) {
        const statement = db.prepare(query);
        return {
          bind(...args) {
            const bound = statement.bind(...args);
            if (!query.includes('FROM accounts WHERE token_hash')) return bound;
            return {
              ...bound,
              async first() {
                const snapshot = await bound.first();
                notify();
                await waiting;
                return snapshot;
              },
            };
          },
        };
      },
      batch: statements => db.batch(statements),
    },
  };
}

async function advanceRound(db) {
  const response = await worker.fetch(request('/api/campaign/actions', {
    revision: 0, action: 'newRound', round: 0, gift: 'breath',
  }), { DB: db });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await response.json()).state.round, 1);
}

test('a concurrent new round prevents starting with stale campaign configuration', async () => {
  const { sql, db } = await setup();
  const gate = pauseAfterAuthentication(db);
  const pending = worker.fetch(startRequest(), { DB: gate.database, RANKED_ENABLED: 'true' });
  await gate.authenticated;
  await advanceRound(db);
  gate.release();
  const conflict = await pending;
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: 'state_revision_conflict', details: { revision: 1 } });
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs WHERE id = ?').get(ticketId).n, 0);

  const retried = await worker.fetch(startRequest(), { DB: db, RANKED_ENABLED: 'true' });
  assert.equal(retried.status, 201);
  const ticket = await retried.json();
  assert.equal(ticket.config.round, 1);
  assert.equal(ticket.config.levels.tank, 5);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs WHERE id = ?').get(ticketId).n, 1);
});

test('three distinct campaign tickets are allowed but a fourth is rejected', async () => {
  const { sql, db } = await setup();
  const env = { DB: db, RANKED_ENABLED: 'true' };
  assert.equal((await worker.fetch(startRequest(), env)).status, 201);
  for (const id of ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd']) {
    assert.equal((await worker.fetch(request('/api/runs', { mode: 'campaign', requestId: id, protocol: 2 }), env)).status, 201);
  }
  const fourth = await worker.fetch(request('/api/runs', {
    mode: 'campaign', requestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', protocol: 2,
  }), env);
  assert.equal(fourth.status, 409);
  assert.equal((await fourth.json()).error, 'daily_attempt_used');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 3);
});

test('resuming a ticket with an unavailable replay version fails without consuming a new attempt', async () => {
  const { sql, db } = await setup();
  const env = { DB: db, RANKED_ENABLED: 'true' };
  assert.equal((await worker.fetch(startRequest(), env)).status, 201);
  sql.prepare('UPDATE runs SET replay_version = ?, day_utc = ? WHERE id = ?').run(999, '2000-01-01', ticketId);
  const original = sql.prepare('SELECT * FROM runs WHERE id = ?').get(ticketId);

  const resumed = await worker.fetch(startRequest(true), env);
  assert.equal(resumed.status, 409);
  assert.equal((await resumed.json()).error, 'replay_version_unavailable');
  assert.deepEqual(sql.prepare('SELECT * FROM runs WHERE id = ?').get(ticketId), original);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 1);

  const fresh = await worker.fetch(request('/api/runs', {
    mode: 'campaign', requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', protocol: 2,
  }), env);
  assert.equal(fresh.status, 201);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 2);
});

test('a retry of an already-created ticket keeps its original configuration across a concurrent new round', async () => {
  const { sql, db } = await setup();
  const RealDate = globalThis.Date;
  let now = '2026-12-23T23:59:59.999Z';
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return new RealDate(now).getTime(); }
  };
  try {
    const original = await worker.fetch(startRequest(), { DB: db, RANKED_ENABLED: 'true' });
    assert.equal(original.status, 201);
    const ticket = await original.json();
    assert.equal(ticket.day, '2026-12-23');
    assert.equal(ticket.config.round, 0);
    now = '2026-12-24T00:00:00.001Z';
    const gate = pauseAfterAuthentication(db);
    const pending = worker.fetch(startRequest(true), { DB: gate.database, RANKED_ENABLED: 'true' });
    await gate.authenticated;
    await advanceRound(db);
    gate.release();
    const retried = await pending;
    assert.equal(retried.status, 201);
    assert.deepEqual(await retried.json(), ticket);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM runs WHERE id = ?').get(ticketId).n, 1);
  } finally {
    globalThis.Date = RealDate;
  }
});
