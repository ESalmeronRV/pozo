import test from 'node:test';
import assert from 'node:assert/strict';

test('API URL uses the local Worker on loopback and the public API elsewhere', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const production = 'https://el-pozo-api.el-pozo-api.workers.dev';
  const cases = [
    ['localhost', 'http://127.0.0.1:8787'],
    ['127.0.0.1', 'http://127.0.0.1:8787'],
    ['[::1]', 'http://127.0.0.1:8787'],
    ['localhost.example', production],
    ['sub.localhost', production],
    ['127.0.0.2', production],
    ['::1', production],
    ['esalmeronrv.github.io', production],
    ['pozo.example', production],
  ];

  try {
    for (const [hostname, expected] of cases) {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { hostname } },
      });

      const { API_URL } = await import(`../src/cloud-config.js?host=${encodeURIComponent(hostname)}`);
      assert.equal(API_URL, expected, hostname);
    }
    delete globalThis.window;
    const { API_URL } = await import('../src/cloud-config.js?without-window');
    assert.equal(API_URL, '');
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  }
});
