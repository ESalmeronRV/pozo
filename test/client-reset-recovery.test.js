import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverProgressReset, readProgressReset, parseSave, savePendingRanked, loadPendingRanked, localProgressFence, update, chooseCampaignSnapshot, PROGRESS_WRITE_LOCK, acquireProgressLease, suspendProgressLease } from '../src/save.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const makeStorage = () => {
  const map = new Map([['pozo', JSON.stringify({ best: 40, runs: 2 })], ['pozo.cloud.credential', 'secret']]);
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
};
const makeLocks = () => {
  const held = new Set();
  return { async request(name, _opts, fn) {
    if (held.has(name)) return fn(null);
    held.add(name);
    try { return await fn({}); } finally { held.delete(name); }
  } };
};

test('una respuesta perdida se recupera con el mismo UUID tras recargar, sin borrar cuenta ni clasificación', async () => {
  const storage = makeStorage(), locks = makeLocks();
  savePendingRanked(storage, { accountId: 'a', mode: 'campaign', runId, config: null, day: '', replay: '' });
  let generation = 2, posts = 0, applied = 0;
  const args = {
    storage, locks, accountId: 'a', newId: () => id,
    readState: async () => ({ revision: generation + 10, generation, state: {} }),
    reset: async body => {
      posts++;
      assert.equal(body.requestId, id);
      if (!applied) { applied++; generation++; throw new Error('network_error'); }
      return { generation };
    },
  };
  await assert.rejects(recoverProgressReset(args), /network_error/);
  assert.equal(readProgressReset(storage).phase, 'pending');
  assert.equal(parseSave(storage.getItem('pozo')).best, 40);
  const result = await recoverProgressReset({ ...args, newId: () => { throw new Error('no nuevo UUID'); } });
  assert.equal(result.journal.generation, 3);
  assert.equal(posts, 2);
  assert.equal(applied, 1);
  assert.equal(parseSave(storage.getItem('pozo')).runs, 0);
  assert.equal(loadPendingRanked(storage, 'a'), null);
  assert.equal(storage.getItem('pozo.cloud.credential'), 'secret');
});

test('una respuesta vieja no borra progreso local nuevo ni la cola de otra cuenta', async () => {
  const storage = makeStorage(), locks = makeLocks();
  let resume;
  const waiting = new Promise(resolve => { resume = resolve; });
  const args = {
    storage, locks, accountId: 'a', newId: () => id,
    readState: async () => ({ revision: 1, generation: 0, state: {} }),
    reset: async () => { await waiting; return { generation: 1 }; },
  };
  // El estado leído después de confirmar debe reflejar la nueva generación.
  let reads = 0;
  args.readState = async () => ({ revision: ++reads, generation: reads > 1 ? 1 : 0, state: {} });
  const operation = recoverProgressReset(args);
  await new Promise(resolve => setImmediate(resolve));
  storage.setItem('pozo', JSON.stringify({ best: 999 }));
  resume();
  await assert.rejects(operation, /reset_local_changed/);
  assert.equal(parseSave(storage.getItem('pozo')).best, 999);
  assert.equal(readProgressReset(storage).phase, 'pending');
  await assert.rejects(recoverProgressReset({ ...args, accountId: 'b' }), /reset_account_mismatch/);
});

test('reinicio local exige almacenamiento y exclusión, y no toca la credencial', async () => {
  const storage = makeStorage(), locks = makeLocks();
  await recoverProgressReset({ storage, locks, accountId: null, newId: () => id });
  assert.equal(parseSave(storage.getItem('pozo')).best, 0);
  assert.equal(readProgressReset(storage).phase, 'complete');
  assert.equal(storage.getItem('pozo.cloud.credential'), 'secret');
  await assert.rejects(recoverProgressReset({ storage, locks: null, accountId: null }), /reset_lock_unavailable/);
});

