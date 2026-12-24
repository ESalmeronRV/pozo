import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { fixture, token } from './replay-block-fixture.js';

test('a concurrent campaign change cannot consume a stale start; retry uses the latest state', async () => {
  const { sql, db } = await fixture();
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const state = JSON.parse(sql.prepare('SELECT server_state_json FROM accounts WHERE id = ?').get('a').server_state_json);
  state.round = 2;
  state.levels.pick = 12;
  let inject = true;
  const racingDb = {
    ...db,
    prepare(query) {
      const prepared = db.prepare(query);
      return {
        bind(...args) {
          const statement = prepared.bind(...args);
          if (!query.includes('INSERT INTO runs')) return statement;
          return {
            ...statement,
            async first() {
              if (inject) {
                inject = false;
                sql.prepare('UPDATE accounts SET server_state_json = ?, state_revision = state_revision + 1 WHERE id = ?')
                  .run(JSON.stringify(state), 'a');
              }
              return statement.first();
            },
          };
        },
      };
    },
  };
  const start = () => worker.fetch(new Request('https://api.test/api/runs', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'campaign', requestId: id, protocol: 2 }),
  }), { DB: racingDb, RANKED_ENABLED: 'true' });

  const rejected = await start();
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).error, 'state_revision_conflict');
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 0);

  const accepted = await start();
  assert.equal(accepted.status, 201);
  const ticket = await accepted.json();
  assert.equal(ticket.config.round, 2);
  assert.equal(ticket.config.levels.pick, 12);
  assert.equal(sql.prepare('SELECT state_revision FROM runs WHERE id = ?').get(id).state_revision, 1);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM runs WHERE mode = 'campaign'").get().n, 1);

  sql.prepare('UPDATE accounts SET state_revision = state_revision + 1 WHERE id = ?').run('a');
  const recovered = await start();
  assert.equal(recovered.status, 201);
  assert.deepEqual(await recovered.json(), ticket);
});
