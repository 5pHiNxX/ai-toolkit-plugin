import test from 'node:test';
import assert from 'node:assert/strict';
import { createController } from './core.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { preflightCatalog } from './preflight.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'toolkit-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['.runtime', 'profiles', 'skillsets/definitions', 'skills/sample']) mkdirSync(join(root, dir), { recursive: true });
  const json = (path, value) => writeFileSync(join(root, path), JSON.stringify(value));
  json('.runtime/skill-inventory.json', { diagnostics: [], skills: [{ id: 'sample', name: 'sample', description: 'Sample', descriptionCharacters: 6, sourceType: 'custom', installed: true, path: 'skills/sample/SKILL.md' }] });
  json('skillsets/taxonomy.json', { version: 1, categories: [] });
  json('skillsets/assignments.json', { version: 1, assignments: [] });
  json('profiles/minimal.json', { schemaVersion: 1, name: 'minimal', description: 'Minimal', skillsets: [], include: ['sample'] });
  writeFileSync(join(root, 'skills/sample/SKILL.md'), '---\nname: sample\n---\nSample body');
  return root;
}

test('catalog agents are selected, restored and can become the location default', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writes\nmode: primary\nmodel: openai/example#high\npermissions:\n  - action: edit\n    resource: "*"\n    effect: deny\n---\nWrite carefully.\n');
  const values = new Map();
  const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
  const skill = { transform: async () => {}, reload: async () => {} };
  let transform;
  let registry;
  let defaultId;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => {
      registry = new Map([['build', { id: 'build', mode: 'primary', permissions: [] }]]);
      defaultId = 'build';
      transform({
        get: (id) => registry.get(id),
        list: () => [...registry.values()],
        update: (id, fn) => { const draft = { id, permissions: [{ action: 'shell', resource: '*', effect: 'ask' }] }; fn(draft); registry.set(id, draft); },
        default: (id) => { defaultId = id; },
      });
      return [...registry.values()];
    },
    reload: async () => {},
  };
  const first = createController({ repo, catalogId: 'fixture', storage, skill, agent, registerAgents: true });
  await first.start();
  assert.equal((await first.list()).agents.find(({ id }) => id === 'writer').defaultEligible, false);
  await first.toggle('agent', 'writer');
  assert.equal((await first.list()).agents.find(({ id }) => id === 'writer').defaultEligible, true);
  await first.setDefaultAgent('writer');
  await first.list();
  assert.equal(defaultId, 'writer');
  assert.deepEqual(registry.get('writer').model, { providerID: 'openai', id: 'example', variant: 'high' });
  assert.deepEqual(registry.get('writer').permissions, [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'edit', resource: '*', effect: 'deny' },
  ]);
  const restored = createController({ repo, catalogId: 'fixture', storage, skill, agent, registerAgents: true });
  await restored.start();
  assert.equal((await restored.list()).agents.find(({ id }) => id === 'writer').active, true);
  assert.equal(defaultId, 'writer');
  await restored.toggle('agent', 'writer');
  await restored.list();
  assert.equal(defaultId, 'build');
  assert.equal(registry.has('writer'), false);
});

test('project export preserves catalog agents and legacy project files remain readable', async (t) => {
  const repo = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const data = new Map();
  const storage = { get: async (key) => data.get(key), set: async (key, value) => data.set(key, structuredClone(value)) };
  const skill = { transform: async () => {}, reload: async () => {} };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => {
      const entries = new Map();
      transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
      return [...entries.values()];
    },
    reload: async () => {},
  };
  const local = createController({ repo, catalogId: 'other', directory, storage, skill, agent, registerAgents: true });
  await local.start();
  await local.toggle('agent', 'writer');
  await local.setDefaultAgent('writer');
  await local.saveProjectSelection();
  const file = join(directory, '.opencode/ai-toolkit.json');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).agents, ['writer']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).defaultAgent, 'writer');
  const restored = createController({ repo, catalogId: 'other', directory, storage, skill, agent, registerAgents: true });
  await restored.start();
  assert.equal((await restored.list()).defaultAgent, 'writer');
  await restored.toggle('agent', 'writer');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(saved.agents, []);
  assert.equal(saved.defaultAgent, null);
});

