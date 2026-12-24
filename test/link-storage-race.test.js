import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient } from '../src/cloud.js';

const deferred = () => {
  let resolve;
  const promise = new Promise(ok => { resolve = ok; });
  return { promise, resolve };
};

test('enlazar no sobrescribe una credencial cambiada antes de recibir la respuesta', async () => {
  let stored = 'old';
  const request = deferred();
  const client = new CloudClient({
    baseUrl: 'https://example.invalid',
    locks: { request: async (name, action) => action() },
    storage: { getItem: () => stored, setItem: (key, value) => { stored = value; } },
    fetchImpl: () => request.promise,
  });
  const pending = client.linkAccount('key-A');
  stored = 'key-B';
  request.resolve(new Response(JSON.stringify({
    account: { id: 'A', alias: 'A', revision: 0, saveVersion: 1 },
  }), { status: 200 }));
  await assert.rejects(pending, { code: 'session_changed' });
  assert.equal(stored, 'key-B');
});

test('una llave cambiada tras validar A no asocia A a B ni reanuda el replay', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf("$('#account-link')?.addEventListener"),
    source.indexOf("$('#account-copy')?.addEventListener"));
  let stored = 'old', resumes = 0, displayed = 0;
  const request = deferred(), elements = {};
  const context = vm.createContext({
    $: selector => elements[selector] ??= { value: ' key-A ', addEventListener(type, fn) { this.handler = fn; } },
    cloud: { credentials: { get: () => stored }, linkAccount: () => request.promise },
    showAccount: () => { displayed++; }, setOnlineStatus() {}, showOnlineError() {},
    restoreCampaignState: async () => {}, resumeRankedForAccount: () => { resumes++; },
  });
  vm.runInContext(`let rankedRun = null, cloudSession = 0, accountOperation = 0, revealedKey = '', cloudAccountToken = null,
    volatileCloudToken = false, volatilePreviousToken = null;\n${handler}`, context);
  const pending = elements['#account-link'].handler({ preventDefault() {} });
  stored = 'key-B';
  request.resolve({ id: 'A', alias: 'A' });
  await pending;
  assert.equal(stored, 'key-B');
  assert.equal(vm.runInContext('cloudAccountToken', context), null);
  assert.equal(displayed, 0);
  assert.equal(resumes, 0);
});
