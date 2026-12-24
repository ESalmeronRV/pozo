import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient } from '../src/cloud.js';
import { STOCK } from '../src/game.js';

test('las peticiones clasificadas usan la credencial explícita, no la posterior del almacenamiento', async () => {
  const requests = [];
  const bodies = [
    { revision: 1, state: {}, classification: 'server-authoritative' },
    { runId: '123e4567-e89b-12d3-a456-426614174000', mode: 'campaign', day: '2026-12-23',
      config: { seed: 1, levels: {}, relics: [], round: 0, seal: false, open: false, gifts: [], lift: false },
      replay: { maxFrames: 100 } },
    { revision: 2, state: {}, classification: 'server-authoritative' },
    { mode: 'campaign', day: '2026-12-23', classification: 'server-replayed',
      outcome: { depth: 1, won: false, minerals: STOCK.map(() => 0), relics: [], bossSlain: false, frames: 1 } },
  ];
  const client = new CloudClient({
    baseUrl: 'https://example.invalid',
    storage: { getItem: () => 'new-token' },
    fetchImpl: async (url, init) => {
      requests.push(init.headers.Authorization);
      return new Response(JSON.stringify(bodies.shift()), { status: 200 });
    },
  });
  await client.getCampaignState('old-token');
  await client.startRun('campaign', 'old-token', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  await client.campaignAction('forge', { revision: 1 }, 'old-token');
  await client.submitReplay('123e4567-e89b-12d3-a456-426614174000', '1', 'old-token');
  assert.deepEqual(requests, Array(4).fill('Bearer old-token'));
});