test('legacy project selection uses saved local catalog agents until explicitly changed', async (t) => {
  const repo = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  mkdirSync(join(directory, '.opencode'));
  const file = join(directory, '.opencode/ai-toolkit.json');
  writeFileSync(file, JSON.stringify({ catalogId: 'other', profiles: [], skillsets: [], skills: [], excluded: [] }));
  const data = new Map([['catalog/other/agents', { agents: ['writer'], defaultAgent: 'writer' }]]);
  const storage = { get: async (key) => data.get(key), set: async (key, value) => data.set(key, value) };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => { const entries = new Map(); transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} }); return [...entries.values()]; },
    reload: async () => {},
  };
  const controller = createController({ repo, catalogId: 'other', directory, storage, agent, skill: { transform: async () => {}, reload: async () => {} }, registerAgents: true });
  await controller.start();
  assert.equal((await controller.list()).defaultAgent, 'writer');
  await controller.toggle('skill', 'sample');
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(file, 'utf8')), 'agents'), false);
  await controller.setDefaultAgent(null);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(saved.agents, ['writer']);
  assert.equal(saved.defaultAgent, null);
});

test('catalog agent selection is isolated, opt-in and never replaces foreign agents', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  writeFileSync(join(repo, 'agents/reviewer.md'), '---\ndescription: Reviewer\nmode: subagent\n---\nReview.');
  const values = new Map();
  const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
  const skill = { transform: async () => {}, reload: async () => {} };
  let transform;
  const foreign = { id: 'writer', description: 'Native', mode: 'primary', permissions: [] };
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => {
      const entries = new Map([[foreign.id, foreign]]);
      transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
      return [...entries.values()];
    },
    reload: async () => {},
  };
  const first = createController({ repo, catalogId: 'first', storage, skill, agent, registerAgents: true });
  await first.start();
  assert.equal((await first.list()).agents.find(({ id }) => id === 'writer').conflict, true);
  assert.equal((await first.list()).agents.find(({ id }) => id === 'writer').defaultEligible, false);
  await assert.rejects(first.toggle('agent', 'writer'), /conflict/i);
  assert.equal((await agent.list()).find(({ id }) => id === 'writer'), foreign);
  await first.toggle('agent', 'reviewer');
  assert.equal((await first.list()).agents.find(({ id }) => id === 'reviewer').defaultEligible, false);
  await assert.rejects(first.setDefaultAgent('reviewer'), /cannot be used/i);
  const second = createController({ repo, catalogId: 'second', storage, skill, agent, registerAgents: true });
  await second.start();
  assert.equal((await second.list()).agents.find(({ id }) => id === 'reviewer').active, false);
  const noOptIn = createController({ repo, catalogId: 'first', storage, skill, agent });
  await noOptIn.start();
  assert.equal((await noOptIn.list()).agentRegistrationDisabled, true);
  assert.equal((await noOptIn.list()).agents.find(({ id }) => id === 'reviewer').active, false);
});

test('a conflicting native agent is never counted as active and a saved choice can be removed', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const values = new Map();
  const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
  const foreign = { id: 'writer', description: 'Native', mode: 'primary', permissions: [] };
  let transform, hasConflict = true;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => {
      const entries = new Map(hasConflict ? [[foreign.id, foreign]] : []);
      transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
      return [...entries.values()];
    },
    reload: async () => {},
  };
  const controller = createController({ repo, catalogId: 'fixture', storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  await controller.start();
  let item = (await controller.list()).agents.find(({ id }) => id === 'writer');
  assert.equal(item.conflict, true);
  assert.equal(item.selected, false);
  assert.equal(item.active, false);
  await assert.rejects(controller.toggle('agent', 'writer'), /conflict/i);
  hasConflict = false;
  await controller.toggle('agent', 'writer');
  await controller.setDefaultAgent('writer');
  hasConflict = true;
  item = (await controller.list()).agents.find(({ id }) => id === 'writer');
  assert.equal(item.selected, true);
  assert.equal(item.active, false);
  assert.equal((await agent.list())[0], foreign);
  const view = await controller.toggle('agent', 'writer');
  assert.equal(view.defaultAgent, null);
  assert.equal(view.agents.find(({ id }) => id === 'writer').selected, false);
  assert.equal((await agent.list())[0], foreign);
  hasConflict = false;
  assert.equal((await agent.list()).some(({ id }) => id === 'writer'), false);
});

