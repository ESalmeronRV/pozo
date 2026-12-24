import test from 'node:test';
import assert from 'node:assert/strict';

test('API URL is local only for the exact loopback hostnames', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const cases = [
    ['localhost', 'http://127.0.0.1:8787'],
    ['127.0.0.1', 'http://127.0.0.1:8787'],
    ['[::1]', 'http://127.0.0.1:8787'],
    ['localhost.example', ''],
    ['sub.localhost', ''],
    ['127.0.0.2', ''],
    ['::1', ''],
    ['pozo.example', ''],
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
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  }
});
