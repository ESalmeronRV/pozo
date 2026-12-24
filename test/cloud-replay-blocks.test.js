import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient } from '../src/cloud.js';
import { RANKED_BLOCK_FRAMES, STOCK } from '../src/game.js';
import worker from '../worker/index.js';
import { fixture, token } from './replay-block-fixture.js';

const runId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const totalFrames = 2 * RANKED_BLOCK_FRAMES + 1;
const result = {
  mode: 'campaign', day: '2026-01-01', classification: 'server-replayed',
  outcome: { depth: 10, won: false, minerals: STOCK.map(() => 0), relics: [], bossSlain: false, frames: totalFrames },
};
const reply = value => new Response(JSON.stringify(value), { status: 200 });

test('client advances bounded replay verification until final result', async () => {
  const bodies = [];
  const progress = [];
  const client = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      const verifiedFrames = bodies.length * RANKED_BLOCK_FRAMES;
      return reply(verifiedFrames < totalFrames
        ? { mode: 'campaign', day: '2026-01-01', classification: 'replay-verifying', verifiedFrames, totalFrames }
        : result);
    },
  });
  assert.deepEqual(await client.submitReplay(runId, '0'.repeat(totalFrames), 'token', value => progress.push(value)), result);
  assert.deepEqual(progress, [RANKED_BLOCK_FRAMES, 2 * RANKED_BLOCK_FRAMES]);
  assert.deepEqual(bodies, Array.from({ length: 3 }, () => ({ replay: '0'.repeat(totalFrames) })));
});

test('client rejects dishonest or inconsistent verification progress', async () => {
  for (const bad of [
    { verifiedFrames: 0, totalFrames: 201 },
    { verifiedFrames: 100, totalFrames: 200 },
    { verifiedFrames: 201, totalFrames: 201 },
    { verifiedFrames: 100, totalFrames: 201, day: '2026-01-02' },
  ]) {
    let calls = 0;
    const client = new CloudClient({
      baseUrl: 'https://worker.example',
      fetchImpl: async () => {
        calls++;
        if (calls === 1 && bad.day) return reply({
          mode: 'campaign', day: '2026-01-01', classification: 'replay-verifying', verifiedFrames: 100, totalFrames: 201,
        });
        return reply({ mode: 'campaign', day: '2026-01-01', classification: 'replay-verifying', ...bad });
      },
    });
    await assert.rejects(client.submitReplay(runId, '0'.repeat(201), 'token'), { code: 'invalid_response' });
  }
});

test('legacy client fails closed against the segmented backend', async () => {
  const { db, sql, replay } = await fixture('campaign');
  const client = new CloudClient({
    baseUrl: 'https://worker.example',
    fetchImpl: (url, init) => worker.fetch(new Request(url, init), { DB: db, RANKED_ENABLED: 'true' }),
  });
  await assert.rejects(client.submitReplay(runId, replay, token), { code: 'replay_protocol_unavailable' });
  assert.equal(sql.prepare('SELECT verified_frames FROM runs').get().verified_frames, 0);
  assert.equal(sql.prepare('SELECT state_revision FROM accounts').get().state_revision, 0);
});