test('failed agent reload restores the saved selection', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const values = new Map();
  const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
  const skill = { transform: async () => {}, reload: async () => {} };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => { const entries = new Map(); transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} }); return [...entries.values()]; },
    reload: async () => { throw new Error('reload failed'); },
  };
  const controller = createController({ repo, catalogId: 'fixture', storage, skill, agent, registerAgents: true });
  await controller.start();
  await assert.rejects(controller.toggle('agent', 'writer'), /reload failed/);
  assert.deepEqual(values.get('catalog/fixture/agents'), { agents: [], defaultAgent: null });
  assert.equal((await controller.list()).agents[0].active, false);
});

test('lazy agent rebuild and response failures roll back local and legacy project selections', async (t) => {
  for (const project of [false, true]) {
    for (const failure of ['agent', 'skill']) {
      const repo = fixture(t);
      mkdirSync(join(repo, 'agents'));
      writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
      const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
      t.after(() => rmSync(directory, { recursive: true, force: true }));
      const file = join(directory, '.opencode/ai-toolkit.json');
      const legacy = { profiles: [], skillsets: [], skills: [], excluded: [] };
      if (project) { mkdirSync(join(directory, '.opencode')); writeFileSync(file, JSON.stringify(legacy)); }
      const values = new Map();
      const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
      let transform, cache, fail = false, reloads = 0;
      const agent = {
        transform: async (fn) => { transform = fn; },
        reload: async () => { reloads++; cache = undefined; },
        list: async () => {
          if (!cache) {
            const entries = new Map();
            transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
            cache = [...entries.values()];
            if (fail && failure === 'agent') { fail = false; throw new Error('lazy rebuild failed'); }
          }
          return cache;
        },
      };
      const skill = { transform: async () => {}, list: async () => {
        if (fail && failure === 'skill') { fail = false; throw new Error('response failed'); }
        return [];
      } };
      const controller = createController({ repo, directory, storage, skill, agent, registerAgents: true });
      await controller.start();
      await controller.list();
      fail = true;
      await assert.rejects(controller.toggle('agent', 'writer'), /failed/);
      assert.equal(reloads, 2);
      if (project) assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), legacy);
      else assert.deepEqual(values.get('catalog/ai-toolkit/agents'), { agents: [], defaultAgent: null });
      assert.equal((await controller.list()).agents[0].active, false);
      assert.equal((await agent.list()).some(({ id }) => id === 'writer'), false);
    }
  }
});

test('agent status and default eligibility reflect the final transformed registry', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const values = new Map();
  const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
  let transform, effect = 'normal';
  const agent = {
    transform: async (fn) => { transform = fn; },
    reload: async () => {},
    list: async () => {
      const entries = new Map();
      transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
      if (effect === 'removed') entries.delete('writer');
      if (effect === 'hidden' && entries.has('writer')) entries.get('writer').hidden = true;
      if (effect === 'subagent' && entries.has('writer')) entries.get('writer').mode = 'subagent';
      return { data: [...entries.values()] };
    },
  };
  const controller = createController({ repo, storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  await controller.start();
  await controller.toggle('agent', 'writer');
  await controller.setDefaultAgent('writer');
  for (const current of ['removed', 'hidden', 'subagent']) {
    effect = current;
    const view = await controller.list();
    assert.equal(view.agents[0].active, current !== 'removed');
    assert.equal(view.agents[0].defaultEligible, false);
    if (current === 'hidden') assert.equal(view.agents[0].hidden, true);
    if (current === 'subagent') assert.equal(view.agents[0].mode, 'subagent');
    assert.match(view.agentWarning, /unavailable/);
    await assert.rejects(controller.setDefaultAgent('writer'), /cannot be used/);
  }
});

test('later transforms cannot make an originally hidden or subagent catalog definition default eligible', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/hidden.md'), '---\ndescription: Hidden\nmode: primary\nhidden: true\n---\nHidden.');
  writeFileSync(join(repo, 'agents/sub.md'), '---\ndescription: Subagent\nmode: subagent\n---\nSub.');
  const values = new Map([['catalog/ai-toolkit/agents', { agents: ['hidden', 'sub'], defaultAgent: null }]]);
  const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    reload: async () => {},
    list: async () => {
      const entries = new Map();
      transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => { throw new Error('ineligible default'); } });
      for (const entry of entries.values()) { entry.mode = 'primary'; entry.hidden = false; }
      return { data: [...entries.values()] };
    },
  };
  const controller = createController({ repo, storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  await controller.start();
  const view = await controller.list();
  for (const id of ['hidden', 'sub']) {
    const item = view.agents.find((entry) => entry.id === id);
    assert.equal(item.active, true);
    assert.equal(item.mode, 'primary');
    assert.equal(item.hidden, false);
    assert.equal(item.defaultEligible, false);
    await assert.rejects(controller.setDefaultAgent(id), /cannot be used/);
  }
});

