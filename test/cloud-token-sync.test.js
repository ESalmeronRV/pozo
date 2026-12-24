import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient } from '../src/cloud.js';

test('la comparación y sobrescritura usan el token capturado', async () => {
  const headers = [], responses = [
    { version: 1, revision: 1, value: {}, classification: 'legacy-unclassified' },
    { version: 1, revision: 2, value: {}, classification: 'legacy-unclassified' },
  ];
  const client = new CloudClient({
    baseUrl: 'https://example.invalid',
    storage: { getItem: () => 'B' },
    fetchImpl: async (url, init) => {
      headers.push(init.headers.Authorization);
      return new Response(JSON.stringify(responses.shift()), { status: 200 });
    },
  });
  await client.getSave('A');
  await client.putSave({}, 1, 'A');
  assert.deepEqual(headers, ['Bearer A', 'Bearer A']);
});
