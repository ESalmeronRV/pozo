import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const check = part('function currentCloudSession(', '\nconst setOnlineStatus');
const handlers = part("$('#account-rotate')?.addEventListener", "\n$('#account-sync')");
const deferred = () => {
  let resolve;
  const promise = new Promise(ok => { resolve = ok; });
  return { promise, resolve };
};

function harness({ replayOwner = 'A', gameOver = true } = {}) {
  const request = deferred(), elements = {};
  let stored = 'old', saves = 0, calls = [], resumed = [];
  const context = vm.createContext({
    $: selector => elements[selector] ??= { value: 'Nuevo', addEventListener(type, fn) { this.handler = fn; } },
    confirm: () => true,
    cloud: {
      credentials: { get: () => stored },
      rotateKey: async options => {
        calls.push(['rotate', options.token]);
        const result = await request.promise;
        if (!options.isCurrent()) throw { code: 'session_changed' };
        if (result.credentialStored) stored = result.apiKey;
        return result;
      },
      updateAlias: async (alias, token) => { calls.push(['alias', token]); return request.promise; },
    },
    setOnlineStatus() {}, showOnlineError() {}, errorText: () => 'sin almacenamiento',
    finishRankedRun: run => { resumed.push([run.runId, stored, run.session]); },
    showAccount() { saves++; },
  });
  vm.runInContext(`let cloudAccount = { id: 'A', alias: 'A' }, cloudAccountToken = 'old', volatileCloudToken = false, volatilePreviousToken = null,
    cloudSession = 0, onlineStartPending = false, cloudCampaignPending = false, campaignStatusCheckedDay = '',
    revealedKey = '', game = { over: ${gameOver} },
    rankedRun = { session: 0, accountId: '${replayOwner}', runId: 'ticket', submitted: false };
    function invalidateCloudSession() { cloudSession++; }
    ${check}\n${handlers}`, context);
  return { context, elements, request, calls, resumed, get saves() { return saves; }, setToken: t => { stored = t; } };
}

test('rotar en esta pestaña reanuda el replay únicamente para la misma cuenta', async () => {
  for (const owner of ['A', 'B']) {
    const h = harness({ replayOwner: owner });
    const pending = h.elements['#account-rotate'].handler();
    h.request.resolve({ apiKey: 'new', credentialStored: true });
    await pending;
    assert.deepEqual(h.calls, [['rotate', 'old']]);
    assert.equal(vm.runInContext('rankedRun.session', h.context), owner === 'A' ? 1 : 0);
    assert.deepEqual(h.resumed, owner === 'A' ? [['ticket', 'new', 1]] : []);
  }
  const h = harness();
  const pending = h.elements['#account-rotate'].handler();
  h.request.resolve({ apiKey: 'new', credentialStored: false, credentialError: {} });
  await pending;
  assert.equal(vm.runInContext('cloudAccountToken', h.context), 'new');
  assert.deepEqual(h.resumed, [['ticket', 'old', 1]]);
});

test('alias y rotación ignoran un cambio de credencial antes del evento storage', async () => {
  for (const action of ['rotate', 'alias']) {
    const h = harness();
    const pending = h.elements[action === 'rotate' ? '#account-rotate' : '#account-alias-save'].handler();
    h.setToken('other');
    h.request.resolve(action === 'rotate'
      ? { apiKey: 'new', credentialStored: true }
      : { id: 'A', alias: 'Nuevo' });
    await pending;
    assert.deepEqual(h.calls, [[action, 'old']]);
    assert.equal(h.saves, 0);
    assert.equal(h.resumed.length, 0);
    assert.equal(vm.runInContext('cloudSession', h.context), 0);
  }
  const h = harness();
  const pending = h.elements['#account-alias-save'].handler();
  h.request.resolve({ id: 'B', alias: 'Otro' });
  await pending;
  assert.equal(h.saves, 0);
});
