import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient, CREDENTIAL_KEY } from '../src/cloud.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function sharedLocks() {
  let tail = Promise.resolve();
  let active = false, waiting = 0;
  const names = [];
  return {
    names,
    request(name, options, action) {
      if (typeof options === 'function') { action = options; options = {}; }
      names.push(name);
      if (options.ifAvailable && (active || waiting)) return Promise.resolve().then(() => action(null));
      waiting++;
      const result = tail.then(async () => {
        waiting--;
        active = true;
        try { return await action({ name }); } finally { active = false; }
      });
      tail = result.catch(() => {});
      return result;
    },
  };
}

function memoryStorage(initial) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (key, next) => { assert.equal(key, CREDENTIAL_KEY); value = next; },
    removeItem: key => { assert.equal(key, CREDENTIAL_KEY); value = null; },
  };
}

const response = data => new Response(JSON.stringify(data), { status: 200 });
const account = { id: 'A', alias: 'A', revision: 0, saveVersion: 1 };

test('el enlace espera al otro escritor y no sobrescribe su llave', async () => {
  const locks = sharedLocks(), storage = memoryStorage('old');
  const acquired = deferred(), release = deferred(), requested = deferred();
  const tabB = new CloudClient({ storage, locks });
  const tabA = new CloudClient({
    baseUrl: 'https://example.invalid', storage, locks,
    fetchImpl: async () => { requested.resolve(); return response({ account }); },
  });
  const writeB = tabB.credentials.withLock(async store => {
    acquired.resolve();
    await release.promise;
    store.set('key-B');
  });
  await acquired.promise;
  const linkA = tabA.linkAccount('key-A');
  await requested.promise;
  release.resolve();
  await writeB;
  await assert.rejects(linkA, { code: 'session_changed' });
  assert.equal(storage.getItem(CREDENTIAL_KEY), 'key-B');
  assert.equal(new Set(locks.names).size, 1);
});

test('otro escritor que llega entre la lectura y la escritura espera y detecta el cambio', async () => {
  const locks = sharedLocks();
  let value = 'old', reads = 0, competing;
  const storage = {
    getItem() {
      if (++reads === 2) {
        competing = tabB.credentials.set('key-B', { expectedCredential: 'old' }).catch(error => error);
      }
      return value;
    },
    setItem(key, next) { value = next; },
  };
  const tabB = new CloudClient({ storage, locks });
  const tabA = new CloudClient({
    baseUrl: 'https://example.invalid', storage, locks,
    fetchImpl: async () => response({ account }),
  });
  await tabA.linkAccount('key-A');
  assert.equal((await competing).code, 'session_changed');
  assert.equal(value, 'key-A');
});

test('rotar mantiene el bloqueo durante la petición que invalida la llave', async () => {
  const locks = sharedLocks(), storage = memoryStorage('old');
  const requested = deferred(), reply = deferred();
  let replacement;
  const tabA = new CloudClient({
    baseUrl: 'https://example.invalid', storage, locks,
    fetchImpl: async (url, init) => { replacement = JSON.parse(init.body).apiKey; requested.resolve(); return reply.promise; },
  });
  const tabB = new CloudClient({ storage, locks });
  const rotating = tabA.rotateKey({ confirmCandidate: async () => true });
  await requested.promise;
  const competing = tabB.credentials.set('key-B', { expectedCredential: 'old' });
  reply.resolve(response({ apiKey: replacement }));
  await rotating;
  await assert.rejects(competing, { code: 'session_changed' });
  assert.equal(storage.getItem(CREDENTIAL_KEY), replacement);
});

test('una creación ofrece la llave sin esperar a una rotación que conserva el bloqueo', async () => {
  const locks = sharedLocks(), storage = memoryStorage('old');
  const requested = deferred(), reply = deferred();
  let replacement;
  const tabA = new CloudClient({
    baseUrl: 'https://example.invalid', storage, locks,
    fetchImpl: async (url, init) => { replacement = JSON.parse(init.body).apiKey; requested.resolve(); return reply.promise; },
  });
  const tabB = new CloudClient({
    baseUrl: 'https://example.invalid', storage, locks,
    fetchImpl: async () => response({ account, apiKey: 'created-B' }),
  });
  const rotating = tabA.rotateKey({ confirmCandidate: async () => true });
  await requested.promise;
  let timer;
  try {
    const result = await Promise.race([
      tabB.createAccount(),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(Error('la creación sigue esperando el bloqueo')), 1000); }),
    ]);
    assert.equal(result.apiKey, 'created-B');
    assert.equal(result.credentialStored, false);
    assert.equal(result.recoveryRequired, true);
    assert.equal(result.credentialError.code, 'credential_lock_busy');
    assert.equal(storage.getItem(CREDENTIAL_KEY), 'old');
  } finally {
    clearTimeout(timer);
    reply.resolve(response({ apiKey: replacement }));
    await rotating;
  }
  assert.equal(storage.getItem(CREDENTIAL_KEY), replacement);
});