test('el descenso anterior no escribe durante ni después del reinicio', async () => {
  const storage = makeStorage(), locks = makeLocks();
  const old = globalThis.localStorage;
  globalThis.localStorage = storage;
  try {
    const fence = localProgressFence();
    let resume, reads = 0;
    const waiting = new Promise(resolve => { resume = resolve; });
    const operation = recoverProgressReset({
      storage, locks, accountId: 'a', newId: () => id,
      readState: async () => ({ revision: ++reads, generation: reads > 1 ? 1 : 0, state: {} }),
      reset: async () => { await waiting; return { generation: 1 }; },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(update(save => { save.best = 600; }, fence), false);
    resume();
    await operation;
    assert.equal(update(save => { save.best = 700; }, fence), false);
    assert.equal(parseSave(storage.getItem('pozo')).best, 0);
    update(save => { save.best = 30; }, localProgressFence());
    assert.equal(parseSave(storage.getItem('pozo')).best, 30);
  } finally { globalThis.localStorage = old; }
});

test('la confirmación antigua no autoriza reiniciar un estado cambiado', async () => {
  const storage = makeStorage(), locks = makeLocks();
  let posts = 0;
  await assert.rejects(recoverProgressReset({
    storage, locks, accountId: 'a', newId: () => id,
    confirmation: { localBefore: storage.getItem('pozo'), revision: 1, generation: 0 },
    readState: async () => ({ revision: 2, generation: 0, state: {} }),
    reset: async () => { posts++; },
  }), /reset_confirmation_stale/);
  assert.equal(posts, 0);
  assert.equal(readProgressReset(storage), null);
});

test('una lectura remota inválida no crea un diario irrecuperable ni envía el borrado', async () => {
  const storage = makeStorage(), locks = makeLocks();
  let posted = false;
  await assert.rejects(recoverProgressReset({
    storage, locks, accountId: 'a', newId: () => id,
    readState: async () => null, reset: async () => { posted = true; },
  }), /invalid_reset_state/);
  assert.equal(readProgressReset(storage), null);
  assert.equal(posted, false);
});

test('una respuesta de generación antigua no sustituye el estado nuevo después de recargar', async () => {
  const storage = makeStorage(), locks = makeLocks();
  let generation = 4;
  await recoverProgressReset({
    storage, locks, accountId: 'a', newId: () => id,
    readState: async () => ({ revision: 10, generation, state: {} }),
    reset: async () => { generation++; return { generation }; },
  });
  const newest = { generation: 5, revision: 14, state: { best: 500 } };
  assert.equal(chooseCampaignSnapshot(newest, { generation: 4, revision: 100, state: {} }, storage, 'a'), newest);
  assert.equal(chooseCampaignSnapshot(newest, { generation: 5, revision: 13, state: {} }, storage, 'a'), newest);
  assert.equal(chooseCampaignSnapshot(null, { generation: 4, revision: 100, state: {} }, storage, 'a'), null);
  const later = { generation: 5, revision: 15, state: {} };
  assert.equal(chooseCampaignSnapshot(newest, later, storage, 'a'), later);
});

test('un conflicto definitivo cancela el reinicio sin borrar ni repetir con otro UUID', async () => {
  const storage = makeStorage(), locks = makeLocks();
  const result = await recoverProgressReset({
    storage, locks, accountId: 'a', newId: () => id,
    readState: async () => ({ revision: 3, generation: 0, state: {} }),
    reset: async () => { throw { code: 'state_revision_conflict', status: 409 }; },
  });
  assert.equal(result.cancelled, true);
  assert.equal(readProgressReset(storage).phase, 'complete');
  assert.equal(parseSave(storage.getItem('pozo')).best, 40);
});

test('el reinicio espera a los escritores locales y no borra una escritura en vuelo', async () => {
    const storage = makeStorage();
    let release, posted = false, reads = 0;
    const writerReleased = new Promise(resolve => { release = resolve; });
    const locks = { async request(name, options, fn) {
      if (name === PROGRESS_WRITE_LOCK && options.mode === 'exclusive') await writerReleased;
      return fn({});
    } };
    const operation = recoverProgressReset({
      storage, locks, accountId: 'a', newId: () => id,
      readState: async () => ({ revision: ++reads, generation: reads > 1 ? 1 : 0, state: {} }),
      reset: async () => { posted = true; return { generation: 1 }; },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(readProgressReset(storage).phase, 'pending');
    assert.equal(posted, false);
    storage.setItem('pozo', JSON.stringify({ best: 800 }));
    release();
    await assert.rejects(operation, /reset_local_changed/);
    assert.equal(parseSave(storage.getItem('pozo')).best, 800);
});

test('las escrituras locales requieren el bloqueo compartido cuando está habilitado', async () => {
    const storage = makeStorage(), locks = makeLocks();
    const old = globalThis.localStorage;
    globalThis.localStorage = storage;
    try {
      assert.equal(await acquireProgressLease(locks, storage), true);
      update(save => { save.best = 50; });
      assert.equal(parseSave(storage.getItem('pozo')).best, 50);
      suspendProgressLease();
      assert.equal(update(save => { save.best = 100; }), false);
      assert.equal(parseSave(storage.getItem('pozo')).best, 50);
    } finally { suspendProgressLease(); globalThis.localStorage = old; }
});
