import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createGame, stepRanked } from '../src/game.js';
import { fixture, token } from './replay-block-fixture.js';

const request = (db, path, body) => worker.fetch(new Request(`https://api.test${path}`, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}), { DB: db, RANKED_ENABLED: 'true' });

for (const previousDepth of [0, 100000]) {
  test(`reset preserves a ranked score of ${previousDepth} when a new run finishes`, async () => {
    const { db, sql } = await fixture('campaign');
    try {
      const day = new Date().toISOString().slice(0, 10);
      sql.prepare('INSERT INTO leaderboard VALUES (?, ?, ?, ?, ?)').run('a', 'campaign', day, previousDepth, '2026-01-01');
      sql.prepare('INSERT INTO leaderboard VALUES (?, ?, ?, ?, ?)').run('a', 'daily', day, 42, '2026-01-01');
      sql.exec("UPDATE accounts SET country = 'ES', show_country = 0");
      const reset = await request(db, '/api/campaign/reset', {
        requestId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', revision: 0, generation: 0,
      });
      assert.equal(reset.status, 200);
      const start = await request(db, '/api/runs', {
        mode: 'campaign', requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', protocol: 2,
      });
      assert.equal(start.status, 201);
      const ticket = await start.json();
      const game = createGame(ticket.config.seed, ticket.config.levels, ticket.config.relics, ticket.config);
      let replay = '';
      while (!game.over && replay.length < 10000) {
        replay += '0';
        stepRanked(game, {});
      }
      assert.equal(game.over, true);
      assert.ok(game.depth > 0 && game.depth < 100000);
      let final;
      for (let offset = 0; offset < replay.length; offset += 125) {
        final = { offset, inputs: replay.slice(offset, offset + 125), final: offset + 125 >= replay.length };
        assert.equal((await request(db, `/api/runs/${ticket.runId}/segments`, final)).status, 200);
      }
      assert.equal((await request(db, `/api/runs/${ticket.runId}/segments`, final)).status, 200);
      const ranking = await (await request(db, `/api/leaderboard?mode=campaign&day=${day}`)).json();
      assert.equal(ranking.entries.length, 1);
      assert.equal(ranking.entries[0].depth, Math.max(previousDepth, game.depth));
      assert.equal(ranking.entries[0].country, null);
      if (previousDepth > game.depth) assert.equal(ranking.entries[0].updatedAt, '2026-01-01');
      const daily = await (await request(db, `/api/leaderboard?mode=daily&day=${day}`)).json();
      assert.equal(daily.entries[0].depth, 42);
      assert.equal(daily.entries[0].country, null);
      assert.equal(JSON.parse(sql.prepare("SELECT server_state_json FROM accounts WHERE id = 'a'").get().server_state_json).runs, 1);
    } finally {
      sql.close();
    }
  });
}
