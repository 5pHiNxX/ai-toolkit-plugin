import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin from './server.js';

test('setup and RPC work without a session model API, even with an invalid catalog', async () => {
  let handlers;
  const ctx = {
    options: { catalog: { path: 'relative-invalid' } },
    location: { directory: process.cwd() },
    storage: { get: async () => undefined, set: async () => {} },
    skill: { transform: async () => {} },
    rpc: { register: async (_contract, value) => { handlers = value; } },
    event: { subscribe: async function* () {} },
  };
  const cleanup = await plugin.setup(ctx);
  assert.match((await handlers.list()).catalogMessage, /catalog configuration failed/i);
  await assert.rejects(handlers.toggle({ kind: 'skill', id: 'x' }), /catalog configuration failed/i);
  cleanup();
});

test('workspaces sharing a directory retain independent catalog agent selections', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'toolkit-workspaces-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const catalog = join(root, 'catalog');
  const directory = join(root, 'project');
  for (const dir of ['.runtime', 'profiles', 'skillsets/definitions', 'agents']) mkdirSync(join(catalog, dir), { recursive: true });
  mkdirSync(directory);
  for (const [file, value] of Object.entries({
    'ai-toolkit.catalog.json': { version: 1, id: 'fixture' },
    '.runtime/skill-inventory.json': { skills: [], diagnostics: [] },
    'skillsets/taxonomy.json': { version: 1, categories: [] },
    'skillsets/assignments.json': { version: 1, assignments: [] },
    'profiles/minimal.json': { schemaVersion: 1, name: 'minimal', description: 'Minimal', skillsets: [] },
  })) writeFileSync(join(catalog, file), JSON.stringify(value));
  writeFileSync(join(catalog, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const legacyHash = createHash('sha256').update(directory).digest('hex');
  const memory = new Map([
    [`selection/${legacyHash}/catalog/fixture/selection`, { profiles: ['minimal'], skillsets: [], skills: [], excluded: [] }],
    [`selection/${legacyHash}/catalog/fixture/agents`, { agents: ['writer'], defaultAgent: 'writer' }],
  ]);
  const previous = process.env.AI_TOOLKIT_REGISTER_AGENTS;
  process.env.AI_TOOLKIT_REGISTER_AGENTS = '1';
  t.after(() => { if (previous === undefined) delete process.env.AI_TOOLKIT_REGISTER_AGENTS; else process.env.AI_TOOLKIT_REGISTER_AGENTS = previous; });
  async function start(workspaceID) {
    let transform, handlers;
    const agent = {
      transform: async (fn) => { transform = fn; },
      list: async () => {
        const entries = new Map();
        transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
        return [...entries.values()];
      },
      reload: async () => {},
    };
    const cleanup = await plugin.setup({
      options: { catalog: { path: catalog } }, location: { directory, workspaceID },
      storage: { get: async (key) => memory.get(key), set: async (key, value) => memory.set(key, structuredClone(value)) },
      skill: { transform: async () => {} }, agent,
      rpc: { register: async (_contract, value) => { handlers = value; } },
      event: { subscribe: async function* () {} },
    });
    t.after(cleanup);
    return handlers;
  }
  const legacy = await start(undefined);
  assert.equal((await legacy.list()).agents.find(({ id }) => id === 'writer').active, true);
  assert.equal((await legacy.list()).defaultAgent, 'writer');
  const disabled = await legacy.toggle({ kind: 'agent', id: 'writer' });
  assert.equal(typeof disabled.agentUndoToken, 'string');
  const undone = await legacy.undoAgentDisable({ token: disabled.agentUndoToken });
  assert.equal(undone.defaultAgent, 'writer');
  assert.equal(undone.agents.find(({ id }) => id === 'writer').selected, true);
  await assert.rejects(legacy.undoAgentDisable({ token: disabled.agentUndoToken }), /undo conflict/i);
  const first = await start('workspace-A');
  assert.deepEqual((await first.list()).selection.profiles, ['minimal']);
  assert.equal((await first.list()).agents.find(({ id }) => id === 'writer').active, false);
  await first.toggle({ kind: 'agent', id: 'writer' });
  await first.setDefaultAgent({ id: 'writer' });
  const second = await start('workspace-B');
  assert.deepEqual((await second.list()).selection.profiles, ['minimal']);
  assert.equal((await second.list()).agents.find(({ id }) => id === 'writer').active, false);
  assert.equal((await second.list()).defaultAgent, null);
  const restored = await start('workspace-A');
  assert.equal((await restored.list()).agents.find(({ id }) => id === 'writer').active, true);
  assert.equal((await restored.list()).defaultAgent, 'writer');
});