test('agent disable undo is single-use and rejects intervening mutations including ABA', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  writeFileSync(join(repo, 'agents/zeta.md'), '---\ndescription: Zeta\nmode: primary\n---\nHelp.');
  const values = new Map([['catalog/ai-toolkit/agents', { agents: ['writer'], defaultAgent: 'writer' }]]);
  const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    reload: async () => {},
    list: async () => {
      const entries = new Map();
      transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
      return [...entries.values()];
    },
  };
  const controller = createController({ repo, storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  await controller.start();
  let disabled = await controller.toggle('agent', 'writer');
  assert.equal(typeof disabled.agentUndoToken, 'string');
  let restored = await controller.undoAgentDisable(disabled.agentUndoToken);
  assert.equal(restored.defaultAgent, 'writer');
  assert.equal(restored.agents[0].selected, true);
  await assert.rejects(controller.undoAgentDisable(disabled.agentUndoToken), /undo conflict/i);

  await controller.toggle('agent', 'zeta');
  disabled = await controller.toggle('agent', 'writer');
  await controller.setDefaultAgent('zeta');
  await assert.rejects(controller.undoAgentDisable(disabled.agentUndoToken), /undo conflict/i);
  assert.equal((await controller.list()).defaultAgent, 'zeta');
  assert.equal((await controller.list()).agents.find(({ id }) => id === 'writer').selected, false);
  await controller.toggle('agent', 'writer');
  await controller.setDefaultAgent('writer');

  disabled = await controller.toggle('agent', 'writer');
  const enable = controller.toggle('agent', 'writer');
  const staleUndo = controller.undoAgentDisable(disabled.agentUndoToken);
  await enable;
  await assert.rejects(staleUndo, /undo conflict/i);
  assert.equal((await controller.list()).agents[0].selected, true);
  assert.equal((await controller.list()).defaultAgent, null);

  await controller.setDefaultAgent('writer');
  disabled = await controller.toggle('agent', 'writer');
  await controller.setDefaultAgent(null); // Same value still represents a later user action.
  await assert.rejects(controller.undoAgentDisable(disabled.agentUndoToken), /undo conflict/i);
  assert.equal((await controller.list()).agents[0].selected, false);

  await controller.toggle('agent', 'writer');
  await controller.setDefaultAgent('writer');
  disabled = await controller.toggle('agent', 'writer');
  await controller.toggle('agent', 'writer');
  await controller.setDefaultAgent('writer');
  const secondDisable = await controller.toggle('agent', 'writer');
  assert.notEqual(disabled.agentUndoToken, secondDisable.agentUndoToken);
  await assert.rejects(controller.undoAgentDisable(disabled.agentUndoToken), /undo conflict/i);
  restored = await controller.undoAgentDisable(secondDisable.agentUndoToken);
  assert.equal(restored.defaultAgent, 'writer');
  assert.equal(restored.agents[0].selected, true);
});

test('agent undo respects project-file changes and project export invalidates tokens', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const values = new Map([['catalog/ai-toolkit/agents', { agents: ['writer'], defaultAgent: 'writer' }]]);
  const storage = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, structuredClone(value)) };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; }, reload: async () => {},
    list: async () => {
      const entries = new Map();
      transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
      return [...entries.values()];
    },
  };
  const controller = createController({ repo, directory, storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  await controller.start();
  const localDisable = await controller.toggle('agent', 'writer');
  await controller.saveProjectSelection();
  await assert.rejects(controller.undoAgentDisable(localDisable.agentUndoToken), /undo conflict/i);
  await controller.toggle('agent', 'writer');
  await controller.setDefaultAgent('writer');
  const projectDisable = await controller.toggle('agent', 'writer');
  const file = join(directory, '.opencode/ai-toolkit.json');
  const external = { ...JSON.parse(readFileSync(file, 'utf8')), defaultAgent: 'external' };
  writeFileSync(file, JSON.stringify(external));
  await assert.rejects(controller.undoAgentDisable(projectDisable.agentUndoToken), /changed externally/i);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), external);
  await assert.rejects(controller.undoAgentDisable(projectDisable.agentUndoToken), /undo conflict/i);
});

