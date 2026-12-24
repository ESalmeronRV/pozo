import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { fixture, token } from './replay-block-fixture.js';

async function setup() {
  const { db, sql } = await fixture();
  sql.exec("INSERT INTO leaderboard (user_id, mode, day_utc, depth, updated_at) VALUES ('a', 'daily', '2026-01-01', 100, '2026-01-01')");
  return { db, sql };
}

function call(db, path, { method = 'GET', body, country, key = token, headers = {} } = {}) {
  const request = new Request(`https://api.test${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`, 'CF-Connecting-IP': '198.51.100.10',
      'CF-IPCountry': 'US', ...headers,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (country !== undefined) request.cf = { country };
  return worker.fetch(request, { DB: db, RANKED_ENABLED: 'true', IP_HASH_SECRET: 'x'.repeat(32), ACCOUNT_CREATE_DAILY_LIMIT: '50' });
}

const ranking = db => call(db, '/api/leaderboard?mode=daily&day=2026-01-01');

function pauseUpdate(db, prefix) {
  let release, reached;
  const entered = new Promise(resolve => { reached = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  return {
    entered, release,
    db: {
      prepare(query) {
        const statement = db.prepare(query);
        return { bind(...args) {
          const bound = statement.bind(...args);
          if (!query.startsWith(prefix)) return bound;
          return { ...bound, async first() { reached(); await wait; return bound.first(); } };
        } };
      },
    },
  };
}

test('country is derived only from Cloudflare metadata, defaults visible, and is sanitized', async () => {
  const { db, sql } = await setup();
  try {
    let response = await call(db, '/api/accounts', { method: 'POST', country: 'es', body: { alias: 'Nueva', country: 'FR', showCountry: false } });
    assert.equal(response.status, 201);
    const created = await response.json();
    assert.equal(created.account.country, 'ES');
    assert.equal(created.account.showCountry, true);
    assert.equal(sql.prepare("SELECT country FROM accounts WHERE alias = 'Nueva'").get().country, 'ES');

    for (const country of [undefined, 'XX', 'T1', 'ZZ', 'ESP', ' ES', 123, null]) {
      response = await call(db, '/api/accounts', { method: 'POST', country, body: {} });
      assert.equal(response.status, 201);
      assert.equal((await response.json()).account.country, null);
    }

    response = await call(db, '/api/account', { country: 'gb' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).account.country, 'GB');
    assert.equal((await (await ranking(db)).json()).entries[0].country, 'GB');
    response = await call(db, '/api/account', { country: 'XX' });
    assert.equal((await response.json()).account.country, 'GB', 'unknown location does not erase the last known country');
    assert.equal(JSON.stringify(await (await ranking(db)).json()).includes('198.51.100.10'), false);
  } finally { sql.close(); }
});

test('account privacy is independent of alias and immediately applies to existing rankings', async () => {
  const { db, sql } = await setup();
  try {
    assert.equal((await (await ranking(db)).json()).entries[0].country, null);
    let response = await call(db, '/api/account', { method: 'PATCH', country: 'ES', body: { showCountry: false } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).account, {
      id: 'public-a', alias: 'Miner', revision: 0, country: 'ES', showCountry: false,
    });
    assert.equal((await (await ranking(db)).json()).entries[0].country, null);
    response = await call(db, '/api/account', { method: 'PATCH', body: { alias: 'Nuevo' } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).account.showCountry, false);
    assert.equal((await (await ranking(db)).json()).entries[0].country, null);
    for (const value of ['false', 0, null]) {
      response = await call(db, '/api/account', { method: 'PATCH', body: { showCountry: value, alias: 'Otro' } });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, 'invalid_show_country');
    }
    assert.equal(sql.prepare("SELECT alias FROM accounts WHERE id = 'a'").get().alias, 'Nuevo');
    response = await call(db, '/api/account', { method: 'PATCH', body: { showCountry: true, country: 'US' } });
    assert.equal((await response.json()).account.country, 'ES');
    assert.equal((await (await ranking(db)).json()).entries[0].country, 'ES');
    assert.equal((await call(db, '/api/account', { method: 'PATCH', key: 'wrong', body: { showCountry: false } })).status, 401);
  } finally { sql.close(); }
});

test('country settings cannot be written with a credential rotated after authentication', async () => {
  const { db, sql } = await setup();
  const gate = pauseUpdate(db, 'UPDATE accounts SET show_country');
  try {
    const pending = call(gate.db, '/api/account', { method: 'PATCH', country: 'ES', body: { showCountry: false } });
    await gate.entered;
    sql.exec("UPDATE accounts SET token_hash = 'rotated', credential_generation = credential_generation + 1 WHERE id = 'a'");
    gate.release();
    assert.equal((await pending).status, 401);
    assert.deepEqual({ ...sql.prepare("SELECT country, show_country FROM accounts WHERE id = 'a'").get() },
      { country: null, show_country: 1 });
  } finally { sql.close(); }
});

for (const visible of [true, false]) {
  test(`alias update returns concurrent visibility change to ${visible}`, async () => {
    const { db, sql } = await setup();
    const gate = pauseUpdate(db, 'UPDATE accounts SET alias');
    try {
      sql.prepare("UPDATE accounts SET country = 'ES', show_country = ? WHERE id = 'a'").run(visible ? 0 : 1);
      const pending = call(gate.db, '/api/account', { method: 'PATCH', body: { alias: 'Nuevo' } });
      await gate.entered;
      assert.equal((await call(db, '/api/account', { method: 'PATCH', body: { showCountry: visible } })).status, 200);
      gate.release();
      const response = await pending;
      assert.equal(response.status, 200);
      const account = (await response.json()).account;
      assert.equal(account.alias, 'Nuevo');
      assert.equal(account.country, 'ES');
      assert.equal(account.showCountry, visible);
      assert.equal((await (await ranking(db)).json()).entries[0].country, visible ? 'ES' : null);
    } finally { sql.close(); }
  });
}

test('visibility update returns a concurrent alias and country change', async () => {
  const { db, sql } = await setup();
  const gate = pauseUpdate(db, 'UPDATE accounts SET show_country');
  try {
    sql.exec("UPDATE accounts SET country = 'ES' WHERE id = 'a'");
    const pending = call(gate.db, '/api/account', { method: 'PATCH', body: { showCountry: false } });
    await gate.entered;
    assert.equal((await call(db, '/api/account', {
      method: 'PATCH', country: 'FR', body: { alias: 'Nuevo' },
    })).status, 200);
    gate.release();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).account, {
      id: 'public-a', alias: 'Nuevo', revision: 0, country: 'FR', showCountry: false,
    });
    assert.equal((await (await ranking(db)).json()).entries[0].country, null);
  } finally { sql.close(); }
});

