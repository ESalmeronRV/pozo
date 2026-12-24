import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendSegmentedInput, stageRankedSegment, commitRankedSegment, loadPendingRanked, savePendingRanked, syncRankedSegment,
} from '../src/save.js';

function storage() {
  const values = new Map();
  return {
    fail: false,
    getItem: key => values.get(key) ?? null,
    setItem(key, value) { if (this.fail) throw new Error('quota'); values.set(key, value); },
    removeItem: key => values.delete(key),
  };
}
const makeRecord = () => ({
  protocol: 2, accountId: 'player', runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  mode: 'campaign', day: '2026-01-01', config: { seed: 1 }, cursor: 0,
  checkpoint: null, inputs: '', inflight: null, result: null,
});

test('write-ahead input and in-flight segment survive failure and reload', () => {
  const store = storage();
  let record = makeRecord();
  savePendingRanked(store, record);
  for (let i = 0; i < 125; i++) record = appendSegmentedInput(store, record, 0);
  record = stageRankedSegment(store, record, false);
  assert.deepEqual(loadPendingRanked(store, 'player'), record);
  assert.deepEqual(record.inflight, { offset: 0, inputs: '0'.repeat(125), final: false });
  store.fail = true;
  assert.throws(() => appendSegmentedInput(store, record, 1), /quota/);
  assert.deepEqual(loadPendingRanked(store, 'player'), record);
  const ack = { mode: record.mode, day: record.day, offset: 0, nextOffset: 125, classification: 'segment-verified' };
  const status = { mode: record.mode, day: record.day, offset: 125, checkpoint: '{"state":1}', outcome: null };
  assert.throws(() => commitRankedSegment(store, record, ack, status), /quota/);
  assert.deepEqual(loadPendingRanked(store, 'player'), record);
  store.fail = false;
  record = commitRankedSegment(store, record, ack, status);
  assert.equal(record.cursor, 125);
  assert.equal(record.inputs, '');
  assert.equal(record.checkpoint, status.checkpoint);
  assert.equal(record.inflight, null);
});

test('another device advancing cannot discard locally stored inputs', () => {
  const store = storage();
  let record = makeRecord();
  savePendingRanked(store, record);
  for (let i = 0; i < 130; i++) record = appendSegmentedInput(store, record, 0);
  record = stageRankedSegment(store, record, false);
  const ack = { mode: record.mode, day: record.day, offset: 0, nextOffset: 125, classification: 'segment-verified' };
  const status = { mode: record.mode, day: record.day, offset: 250, checkpoint: '{"state":2}', outcome: null };
  assert.throws(() => commitRankedSegment(store, record, ack, status), /segment_conflict/);
  assert.deepEqual(loadPendingRanked(store, 'player'), record);
});

test('inputs recorded while POST and GET wait remain queued after the acknowledgement', async () => {
  const store = storage(), owner = { record: makeRecord(), ended: false };
  savePendingRanked(store, owner.record);
  for (let i = 0; i < 125; i++) owner.record = appendSegmentedInput(store, owner.record, 0);
  let resolvePost, resolveGet, startedGet;
  const getStarted = new Promise(resolve => { startedGet = resolve; });
  const postResult = new Promise(resolve => { resolvePost = resolve; });
  const getResult = new Promise(resolve => { resolveGet = resolve; });
  const sync = syncRankedSegment({
    storage: store, owner, current: () => true,
    post: () => postResult,
    get: () => { startedGet(); return getResult; },
  });
  owner.record = appendSegmentedInput(store, owner.record, 1);
  resolvePost({ mode: 'campaign', day: '2026-01-01', offset: 0, nextOffset: 125, classification: 'segment-verified' });
  await getStarted;
  owner.record = appendSegmentedInput(store, owner.record, 2);
  resolveGet({ mode: 'campaign', day: '2026-01-01', offset: 125, checkpoint: '{"state":1}', outcome: null });
  assert.equal(await sync, true);
  assert.equal(owner.record.inputs, '12');
  assert.equal(owner.record.cursor, 125);
  assert.deepEqual(loadPendingRanked(store, 'player'), owner.record);
});
