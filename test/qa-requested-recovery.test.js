import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient, CloudError } from '../src/cloud.js';
import { STOCK } from '../src/game.js';
import { RELICS } from '../src/lore.js';
import { readRankedRecovery, commitRankedSegment, savePendingRanked, loadPendingRanked } from '../src/save.js';

const day = '2026-01-01', runId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const outcome = { depth: 1, won: false, minerals: STOCK.map(() => 0), relics: [], bossSlain: false, frames: 1 };
const badLists = [
  { minerals: [0] }, { minerals: [...STOCK.map(() => 0), 0] },
  { minerals: STOCK.map((_, i) => i ? 0 : -1) },
  { minerals: STOCK.map((_, i) => i ? 0 : 1.5) },
  { minerals: STOCK.map((_, i) => i ? 0 : Number.MAX_SAFE_INTEGER + 1) },
  { relics: [-1] }, { relics: [RELICS.length] }, { relics: [0, 0] }, { relics: ['0'] },
];

test('lectura interrumpida 503 reintenta una vez y respeta la sesión', async () => {
  const interrupted = new CloudError('invalid_response', { status: 503, cause: new TypeError('terminated') });
  let calls = 0;
  assert.equal(await readRankedRecovery(async () => {
    if (++calls === 1) throw interrupted;
    return 'ok';
  }, () => true), 'ok');
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(readRankedRecovery(async () => { calls++; throw interrupted; }, () => true), interrupted);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(readRankedRecovery(async () => { calls++; throw interrupted; }, () => false));
  assert.equal(calls, 0);
  calls = 0;
  await assert.rejects(readRankedRecovery(async () => { calls++; throw interrupted; }, () => calls === 0));
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(readRankedRecovery(async () => {
    calls++;
    throw new CloudError('invalid_response', { status: 503, cause: new SyntaxError('json') });
  }, () => true));
  assert.equal(calls, 1);
});

test('acuse, estado y replay legado rechazan minerales y reliquias inválidos', async () => {
  for (const bad of badLists) {
    const invalid = { ...outcome, ...bad };
    const ack = { mode: 'campaign', day, offset: 0, nextOffset: 1, classification: 'server-replayed', outcome: invalid };
    const status = { mode: 'campaign', day, offset: 1, checkpoint: null, outcome: invalid };
    for (const [method, response] of [
      ['post', ack], ['get', status],
      ['legacy', { mode: 'campaign', day, classification: 'server-replayed', outcome: invalid }],
    ]) {
      const api = new CloudClient({ baseUrl: 'https://worker.example', fetchImpl: async () => new Response(JSON.stringify(response)) });
      const request = method === 'post' ? api.postRankedSegment(runId, { offset: 0, inputs: '0', final: true }, 'key')
        : method === 'get' ? api.getRankedSegments(runId, 'key') : api.submitReplay(runId, '0', 'key');
      await assert.rejects(request, { code: 'invalid_response' }, `${method}: ${JSON.stringify(bad)}`);
    }
    const values = new Map(), storage = {
      getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    };
    const record = { protocol: 2, accountId: 'a', runId, mode: 'campaign', day,
      config: { seed: 1 }, cursor: 0, checkpoint: null, inputs: '0',
      inflight: { offset: 0, inputs: '0', final: true }, result: null };
    savePendingRanked(storage, record);
    assert.throws(() => commitRankedSegment(storage, record, ack, status), /segment_conflict/);
    assert.deepEqual(loadPendingRanked(storage, 'a'), record);
  }
});
