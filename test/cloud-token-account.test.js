import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient } from '../src/cloud.js';

test('alias y rotación usan la credencial explícita, no la posterior del almacenamiento', async () => {
  const headers = [], responses = [
    { account: { id: 'A', alias: 'Nuevo', revision: 0 } },
  ];
  const client = new CloudClient({
    baseUrl: 'https://example.invalid',
    locks: { request: async (name, action) => action() },
    storage: { getItem: () => 'other', setItem() {} },
    fetchImpl: async (url, init) => {
      headers.push(init.headers.Authorization);
      return new Response(JSON.stringify(url.endsWith('/rotate-key-recoverable') ? JSON.parse(init.body) : responses.shift()), { status: 200 });
    },
  });
  await client.updateAlias('Nuevo', 'original');
  await client.rotateKey({ token: 'original', confirmCandidate: async () => true });
  assert.deepEqual(headers, ['Bearer original', 'Bearer original']);
});