test('una rotación sin respuesta libera el bloqueo sin aplicar una respuesta tardía', async () => {
  const locks = sharedLocks(), storage = memoryStorage('old');
  const requested = deferred(), reply = deferred();
  let replacement;
  const tabA = new CloudClient({
    baseUrl: 'https://example.invalid', storage, locks, rotationTimeoutMs: 20,
    fetchImpl: async (url, init) => {
      replacement = JSON.parse(init.body).apiKey;
      requested.resolve();
      return reply.promise;
    },
  });
  const tabB = new CloudClient({ storage, locks });
  const rotating = tabA.rotateKey({ confirmCandidate: async () => true });
  await requested.promise;
  const result = await rotating;
  assert.equal(result.outcomeUnknown, true);
  assert.equal(result.apiKey, replacement);
  await tabB.credentials.set('key-B', { expectedCredential: 'old' });
  reply.resolve(response({ apiKey: replacement }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(storage.getItem(CREDENTIAL_KEY), 'key-B');
});

test('creación, enlace, rotación y desconexión usan el mismo bloqueo', async () => {
  const locks = sharedLocks(), storage = memoryStorage('old');
  const replies = [
    { account, apiKey: 'created' },
    { account },
  ];
  const client = new CloudClient({
    baseUrl: 'https://example.invalid', storage, locks,
    fetchImpl: async (url, init) => response(url.endsWith('/rotate-key-recoverable') ? JSON.parse(init.body) : replies.shift()),
  });
  await client.createAccount();
  await client.linkAccount('linked');
  await client.rotateKey({ confirmCandidate: async () => true });
  await client.credentials.clear();
  assert.equal(storage.getItem(CREDENTIAL_KEY), null);
  assert.equal(locks.names.length, 4);
  assert.equal(new Set(locks.names).size, 1);
});

test('sin Web Locks no se escribe ni se crean o rotan cuentas', async () => {
  const storage = memoryStorage('old');
  let requests = 0;
  const client = new CloudClient({
    baseUrl: 'https://example.invalid', storage, locks: null,
    fetchImpl: async () => { requests++; return response({}); },
  });
  await assert.rejects(client.createAccount(), { code: 'credential_lock_unavailable' });
  await assert.rejects(client.linkAccount('linked'), { code: 'credential_lock_unavailable' });
  await assert.rejects(client.rotateKey(), { code: 'credential_lock_unavailable' });
  await assert.rejects(client.credentials.clear(), { code: 'credential_lock_unavailable' });
  assert.equal(storage.getItem(CREDENTIAL_KEY), 'old');
  assert.equal(requests, 0);
});

test('desconectar no borra una llave de otra pestaña ni limpia su sesión', async () => {
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf("$('#account-disconnect')?.addEventListener"),
    source.indexOf("$('#leaderboard-mode')?.addEventListener"));
  const locks = sharedLocks(), storage = memoryStorage('key-A');
  const acquired = deferred(), release = deferred();
  const client = new CloudClient({ storage, locks });
  const element = { addEventListener(type, fn) { this.handler = fn; } };
  let clearedUi = 0, errors = 0;
  const context = vm.createContext({
    $: () => element, cloud: client, confirm: () => true,
    setOnlineStatus() {}, showOnlineError() { errors++; },
    clearCloudConflict() {}, showAccount() { clearedUi++; },
  });
  vm.runInContext(`let cloudSession = 0, cloudAccountToken = 'key-A', volatileCloudToken = false;
    let volatilePreviousToken = null, revealedKey = '', cloudCampaign = {}, cloudCampaignMode = false;
    let cloudCampaignPending = false, cloudResolving = false, campaignRunStatus, campaignStatusCheckedDay;
    function currentCloudSession(session, token) {
      return session === cloudSession && token === cloudAccountToken && cloud.credentials.get() === token;
    }
    function invalidateCloudSession() { cloudSession++; }
    ${handler}`, context);
  const writeB = client.credentials.withLock(async store => {
    acquired.resolve();
    await release.promise;
    store.set('key-B');
  });
  await acquired.promise;
  const disconnect = element.handler();
  release.resolve();
  await writeB;
  await disconnect;
  assert.equal(storage.getItem(CREDENTIAL_KEY), 'key-B');
  assert.equal(vm.runInContext('cloudAccountToken', context), 'key-A');
  assert.equal(clearedUi, 0);
  assert.equal(errors, 0);
});
