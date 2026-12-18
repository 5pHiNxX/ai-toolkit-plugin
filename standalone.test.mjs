import test from 'node:test';
import assert from 'node:assert/strict';
import { createController } from './core.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse as parseYaml } from 'yaml';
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

test('healthy catalog list and toggle responses contain only JSON values', async (t) => {
  const repo = fixture(t);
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
    await controller.toggle('agent', 'gameplay-developer'),
    await controller.toggle('agent', 'gameplay-developer'),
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

test('managed agents register in an empty registry without replacing collisions and can be toggled', async () => {
  const data = new Map();
  const storage = { get: async (key) => data.get(key), set: async (key, value) => data.set(key, value) };
  const skill = { transform: async () => {}, reload: async () => {} };
  let transform;
  const foreign = { id: 'code-reviewer', system: 'foreign instructions', mode: 'subagent' };
  const agent = {
    transform: async (fn) => { transform = fn; return { dispose: async () => {} }; },
    list: async () => {
      const entries = new Map([[foreign.id, foreign]]);
      transform({
        get: (id) => entries.get(id),
        update: (id, fn) => { const draft = { id, permissions: [{ action: 'shell', resource: '*', effect: 'ask' }] }; fn(draft); entries.set(id, draft); },
        remove: (id) => entries.delete(id),
      });
      return [...entries.values()];
    },
    reload: async () => {},
  };
  const controller = createController({ storage, skill, agent, registerAgents: true });
  await controller.start();
  const records = await agent.list();
  assert.equal(records.find((item) => item.id === 'code-reviewer'), foreign);
  const game = records.find((item) => item.id === 'gameplay-developer');
  assert.equal(game.mode, 'subagent');
  assert.ok(game.permissions.length);
  for (const id of ['orchestrator', 'gameplay-developer', 'game-orchestrator']) {
    const raw = readFileSync(new URL(`./agents/${id}.md`, import.meta.url), 'utf8');
    const expected = parseYaml(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(raw)[1]);
    const actual = records.find((item) => item.id === id);
    assert.equal(actual.mode, expected.mode);
    assert.equal(actual.description, expected.description);
    assert.deepEqual(actual.permissions, [{ action: 'shell', resource: '*', effect: 'ask' }, ...expected.permissions]);
    assert.equal(Object.hasOwn(actual, 'model'), false);
  }
  await controller.toggle('agent', 'gameplay-developer');
  assert.ok(!(await agent.list()).some((item) => item.id === 'gameplay-developer'));
  await controller.toggle('agent', 'gameplay-developer');
  assert.ok((await agent.list()).some((item) => item.id === 'gameplay-developer'));
  await assert.rejects(controller.toggle('agent', 'code-reviewer'), /conflict/i);
});

test('all bundled agent metadata and registered definitions are model-free', async () => {
  const files = readdirSync(new URL('./agents/', import.meta.url)).filter((file) => /^[a-z][a-z0-9-]*\.md$/u.test(file));
  assert.equal(files.length, 11);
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
  };
  const controller = createController({ storage: { get: async () => undefined }, skill: { transform: async () => {} }, agent, registerAgents: true });
  await controller.start();
  const records = await agent.list();
  assert.equal(records.length, files.length);
  for (const file of files) {
    const raw = readFileSync(new URL(`./agents/${file}`, import.meta.url), 'utf8');
    const metadata = parseYaml(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(raw)[1]);
    const actual = records.find(({ id }) => id === file.slice(0, -3));
    assert.ok(actual, file);
    for (const key of ['model', 'provider', 'providerID', 'variant']) {
      assert.equal(Object.hasOwn(metadata, key), false, `${file} metadata: ${key}`);
      assert.equal(Object.hasOwn(actual, key), false, `${file} definition: ${key}`);
    }
    assert.equal(actual.mode, metadata.mode);
    assert.deepEqual(actual.permissions, metadata.permissions);
  }
});

test('matching legacy prompt with different settings remains a conflict and is never removed', async () => {
  const raw = readFileSync(new URL('./agents/code-reviewer.md', import.meta.url), 'utf8');
  const system = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, '').trim();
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
  const controller = createController({ storage, skill: { transform: async () => {} }, agent });
  await controller.start();
  assert.equal((await agent.list())[0], foreign);
  const status = (await controller.list()).agents.find(({ id }) => id === foreign.id);
  assert.equal(status.conflict, true);
  assert.equal(status.active, true);
  await assert.rejects(controller.toggle('agent', foreign.id), /conflict/i);
});

test('absent agents are not registered without explicit opt in', async () => {
  let transform;
  const agent = {
    transform: async (fn) => { transform = fn; },
    list: async () => { const entries = new Map(); transform({ get: id => entries.get(id), update: (id, fn) => { const draft = { id }; fn(draft); entries.set(id, draft); }, remove: id => entries.delete(id) }); return [...entries.values()]; },
  };
  const controller = createController({ storage: { get: async () => undefined }, skill: { transform: async () => {} }, agent });
  await controller.start();
  assert.deepEqual(await agent.list(), []);
});

test('stale saved selection keeps controls available without overwriting it', async (t) => {
  const repo = fixture(t);
  const old = { profiles: ['missing'], skillsets: [], skills: [], excluded: [] };
  const storage = { get: async () => old, set: async () => { throw Error('unexpected write'); } };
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