test('another workspace saving identical project bytes prevents a stale agent undo', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, '.opencode'));
  const file = join(directory, '.opencode/ai-toolkit.json');
  writeFileSync(file, JSON.stringify({ profiles: [], skillsets: [], skills: [], excluded: [], agents: ['writer'], defaultAgent: 'writer' }));
  const storage = { get: async () => undefined, set: async () => {} };
  function makeController() {
    let transform;
    const agent = {
      transform: async (fn) => { transform = fn; }, reload: async () => {},
      list: async () => {
        const entries = new Map();
        transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
        return [...entries.values()];
      },
    };
    return createController({ repo, directory, storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  }
  const a = makeController();
  await a.start();
  const disabled = await a.toggle('agent', 'writer');
  const bytes = readFileSync(file, 'utf8');
  const b = makeController();
  await b.start();
  await b.setDefaultAgent(null);
  assert.equal(readFileSync(file, 'utf8'), bytes);
  await assert.rejects(a.undoAgentDisable(disabled.agentUndoToken), /changed externally/i);
  assert.equal(readFileSync(file, 'utf8'), bytes);
  assert.equal((await b.list()).defaultAgent, null);
  assert.equal((await b.list()).agents[0].selected, false);
});

test('legacy project undo restores omitted agent fields without modifying local agent storage', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, '.opencode'));
  const file = join(directory, '.opencode/ai-toolkit.json');
  const legacy = { profiles: [], skillsets: [], skills: [], excluded: [] };
  writeFileSync(file, JSON.stringify(legacy));
  const local = { agents: ['writer'], defaultAgent: 'writer' };
  const values = new Map([['catalog/ai-toolkit/agents', structuredClone(local)]]);
  let writes = 0, transform, failRebuild = false;
  const storage = { get: async (key) => values.get(key), set: async (key, value) => { writes++; values.set(key, structuredClone(value)); } };
  const agent = {
    transform: async (fn) => { transform = fn; }, reload: async () => {},
    list: async () => {
      const entries = new Map();
      transform({ get: (id) => entries.get(id), update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); }, default: () => {} });
      if (failRebuild) { failRebuild = false; throw new Error('undo rebuild failed'); }
      return [...entries.values()];
    },
  };
  const controller = createController({ repo, directory, storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  await controller.start();
  let disabled = await controller.toggle('agent', 'writer');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).agents, []);
  const restored = await controller.undoAgentDisable(disabled.agentUndoToken);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), legacy);
  assert.equal(restored.defaultAgent, 'writer');
  assert.equal(restored.agents[0].selected, true);
  assert.deepEqual(values.get('catalog/ai-toolkit/agents'), local);
  assert.equal(writes, 0);

  disabled = await controller.toggle('agent', 'writer');
  failRebuild = true;
  await assert.rejects(controller.undoAgentDisable(disabled.agentUndoToken), /undo rebuild failed/);
  const afterFailure = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(afterFailure.agents, []);
  assert.equal(afterFailure.defaultAgent, null);
  assert.equal((await controller.list()).agents[0].selected, false);
  assert.deepEqual(values.get('catalog/ai-toolkit/agents'), local);
  assert.equal(writes, 0);
});

test('catalog identities keep local and project selections isolated', async (t) => {
  const repo = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const old = { profiles: ['minimal'], skillsets: [], skills: [], excluded: [] };
  const data = new Map([['selection', old]]);
  const storage = { get: async (key) => data.get(key), set: async (key, value) => data.set(key, value) };
  const skill = { transform: async () => {}, reload: async () => {} };
  const first = createController({ repo, catalogId: 'other', storage, skill, directory });
  await first.start();
  assert.deepEqual((await first.list()).selection.profiles, []);
  await first.toggle('skill', 'sample');
  assert.deepEqual(data.get('selection'), old);
  await first.saveProjectSelection();
  const file = join(directory, '.opencode', 'ai-toolkit.json');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).catalogId, 'other');
  const second = createController({ repo, catalogId: 'ai-toolkit', storage, skill, directory });
  await second.start();
  assert.match((await second.list()).catalogMessage, /belongs to catalog/);
  await assert.rejects(second.toggle('skill', 'sample'), /belongs to catalog/);
});

