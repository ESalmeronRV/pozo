import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { RELICS } from '../src/lore.js';
import { parseSave } from '../src/save.js';
import { fixture, token, runId } from './replay-block-fixture.js';

const resetId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ids = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
];

function call(db, path, body) {
  return worker.fetch(new Request(`https://api.test${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { DB: db, RANKED_ENABLED: 'true' });
}

const start = (db, mode, requestId) => call(db, '/api/runs', { mode, requestId, protocol: 2 });
const reset = (db, requestId = resetId, revision = 0, generation = 0) =>
  call(db, '/api/campaign/reset', { requestId, revision, generation });

test('attempt counts, daily unlock and reset are scoped to the current generation', async () => {
  const { db, sql } = await fixture('campaign');
  sql.exec('DELETE FROM runs');
  assert.equal((await start(db, 'daily', ids[0])).status, 409);
  const unlocked = parseSave(null);
  unlocked.relics = RELICS.map((_, index) => index);
  unlocked.sealed = true;
  sql.prepare('UPDATE accounts SET server_state_json = ?').run(JSON.stringify(unlocked));
  assert.equal((await start(db, 'daily', ids[0])).status, 201);
  assert.equal((await start(db, 'daily', ids[1])).status, 409);
  for (const id of ids.slice(0, 3)) {
    const campaignId = id.replace(/^./, 'a');
    assert.equal((await start(db, 'campaign', campaignId)).status, 201);
  }
  assert.equal((await start(db, 'campaign', ids[3])).status, 409);
  assert.deepEqual(await (await call(db, '/api/runs/status?mode=campaign')).json(), {
    mode: 'campaign', day: new Date().toISOString().slice(0, 10), used: true, attempts: 3, limit: 3, generation: 0,
  });
  sql.exec("INSERT INTO leaderboard VALUES ('a', 'campaign', '2026-01-01', 100, '2026-01-01')");
  const response = await reset(db);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { generation: 1 });
  assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 1);
  assert.equal((await (await call(db, '/api/runs/status?mode=campaign')).json()).attempts, 0);
  assert.equal((await (await call(db, '/api/runs/status?mode=daily')).json()).attempts, 0);
  const oldCampaign = await start(db, 'campaign', ids[0].replace(/^./, 'a'));
  assert.equal(oldCampaign.status, 409);
  assert.equal((await oldCampaign.json()).error, 'run_invalidated');
  const oldDaily = await start(db, 'daily', ids[0]);
  assert.equal(oldDaily.status, 409);
  assert.equal((await oldDaily.json()).error, 'run_invalidated');
  assert.equal((await start(db, 'daily', ids[3])).status, 409);
  assert.equal((await start(db, 'campaign', ids[3])).status, 201);
  assert.equal((await call(db, `/api/runs/${ids[0]}/segments`)).status, 404);
  assert.deepEqual(await (await reset(db)).json(), { generation: 1 });
  assert.equal(sql.prepare('SELECT progress_generation FROM accounts').get().progress_generation, 1);
  assert.equal((await reset(db, ids[0])).status, 409);
});

test('a reset invalidates in-flight old segments before their transaction commits', async () => {
  const { db, sql } = await fixture('campaign');
  let release, notify;
  const waiting = new Promise(resolve => { release = resolve; });
  const reached = new Promise(resolve => { notify = resolve; });
  const gated = {
    prepare: query => db.prepare(query),
    async batch(statements) {
      notify();
      await waiting;
      return db.batch(statements);
    },
  };
  const pending = call(gated, `/api/runs/${runId}/segments`, { offset: 0, inputs: '0'.repeat(125), final: false });
  await reached;
  assert.equal((await reset(db)).status, 200);
  release();
  assert.equal((await pending).status, 409);
  assert.equal(sql.prepare('SELECT verified_frames FROM runs WHERE id = ?').get(runId).verified_frames, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 0);
});

for (const mode of ['campaign', 'daily']) {
  test(`a reset prevents a pending ${mode} result from publishing`, async () => {
    const { db, sql, replay } = await fixture(mode);
    const finalOffset = Math.floor((replay.length - 1) / 125) * 125;
    for (let offset = 0; offset < finalOffset; offset += 125) {
      assert.equal((await call(db, `/api/runs/${runId}/segments`, {
        offset, inputs: replay.slice(offset, offset + 125), final: false,
      })).status, 200);
    }
    let release, notify;
    const waiting = new Promise(resolve => { release = resolve; });
    const reached = new Promise(resolve => { notify = resolve; });
    const gated = {
      prepare: query => db.prepare(query),
      async batch(statements) {
        notify();
        await waiting;
        return db.batch(statements);
      },
    };
    const pending = call(gated, `/api/runs/${runId}/segments`, {
      offset: finalOffset, inputs: replay.slice(finalOffset), final: true,
    });
    await reached;
    assert.equal((await reset(db)).status, 200);
    release();
    assert.equal((await pending).status, 409);
    assert.equal(sql.prepare('SELECT count(*) AS n FROM leaderboard').get().n, 0);
    assert.equal(sql.prepare('SELECT completed_at FROM runs WHERE id = ?').get(runId).completed_at, null);
    assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 1);
  });
}

test('concurrent starts consume at most three campaign attempts and retries do not consume another', async () => {
  const { db, sql } = await fixture('campaign');
  sql.exec('DELETE FROM runs');
  const replies = await Promise.all(ids.map(id => start(db, 'campaign', id)));
  assert.deepEqual(replies.map(response => response.status).sort(), [201, 201, 201, 409]);
  const acceptedId = ids[replies.findIndex(response => response.status === 201)];
  assert.equal((await start(db, 'campaign', acceptedId)).status, 201);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 3);
});

test('simultaneous resets with the same request are idempotent', async () => {
  const { db, sql } = await fixture('campaign');
  const responses = await Promise.all([reset(db), reset(db)]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  assert.deepEqual(await Promise.all(responses.map(response => response.json())), [{ generation: 1 }, { generation: 1 }]);
  assert.equal(sql.prepare('SELECT progress_generation FROM accounts').get().progress_generation, 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM progress_reset_receipts').get().n, 1);
});

test('reset and its receipt roll back together when the database batch fails', async () => {
  const { db, sql } = await fixture('campaign');
  db.failNextBatch();
  assert.equal((await reset(db)).status, 500);
  assert.equal(sql.prepare('SELECT progress_generation FROM accounts').get().progress_generation, 0);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM progress_reset_receipts').get().n, 0);
  assert.equal((await reset(db)).status, 200);
});
