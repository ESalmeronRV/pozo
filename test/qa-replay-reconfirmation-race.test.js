import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { rankedSessionMatches, rankedVerificationNotice } from '../src/save.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));

for (const persisted of [false, true]) {
  for (const failure of ['network_error', 'unauthorized']) {
    test(`reconfirmación durante envío ${persisted ? 'persistido' : 'volátil'} no oculta ${failure}`, async () => {
      let reject, credential = 'old', status = '', retryVisible = false;
      const sent = [];
      const first = new Promise((_, fail) => { reject = fail; });
      const context = vm.createContext({
        cloud: {
          credentials: { get: () => credential },
          submitReplay: (_id, replay, token) => {
            sent.push({ replay, token });
            return sent.length === 1 ? first : new Promise(() => {});
          },
        },
        rankedSessionMatches, rankedVerificationNotice,
        setOnlineStatus: text => { status = text; },
        setRankedRetry: visible => { retryVisible = visible; },
        errorText: error => error.status === 401 ? 'No autorizado' : 'Sin conexión',
        refreshStart() {}, load: () => ({}),
      });
      vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'old', cloudAccount = { id: 'A' },
        volatileCloudToken = false, volatilePreviousToken = null, game = null,
        rankedRun = { session: 0, accountId: 'A', runId: 'ticket', mode: 'campaign',
          day: '2026-01-01', replay: '101', eligible: true, persisted: ${persisted} };
        ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
        ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
        ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);

      const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
      credential = 'new';
      vm.runInContext("cloudSession++; cloudAccountToken = 'new'; resumeRankedForAccount(cloudAccount)", context);
      reject(failure === 'unauthorized' ? { status: 401 } : { code: 'network_error' });
      await pending;
      await new Promise(resolve => setImmediate(resolve));

      assert.deepEqual(sent, [{ replay: '101', token: 'old' }], 'no reenviar automáticamente al fallar');
      assert.equal(vm.runInContext('rankedRun.replay', context), '101');
      assert.equal(retryVisible, true);
      assert.match(status, failure === 'unauthorized' ? /autorizado/i : /conexión/i);
      assert.equal(credential, 'new');
    });
  }
}

test('un 401 con llave volátil y almacenamiento ilegible deja visible el fallo y el reintento', async () => {
  let reject, unreadable = false, status = '', retryVisible = false;
  const first = new Promise((_, fail) => { reject = fail; });
  const context = vm.createContext({
    cloud: {
      credentials: { get: () => { if (unreadable) throw new Error('storage'); return null; } },
      submitReplay: () => first,
    },
    rankedSessionMatches, rankedVerificationNotice,
    setOnlineStatus: text => { status = text; },
    setRankedRetry: visible => { retryVisible = visible; },
    errorText: () => 'No autorizado',
    refreshStart() {}, load: () => ({}),
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'volatile', cloudAccount = { id: 'A' },
    volatileCloudToken = true, volatilePreviousToken = null, game = null,
    rankedRun = { session: 0, accountId: 'A', runId: 'ticket', mode: 'campaign',
      day: '2026-01-01', replay: '101', eligible: true, persisted: false };
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('async function finishRankedRun(', '\nlet onlineStartPending')}`, context);
  const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
  unreadable = true;
  reject({ status: 401 });
  await pending;
  assert.equal(vm.runInContext('rankedRun.replay', context), '101');
  assert.equal(retryVisible, true);
  assert.match(status, /autorizado/i);
});

for (const volatile of [false, true]) {
  test(`un 401 al actualizar campaña exige confirmar la cuenta sin reenviar el resultado, llave ${volatile ? 'volátil' : 'guardada'}`, async () => {
    let rejectCampaign, unreadable = false, sends = 0, reads = 0, confirmations = 0;
    let status = '', retryVisible = false;
    const campaign = new Promise((_, fail) => { rejectCampaign = fail; });
    const context = vm.createContext({
      cloud: {
        credentials: { get: () => { if (unreadable) throw new Error('storage'); return volatile ? null : 'token'; } },
        submitReplay: async () => {
          sends++;
          return { classification: 'server-replayed', mode: 'campaign', day: '2026-01-01', outcome: { depth: 42 } };
        },
        getCampaignState: () => ++reads === 1 ? campaign : Promise.resolve({}),
        getAccount: async () => ({ id: ++confirmations === 1 ? 'B' : 'A' }),
      },
      rankedSessionMatches, rankedVerificationNotice,
      setOnlineStatus: text => { status = text; },
      setRankedRetry: visible => { retryVisible = visible; },
      errorText: () => 'No autorizado',
      refreshStart() {}, load: () => ({}), refreshLeaderboard: async () => {}, showMenu() {},
    });
    vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'token', cloudAccount = { id: 'A' },
      volatileCloudToken = ${volatile}, volatilePreviousToken = null, game = null, cloudCampaign, cloudCampaignMode,
      rankedRun = { session: 0, accountId: 'A', runId: 'ticket', mode: 'campaign',
        day: '2026-01-01', replay: '101', eligible: true, persisted: false };
      ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
      ${part('async function finishRankedRun(', '\nlet onlineStartPending')}
      ${part('function resumeRankedForAccount(', 'async function restoreCloudAccount()')}`, context);
    const pending = vm.runInContext('finishRankedRun(rankedRun)', context);
    await new Promise(resolve => setImmediate(resolve));
    unreadable = true;
    rejectCampaign({ status: 401 });
    await pending;
    assert.equal(sends, 1);
    assert.equal(vm.runInContext('rankedRun?.confirmedResult?.outcome.depth', context), 42);
    assert.equal(vm.runInContext('rankedRun?.replay', context), '101');
    assert.equal(retryVisible, true);
    assert.match(status, /verificado.*42/i);
    assert.match(status, /autorizado/i);
    unreadable = false;
    await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
    assert.equal(confirmations, 1);
    assert.equal(sends, 1);
    assert.equal(reads, 1);
    assert.match(status, /no corresponde/i);
    await vm.runInContext('retryRankedForAccount(cloudAccount)', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(confirmations, 2);
    assert.equal(sends, 1);
    assert.equal(reads, 2);
    assert.equal(vm.runInContext('rankedRun', context), null);
    assert.equal(retryVisible, false);
  });
}