test('country-updating GET returns concurrent account changes at its update', async () => {
  const { db, sql } = await setup();
  const gate = pauseUpdate(db, 'UPDATE accounts SET country');
  try {
    sql.exec("UPDATE accounts SET show_country = 0 WHERE id = 'a'");
    const pending = call(gate.db, '/api/account', { country: 'ES' });
    await gate.entered;
    assert.equal((await call(db, '/api/account', {
      method: 'PATCH', body: { alias: 'Nuevo', showCountry: true },
    })).status, 200);
    gate.release();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).account, {
      id: 'public-a', alias: 'Nuevo', revision: 0, saveVersion: 1, country: 'ES', showCountry: true,
    });
    assert.equal((await (await ranking(db)).json()).entries[0].country, 'ES');
  } finally { sql.close(); }
});

test('country-updating GET rejects a credential rotated after authentication', async () => {
  const { db, sql } = await setup();
  const gate = pauseUpdate(db, 'UPDATE accounts SET country');
  try {
    const pending = call(gate.db, '/api/account', { country: 'ES' });
    await gate.entered;
    sql.exec("UPDATE accounts SET token_hash = 'rotated', credential_generation = credential_generation + 1 WHERE id = 'a'");
    gate.release();
    assert.equal((await pending).status, 401);
    assert.equal(sql.prepare("SELECT country FROM accounts WHERE id = 'a'").get().country, null);
  } finally { sql.close(); }
});

test('ranking preserves ordering and sanitizes unexpected stored country codes', async () => {
  const { db, sql } = await setup();
  try {
    sql.exec(`
      UPDATE accounts SET country = 'ZZ' WHERE id = 'a';
      INSERT INTO accounts (id, public_id, alias, token_hash, created_at, country)
      VALUES ('b', 'public-b', 'MinerB', 'another-hash', '2026-01-01', 'FR');
      INSERT INTO leaderboard (user_id, mode, day_utc, depth, updated_at)
      VALUES ('b', 'daily', '2026-01-01', 200, '2026-01-01');
    `);
    const entries = (await (await ranking(db)).json()).entries;
    assert.deepEqual(entries.map(({ id, country }) => ({ id, country })), [
      { id: 'public-b', country: 'FR' }, { id: 'public-a', country: null },
    ]);
  } finally { sql.close(); }
});
