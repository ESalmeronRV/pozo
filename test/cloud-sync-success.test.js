import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { parseSave } from '../src/save.js';

test('una comparación vigente permite resolver en ambos sentidos', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
  for (const choice of ['local', 'remote']) {
    const local = parseSave(null), remote = parseSave(JSON.stringify({ best: 20 }));
    let writtenToken;
    const steps = [];
    const context = vm.createContext({
      $: () => null, Date, JSON, parseSave,
      cloud: { credentials: { get: () => 'A' }, getSave: async () => ({ value: remote, revision: 1 }),
        putSave: async (value, revision, token) => { writtenToken = token; } },
      snapshot: () => ({ save: local, exists: true, persistent: true }),
      update: fn => { steps.push('aplicar'); return fn(local); }, dayKey: () => '2026-12-23',
      downloadText: () => { steps.push('respaldar'); }, setOnlineStatus() {}, showOnlineError() {},
    });
    vm.runInContext(`let cloudAccountToken = 'A', volatileCloudToken = false, cloudSession = 0,
      cloudConflict = null, cloudResolving = false, storageOk = true;
      ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
      ${part('function localSaveSnapshot()', 'function visibleKey()')}`, context);
    await vm.runInContext('syncLegacySave()', context);
    await vm.runInContext(choice === 'local' ? 'chooseLocalSave()' : 'chooseRemoteSave()', context);
    assert.equal(vm.runInContext('cloudConflict', context), null);
    assert.equal(choice === 'local' ? writtenToken : local.best, choice === 'local' ? 'A' : 20);
    if (choice === 'remote') assert.deepEqual(steps, ['respaldar', 'aplicar']);
  }
});