test('legacy project selection remains readable and skill collisions are not replaced', async (t) => {
  const repo = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, '.opencode'));
  const legacy = { profiles: ['minimal'], skillsets: [], skills: [], excluded: [] };
  writeFileSync(join(directory, '.opencode', 'ai-toolkit.json'), JSON.stringify(legacy));
  const foreign = { id: 'sample', path: '/foreign/SKILL.md' };
  let transform;
  const skill = { transform: async (fn) => { transform = fn; }, reload: async () => {} };
  const storage = { get: async () => undefined, set: async () => {} };
  const controller = createController({ repo, catalogId: 'ai-toolkit', storage, skill, directory });
  await controller.start();
  const registry = new Map([['sample', foreign]]);
  transform({ get: (id) => registry.get(id), add: (value) => registry.set(value.id, value) });
  assert.equal(registry.get('sample'), foreign);
  assert.equal((await controller.list()).toolkitSkillCount, 0);
  await controller.toggle('skill', 'sample');
  const saved = JSON.parse(readFileSync(join(directory, '.opencode', 'ai-toolkit.json'), 'utf8'));
  assert.deepEqual(saved.excluded, ['sample']);
  assert.equal(Object.hasOwn(saved, 'catalogId'), false);
});

test('a missing catalog leaves the controller active with actionable instructions', async () => {
  const storage = { get: async () => undefined, set: async () => {} };
  const skill = { transform: async () => {}, reload: async () => {} };
  const controller = createController({ storage, skill });
  await controller.start();
  const view = await controller.list();
  assert.match(view.catalogMessage, /catalog/i);
  assert.deepEqual(view.skills, []);
});

for (const scenario of ['no catalog', 'catalog without agents', 'invalid catalog']) {
  test(`${scenario} never registers plugin agents, even with registration enabled`, async (t) => {
    const repo = scenario === 'catalog without agents' ? fixture(t) : undefined;
    const storage = {
      get: async (key) => {
        assert.notEqual(key, 'disabledAgents', 'legacy bundled-agent state must not be read');
        return undefined;
      },
      set: async () => { throw new Error('unexpected write'); },
    };
    const foreign = { id: 'native', mode: 'primary', permissions: [] };
    let transform;
    const agent = {
      transform: async (fn) => { transform = fn; },
      list: async () => {
        const entries = new Map([[foreign.id, foreign]]);
        transform({ get: (id) => entries.get(id), update: () => { throw new Error('unexpected agent registration'); }, default: () => { throw new Error('unexpected default change'); } });
        return [...entries.values()];
      },
    };
    const controller = createController({ repo, catalogId: 'ai-toolkit', catalogError: scenario === 'invalid catalog' ? 'Invalid catalog' : undefined,
      storage, skill: { transform: async () => {} }, agent, registerAgents: true });
    await controller.start();
    assert.deepEqual((await controller.list()).agents, []);
    assert.deepEqual(await agent.list(), [foreign]);
    await assert.rejects(controller.toggle('agent', 'orchestrator'));
  });
}

test('a catalog without agents preserves and reports missing saved selections', async (t) => {
  const repo = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), 'toolkit-project-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const saved = { agents: ['writer'], defaultAgent: 'writer' };
  const data = new Map([['catalog/ai-toolkit/agents', saved]]);
  const storage = { get: async (key) => data.get(key), set: async (key, value) => data.set(key, value) };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => { transform({ get: () => undefined, update: () => { throw new Error('unexpected registration'); } }); return []; },
    reload: async () => {},
  };
  const controller = createController({ repo, directory, storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  await controller.start();
  const view = await controller.list();
  assert.equal(view.agents.find(({ id }) => id === 'writer')?.selected, true);
  assert.equal(view.agents.find(({ id }) => id === 'writer')?.active, false);
  assert.match(view.agentWarning, /writer/);
  await controller.saveProjectSelection();
  const exported = JSON.parse(readFileSync(join(directory, '.opencode/ai-toolkit.json'), 'utf8'));
  assert.deepEqual(exported.agents, saved.agents);
  assert.equal(exported.defaultAgent, saved.defaultAgent);
  assert.deepEqual(data.get('catalog/ai-toolkit/agents'), saved);
  await controller.toggle('agent', 'writer');
  const updated = JSON.parse(readFileSync(join(directory, '.opencode/ai-toolkit.json'), 'utf8'));
  assert.deepEqual(updated.agents, []);
  assert.equal(updated.defaultAgent, null);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/writer.md'), '---\ndescription: Writer\nmode: primary\n---\nWrite.');
  const restored = createController({ repo, directory, storage, agent, skill: { transform: async () => {} }, registerAgents: true });
  await restored.start();
  assert.equal((await restored.list()).agents.find(({ id }) => id === 'writer').active, false);
});

