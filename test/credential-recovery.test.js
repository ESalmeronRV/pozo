import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudClient, CREDENTIAL_KEY } from '../src/cloud.js';

const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
const part = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const locks = { request: async (name, options, action) => (action ?? options)({ name }) };
const response = data => new Response(JSON.stringify(data), { status: 200 });
const account = { id: 'account-A', alias: 'A', revision: 0 };

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function harness(initial = 'old') {
  let stored = initial, readable = true, writes = 0, updates = 0, replacement, requests = 0;
  const request = deferred(), requested = deferred(), elements = {}, listeners = new Map();
  const storage = {
    getItem: () => { if (!readable) throw Error('unavailable'); return stored; },
    setItem: (key, value) => { assert.equal(key, CREDENTIAL_KEY); writes++; stored = value; },
  };
  const client = new CloudClient({
    baseUrl: 'https://example.invalid', locks, storage,
    fetchImpl: async (url, init) => {
      requests++;
      if (url.endsWith('/rotate-key-recoverable')) replacement = JSON.parse(init.body).apiKey;
      requested.resolve();
      return request.promise;
    },
  });
  const context = vm.createContext({
    $: selector => elements[selector] ??= { value: '', hidden: true, addEventListener(type, fn) { this.handler = fn; } },
    cloud: client, confirm: () => true,
    showAccount() { updates++; }, setOnlineStatus() { updates++; }, showOnlineError() { updates++; },
    restoreCampaignState() { updates++; }, errorText: () => '',
    finishRankedRun() { updates++; },
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: type => listeners.delete(type),
  });
  vm.runInContext(`let cloudAccount = { id: 'account-A' }, cloudAccountToken = 'old', cloudSession = 0;
    let accountOperation = 0, volatileCloudToken = false, volatilePreviousToken = null, revealedKey = '';
    let rankedRun = null, game = null;
    function invalidateCloudSession() { cloudSession++; }
    ${part('function currentCloudSession(', '\nconst setOnlineStatus')}
    ${part('const recoveryKeys = [];', "$('#account-copy')?.addEventListener")}
    ${part("$('#account-rotate')?.addEventListener", "\n$('#account-sync')")}`, context);
  return {
    client, context, elements, listeners, request, requested, storage,
    setStored(value) { stored = value; },
    setReadable(value) { readable = value; },
    get stored() { return stored; },
    get writes() { return writes; },
    get updates() { return updates; },
    get replacement() { return replacement; },
    get requests() { return requests; },
  };
}

test('creación conserva la llave emitida aunque otra pestaña cambie la credencial', async () => {
  const h = harness();
  const pending = h.elements['#account-create'].handler();
  await h.requested.promise;
  h.setStored('key-B');
  h.request.resolve(response({ account, apiKey: 'created-A' }));
  await pending;
  assert.equal(h.stored, 'key-B');
  assert.equal(h.writes, 0);
  assert.equal(h.updates, 0);
  assert.equal(vm.runInContext('cloudAccountToken', h.context), 'old');
  assert.equal(h.elements['#account-recovery'].hidden, false);
  assert.match(h.elements['#account-recovery-keys'].value, /account-A\nLlave: created-A/);
});

test('si falla la lectura inicial, crear no sobrescribe la llave que aparece después', async () => {
  const h = harness();
  h.setReadable(false);
  const pending = h.elements['#account-create'].handler();
  await h.requested.promise;
  h.setStored('key-B');
  h.setReadable(true);
  h.request.resolve(response({ account, apiKey: 'created-A' }));
  await pending;
  assert.equal(h.stored, 'key-B');
  assert.equal(h.writes, 0);
  assert.equal(h.updates, 0);
  assert.match(h.elements['#account-recovery-keys'].value, /account-A\nLlave: created-A/);
});

test('rotación ofrece la llave emitida si el almacenamiento deja de leerse', async () => {
  const h = harness();
  const pending = h.elements['#account-rotate'].handler();
  h.elements['#account-rotation-proceed'].handler();
  await h.requested.promise;
  assert.ok(h.elements['#account-recovery-keys'].value.includes(`Llave: ${h.replacement}`));
  assert.equal(h.listeners.has('beforeunload'), true);
  h.setReadable(false);
  h.request.resolve(response({ apiKey: h.replacement }));
  await pending;
  assert.equal(h.stored, 'old');
  assert.equal(h.writes, 0);
  assert.equal(h.updates, 0);
  assert.equal(vm.runInContext('cloudAccountToken', h.context), 'old');
  assert.equal(h.elements['#account-recovery'].hidden, false);
  assert.ok(h.elements['#account-recovery-keys'].value.includes(`Llave: ${h.replacement}`));
});

