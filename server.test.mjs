import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from './server.js';

test('invalid catalog does not prevent RPC registration', async () => {
  let handlers;
  const ctx = {
    options: { catalog: { path: 'relative-invalid' } },
    location: { directory: process.cwd() },
    storage: { get: async () => undefined, set: async () => {} },
    session: { hook: async () => {} },
    skill: { transform: async () => {} },
    rpc: { register: async (_contract, value) => { handlers = value; } },
    event: { subscribe: async function* () {} },
  };
  const cleanup = await plugin.setup(ctx);
  assert.match((await handlers.list()).catalogMessage, /catalog configuration failed/i);
  await assert.rejects(handlers.toggle({ kind: 'skill', id: 'x' }), /catalog configuration failed/i);
  cleanup();
});
