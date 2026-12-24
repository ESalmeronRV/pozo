import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { campaignStartPolicy, rankedVerificationNotice } from '../src/save.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};
const check = part('function currentCloudSession(', '\nconst setOnlineStatus');

test('una acción obsoleta no aplica estado ni UI y fija la credencial de cada petición', async () => {
  for (const stage of ['read', 'action', 'conflict']) {
    let token = 'A', calls = [], updates = 0;
    const read = deferred(), action = deferred(), retry = deferred();
    const context = vm.createContext({
      API_URL: 'https://example.invalid',
      cloud: { credentials: { get: () => token },
        getCampaignState: t => { calls.push(['read', t]); return calls.length === 1 ? read.promise : retry.promise; },
        campaignAction: (a, p, t) => { calls.push(['action', t]); return action.promise; } },
      setOnlineStatus: () => updates++, showOnlineError: () => updates++, showMenu: () => updates++,
    });
    vm.runInContext(`let cloudAccount = { id: 'A' }, cloudAccountToken = 'A', volatileCloudToken = false,
      cloudSession = 0, cloudCampaign = null, cloudCampaignMode = false, rankedRun = null, onlineStartPending = false;
      ${check}\n${part('async function campaignAction(', "\n$('#forge').onclick")}`, context);
    const pending = vm.runInContext(`campaignAction('forge')`, context);
    if (stage !== 'read') {
      read.resolve({ revision: 1 });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(calls, [['read', 'A'], ['action', 'A']]);
    }
    if (stage === 'conflict') {
      action.reject({ code: 'state_revision_conflict' });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(calls.at(-1), ['read', 'A']);
    }
    token = 'B'; // ocurre antes de que llegue el evento storage
    if (stage === 'read') read.resolve({ revision: 1 });
    else if (stage === 'action') action.resolve({ revision: 2 });
    else retry.resolve({ revision: 2 });
    assert.equal(await pending, false);
    assert.equal(updates, 0);
    if (stage === 'read') assert.equal(calls.length, 1);
  }
});

test('un token cambiado antes de storage no consume un ticket de otra cuenta', async () => {
  let token = 'A', ticketCalls = 0;
  const read = deferred(), calls = [];
  const context = vm.createContext({
    API_URL: 'https://example.invalid', utcDayKey: () => '2026-12-23', campaignRunUsed: () => false, campaignStartPolicy,
    cloud: { credentials: { get: () => token }, getCampaignState: t => { calls.push(t); return read.promise; },
      startRun: () => { ticketCalls++; } },
  });
  vm.runInContext(`let cloudAccount = { id: 'A' }, cloudAccountToken = 'A', volatileCloudToken = false,
    cloudSession = 0, cloudCampaign, campaignRunStatus, cloudCampaignPending = false, onlineStartPending = false,
    runGeneration = 0, game = null, rankedRun = null;
    ${check}\n${part('async function startOnline() {', '\nconst oreUrls')}`, context);
  const pending = vm.runInContext('startOnline()', context);
  token = 'B';
  read.resolve({ revision: 1 });
  await pending;
  assert.deepEqual(calls, ['A']);
  assert.equal(ticketCalls, 0);
  assert.equal(vm.runInContext('cloudCampaign', context), undefined);
});

test('el replay pendiente solo se reanuda con la misma identidad y la llave confirmada', async () => {
  for (const accountId of ['A', 'B']) {
    let token = 'new', sent = [];
    const context = vm.createContext({
      API_URL: 'https://example.invalid', credentialStorageError: null,
      cloud: { credentials: { get: () => token }, getAccount: async t => ({ id: accountId, token: t }),
        submitReplay: async (id, replay, t) => { sent.push([id, replay, t]); return {
          classification: 'server-replayed', mode: 'campaign', day: '2026-12-23', outcome: { depth: 1 } }; },
        getCampaignState: async () => ({}) },
      showAccount(account) { context.cloudAccount = account; },
      setOnlineStatus() {}, showOnlineError() {}, showMenu() {}, refreshLeaderboard: async () => {},
      restoreCampaignState: async () => {}, rankedVerificationNotice,
    });
    vm.runInContext(`let cloudAccount = null, cloudAccountToken = null, volatileCloudToken = false, cloudSession = 1,
      cloudCampaign, cloudCampaignMode, game = { over: true },
      rankedRun = { session: 0, accountId: 'A', runId: 'ticket', replay: '1',
        mode: 'campaign', day: '2026-12-23', eligible: true, submitted: false };
      function showAccount(account) { cloudAccount = account; }
      ${check}
      ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
      ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}
      ${part('async function restoreCloudAccount()', '\nconst recoveryKeys = [];')}`, context);
    await vm.runInContext('finishRankedRun(rankedRun)', context);
    assert.equal(vm.runInContext('rankedRun.runId', context), 'ticket');
    await vm.runInContext('restoreCloudAccount()', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent, accountId === 'A' ? [['ticket', '1', 'new']] : []);
    assert.equal(vm.runInContext('rankedRun === null', context), accountId === 'A');
  }
});