test('una rotación tardía conserva la llave sin asociarla a la nueva cuenta', async () => {
  const h = harness();
  const pending = h.elements['#account-rotate'].handler();
  h.elements['#account-rotation-proceed'].handler();
  await h.requested.promise;
  h.setStored('key-B');
  vm.runInContext("cloudSession++; cloudAccount = { id: 'B' }; cloudAccountToken = 'key-B'", h.context);
  h.request.resolve(response({ apiKey: h.replacement }));
  await pending;
  assert.equal(h.stored, 'key-B');
  assert.equal(h.writes, 0);
  assert.equal(h.updates, 0);
  assert.equal(vm.runInContext('cloudAccountToken', h.context), 'key-B');
  assert.ok(h.elements['#account-recovery-keys'].value.includes(`Llave: ${h.replacement}`));
});

test('si ningún reintento responde, ofrece las dos llaves sin asumir el resultado', async () => {
  const h = harness();
  const pending = h.elements['#account-rotate'].handler();
  h.elements['#account-rotation-proceed'].handler();
  await h.requested.promise;
  h.request.reject(Error('sin red'));
  await pending;
  assert.equal(h.stored, 'old');
  assert.equal(h.writes, 0);
  assert.equal(vm.runInContext('cloudAccountToken', h.context), 'old');
  const text = h.elements['#account-recovery-keys'].value;
  assert.match(text, /llave anterior: conserva ambas hasta confirmar cuál funciona/);
  assert.ok(text.includes(`Llave: ${h.replacement}`));
  assert.match(text, /Llave: old/);
});

test('no envía ni ocupa el bloqueo hasta confirmar que se guardaron ambas llaves', async () => {
  const h = harness();
  let lockCalls = 0;
  h.client.credentials.locks = { request() { lockCalls++; } };
  const pending = h.elements['#account-rotate'].handler();
  assert.equal(h.requests, 0);
  assert.equal(lockCalls, 0);
  assert.match(h.elements['#account-recovery-keys'].value, /Llave: old/);
  assert.match(h.elements['#account-recovery-keys'].value, /posible llave nueva/);
  assert.equal(h.elements['#account-rotation-confirmation'].hidden, false);
  h.elements['#account-recovery-saved'].handler();
  assert.equal(h.elements['#account-recovery'].hidden, false);
  h.elements['#account-rotation-cancel'].handler();
  await pending;
  assert.equal(h.requests, 0);
  assert.equal(lockCalls, 0);
  assert.equal(h.writes, 0);
});

test('llaves recuperadas de sesiones distintas se conservan separadas de la cuenta activa', () => {
  const h = harness();
  vm.runInContext("offerRecoveryKey('first', 'A'); offerRecoveryKey('second', 'B')", h.context);
  assert.equal(h.elements['#account-recovery-keys'].value, 'Cuenta: A\nLlave: first\n\nCuenta: B\nLlave: second');
  assert.equal(vm.runInContext('cloudAccountToken', h.context), 'old');
  assert.equal(h.writes, 0);
});

test('avisa durante el reto y al salir hasta confirmar que las llaves se guardaron', () => {
  const h = harness();
  vm.runInContext("game = { daily: true }; offerRecoveryKey('first', 'A')", h.context);
  assert.equal(vm.runInContext('game.daily', h.context), true);
  assert.match(h.elements['#recovery-notice'].textContent, /llave sin guardar/i);
  assert.doesNotMatch(h.elements['#recovery-notice'].textContent, /first/);
  const event = { preventDefault() { this.prevented = true; } };
  h.listeners.get('beforeunload')(event);
  assert.equal(event.prevented, true);
  assert.equal(event.returnValue, '');
  h.elements['#account-recovery-saved'].handler();
  assert.equal(h.listeners.has('beforeunload'), false);
  assert.equal(h.elements['#recovery-notice'].textContent, '');
  assert.equal(h.elements['#account-recovery'].hidden, true);
  vm.runInContext("offerRecoveryKey('second', 'B')", h.context);
  assert.equal(h.listeners.has('beforeunload'), true);
});

test('el aviso accesible está fuera del menú ocultable', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const notice = html.indexOf('<p id="recovery-notice"');
  assert.ok(notice >= 0 && notice < html.indexOf('<section id="menu"'));
  assert.match(html.slice(notice, html.indexOf('</p>', notice)), /role="status" aria-live="polite"/);
});
