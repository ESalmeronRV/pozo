import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { parseSave } from '../src/save.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const deferred = () => {
  let resolve;
  const promise = new Promise(ok => { resolve = ok; });
  return { promise, resolve };
};

test('una comparación A nunca aplica ni sobrescribe con la credencial B', async () => {
  for (const stage of ['compare', 'local', 'remote', 'revision']) {
    let token = 'A', reads = [], writes = [], applied = 0, downloads = 0;
    const request = deferred();
    const local = parseSave(null), remote = parseSave(JSON.stringify({ best: 20 }));
    const context = vm.createContext({
      $: () => null, Date, JSON, parseSave,
      cloud: {
        credentials: { get: () => token },
        getSave: t => { reads.push(t); return stage === 'compare' || reads.length > 1
          ? request.promise : Promise.resolve({ revision: 1, value: remote }); },
        putSave: (value, revision, t) => { writes.push(t); return Promise.resolve(); },
      },
      snapshot: () => ({ save: local, exists: true, persistent: true }),
      update: fn => { applied++; return fn(local); }, dayKey: () => '2026-12-23', downloadText: () => { downloads++; },
      setOnlineStatus() {}, showOnlineError() {},
    });
    vm.runInContext(`let cloudAccountToken = 'A', volatileCloudToken = false, volatilePreviousToken = null,
      cloudSession = 0, cloudConflict = null, cloudResolving = false, storageOk = true;
      ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
      ${part('function localSaveSnapshot()', 'function visibleKey()')}`, context);
    if (stage === 'compare') {
      const comparing = vm.runInContext('syncLegacySave()', context);
      token = 'B';
      request.resolve({ revision: 1, value: remote });
      await comparing;
      assert.equal(vm.runInContext('cloudConflict', context), null);
    } else {
      await vm.runInContext('syncLegacySave()', context);
      assert.ok(vm.runInContext('cloudConflict', context));
      if (stage === 'local') token = 'B';
      const resolving = vm.runInContext(stage === 'local' ? 'chooseLocalSave()' : 'chooseRemoteSave()', context);
      if (stage === 'remote' || stage === 'revision') {
        if (stage === 'remote') token = 'B';
        request.resolve({ revision: stage === 'revision' ? 2 : 1, value: remote });
      }
      await resolving;
      assert.equal(writes.length, 0);
      assert.equal(applied, 0);
      assert.equal(downloads, 0, 'un conflicto obsoleto no descarga una copia local');
    }
    assert.ok(reads.every(t => t === 'A'));
  }
});

test('enlazar manualmente reanuda el replay solo si coincide la cuenta', async () => {
  for (const id of ['A', 'B']) {
    let token = null, resumed = 0;
    const elements = {};
    const context = vm.createContext({
      $: selector => elements[selector] ??= { value: 'key', addEventListener(type, fn) { this.handler = fn; } },
      cloud: { credentials: { get: () => token }, linkAccount: async () => { token = 'key'; return { id }; } },
      setOnlineStatus() {}, showOnlineError() {}, restoreCampaignState: async () => {},
      finishRankedRun: () => { resumed++; },
    });
    vm.runInContext(`let cloudAccount = null, cloudAccountToken = null, volatileCloudToken = false, volatilePreviousToken = null,
      cloudSession = 1, accountOperation = 0, revealedKey = '', game = null,
      rankedRun = { session: 0, accountId: 'A', submitted: false };
      function showAccount(account) { cloudAccount = account; }
      ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
      ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}
      ${part("$('#account-link')?.addEventListener", "$('#account-copy')?.addEventListener")}`, context);
    await elements['#account-link'].handler({ preventDefault() {} });
    assert.equal(resumed, id === 'A' ? 1 : 0);
    assert.equal(vm.runInContext('rankedRun.session', context), id === 'A' ? 1 : 0);
    assert.equal(vm.runInContext('cloudAccountToken', context), 'key');
  }
});