test('healthy catalog list and toggle responses contain only JSON values', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  writeFileSync(join(repo, 'agents/reviewer.md'), '---\ndescription: Reviewer\nmode: subagent\n---\nReview.');
  const data = new Map();
  const storage = { get: async (key) => data.get(key), set: async (key, value) => data.set(key, value) };
  const skill = { transform: async () => {}, reload: async () => {} };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => {
      const entries = new Map();
      transform({
        get: (id) => entries.get(id),
        update: (id, fn) => { const draft = { id, permissions: [] }; fn(draft); entries.set(id, draft); },
      });
      return [...entries.values()];
    },
    reload: async () => {},
  };
  const controller = createController({ repo, storage, skill, agent, registerAgents: true });
  await controller.start();
  for (const view of [
    await controller.list(),
    await controller.toggle('skill', 'sample'),
    await controller.toggle('agent', 'reviewer'),
    await controller.toggle('agent', 'reviewer'),
  ]) {
    assert.equal(Object.hasOwn(view, 'catalogMessage'), false);
    assert.deepEqual(view, JSON.parse(JSON.stringify(view)));
  }
});

test('catalog warning remains present and JSON-compatible', async (t) => {
  const controller = createController({
    repo: fixture(t),
    catalogWarning: 'Using a verified cached release.',
    storage: { get: async () => undefined },
    skill: { transform: async () => {} },
  });
  await controller.start();
  const view = await controller.list();
  assert.equal(view.catalogMessage, 'Using a verified cached release.');
  assert.deepEqual(view, JSON.parse(JSON.stringify(view)));
});

test('a native agent with the same prompt remains a conflict and is never removed', async (t) => {
  const repo = fixture(t);
  mkdirSync(join(repo, 'agents'));
  const system = 'Review carefully.';
  writeFileSync(join(repo, 'agents/code-reviewer.md'), `---\ndescription: Reviewer\nmode: subagent\n---\n${system}`);
  const foreign = { id: 'code-reviewer', system, mode: 'primary', model: { providerID: 'other', id: 'custom' }, permissions: [] };
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => {
      const entries = new Map([[foreign.id, foreign]]);
      transform({ get: (id) => entries.get(id), update: () => {}, remove: (id) => entries.delete(id) });
      return [...entries.values()];
    },
  };
  const storage = { get: async (key) => key === 'disabledAgents' ? ['code-reviewer'] : undefined };
  const controller = createController({ repo, storage, skill: { transform: async () => {} }, agent, registerAgents: true });
  await controller.start();
  assert.equal((await agent.list())[0], foreign);
  const status = (await controller.list()).agents.find(({ id }) => id === foreign.id);
  assert.equal(status.conflict, true);
  assert.equal(status.active, false);
  await assert.rejects(controller.toggle('agent', foreign.id), /conflict/i);
});

test('stale saved selection keeps controls available without overwriting it', async (t) => {
  const repo = fixture(t);
  const old = { profiles: ['missing'], skillsets: [], skills: [], excluded: [] };
  const storage = { get: async (key) => key === 'selection' ? old : undefined, set: async () => { throw Error('unexpected write'); } };
  const controller = createController({ repo, storage, skill: { transform: async () => {} } });
  await controller.start();
  assert.match((await controller.list()).catalogMessage, /unknown profile/i);
  await assert.rejects(controller.toggle('profile', 'minimal'), /unknown profile/i);
});

test('preflight rejects default profiles selecting non-installed skills', async (t) => {
  const root = fixture(t);
  const inventoryFile = join(root, '.runtime', 'skill-inventory.json');
  const inventory = JSON.parse(readFileSync(inventoryFile, 'utf8'));
  inventory.skills[0].installed = false;
  writeFileSync(inventoryFile, JSON.stringify(inventory));
  await assert.rejects(preflightCatalog({ root, defaultProfile: 'minimal' }), /not installed/i);
});
