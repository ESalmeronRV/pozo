import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createDaily, createGame, rankedCheckpoint, RANKED_BLOCK_FRAMES, stepRanked } from '../src/game.js';
import { fixture, runId, token } from './replay-block-fixture.js';

const request = (db, body) => worker.fetch(new Request(`https://api.test/api/runs/${runId}/segments`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
}), { DB: db, RANKED_ENABLED: 'true' });
const getCheckpoint = db => worker.fetch(new Request(`https://api.test/api/runs/${runId}/segments`, {
  headers: { Authorization: `Bearer ${token}` },
}), { DB: db, RANKED_ENABLED: 'true' });

for (const mode of ['campaign', 'daily']) {
  test(`${mode}: full segments and a short final reproduce each live checkpoint and outcome`, async () => {
    const { sql, db } = await fixture(mode);
    const config = JSON.parse(sql.prepare('SELECT config_json FROM runs').get().config_json);
    const game = mode === 'daily' ? createDaily(config.seed)
      : createGame(config.seed, config.levels, config.relics, config);
    let offset = 0;
    while (!game.over) {
      let inputs = '';
      for (let i = 0; i < RANKED_BLOCK_FRAMES && !game.over; i++) {
        const mask = Math.floor((offset + i) / 37) % 8;
        inputs += mask;
        stepRanked(game, { left: !!(mask & 1), right: !!(mask & 2), jet: !!(mask & 4) });
      }
      const response = await request(db, { offset, inputs, final: game.over });
      assert.equal(response.status, 200, await response.clone().text());
      const body = await response.json();
      offset += inputs.length;
      assert.equal(body.nextOffset, offset);
      if (!game.over) {
        assert.equal(Object.hasOwn(body, 'checkpoint'), false);
        const current = await (await getCheckpoint(db)).json();
        assert.equal(current.offset, offset);
        assert.equal(current.checkpoint, rankedCheckpoint(game));
        assert.equal(sql.prepare('SELECT checkpoint_json FROM runs').get().checkpoint_json, current.checkpoint);
      } else {
        assert.deepEqual(body.outcome, {
          depth: game.depth, won: game.won, minerals: [...game.minerals],
          relics: [...game.relics], bossSlain: Boolean(game.bossDown), frames: offset,
        });
      }
    }
  });
}

test('invalid, missing and overlapping offsets never advance the SQLite cursor', async () => {
  const { sql, db } = await fixture();
  for (const body of [
    { offset: -1, inputs: '0', final: false },
    { offset: 0.5, inputs: '0', final: false },
    { offset: Number.MAX_SAFE_INTEGER, inputs: '0', final: false },
    { offset: 0, inputs: '', final: false },
    { offset: 0, inputs: '0'.repeat(126), final: false },
    { offset: 0, inputs: '8', final: false },
    { offset: 0, inputs: '0', final: true },
  ]) {
    assert.equal((await request(db, body)).status, 422, JSON.stringify(body));
    assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
  }
  assert.equal((await request(db, { offset: 0, inputs: '0'.repeat(125), final: false })).status, 200);
  for (const offset of [1, 124, 126]) {
    assert.equal((await request(db, { offset, inputs: '0'.repeat(RANKED_BLOCK_FRAMES), final: false })).status, 409);
    assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 125);
  }
  assert.equal(sql.prepare('SELECT count(*) AS n FROM replay_segment_receipts').get().n, 1);
});
