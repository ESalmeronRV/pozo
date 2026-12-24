import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient } from '../src/cloud.js';
import { mergeCampaignRunStatus } from '../src/save.js';

test('el cliente usa el contrato de país y reinicio sin alterar la credencial', async () => {
  const calls = [];
  const replies = [
    { account: { id: 'a', alias: 'A', revision: 1, country: 'ES', showCountry: false } },
    { generation: 3 },
    { revision: 9, generation: 3, state: {}, classification: 'server-authoritative' },
  ];
  const client = new CloudClient({
    baseUrl: 'https://example.test',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return Response.json(replies.shift());
    },
  });
  assert.equal((await client.updateCountryVisibility(false, 'key')).showCountry, false);
  const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.deepEqual(await client.resetCampaign({ requestId, revision: 8, generation: 2 }, 'key'), { generation: 3 });
  assert.equal((await client.getCampaignState('key')).generation, 3);
  assert.deepEqual(JSON.parse(calls[0].init.body), { showCountry: false });
  assert.deepEqual(JSON.parse(calls[1].init.body), { requestId, revision: 8, generation: 2 });
  assert.equal(calls[2].url, 'https://example.test/api/campaign/state');
  assert.ok(calls.every(call => call.init.headers.Authorization === 'Bearer key'));
  await assert.rejects(client.resetCampaign({ requestId: 'invalid', revision: 8, generation: 2 }, 'key'), { code: 'invalid_reset' });
});

test('una consulta antigua no reduce los intentos confirmados del mismo día', () => {
  const previous = { mode: 'campaign', day: '2026-12-24', attempts: 2, limit: 3, used: false };
  const older = { ...previous, attempts: 1 };
  assert.deepEqual(mergeCampaignRunStatus(previous, older), previous);
  assert.deepEqual(mergeCampaignRunStatus(previous, { ...older, day: '2026-12-25' }), { ...older, day: '2026-12-25' });
});
