import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { CloudError } from '../src/cloud.js';
import { acquireRankedLock, preparePendingRanked } from '../src/save.js';

test('el descenso abierto en otra pestaña explica cómo resolver el bloqueo', async () => {
  let busy = false;
  const locks = {
    async request(name, options, action) {
      if (busy) return action(null);
      busy = true;
      try { return await action({ name }); } finally { busy = false; }
    },
  };
  const release = await acquireRankedLock(locks, 'public-a');
  try {
    const error = await preparePendingRanked({
      locks, accountId: 'public-a', mode: 'campaign', current: () => true,
    }).then(() => null, cause => cause);
    assert.equal(error?.message, 'ranked_in_other_tab');

    const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
    const formatter = source.slice(source.indexOf('const errorText ='), source.indexOf('\nconst showOnlineError'));
    const context = vm.createContext({ CloudError, error });
    const message = vm.runInContext(`${formatter}\nerrorText(error)`, context);
    assert.match(message, /otra pestaña/i);
  } finally {
    release();
  }
});
