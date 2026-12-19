import test from 'node:test';
import assert from 'node:assert/strict';
import { showToolkit } from './ui.mjs';

test('default-agent dialog offers only active primary catalog agents and can reset the default', async () => {
  const choices = ['agent-default', 'writer', 'agent-default', '__native__', undefined];
  const menus = [];
  const requests = [];
  let syncs = 0;
  const location = { directory: 'project' };
  const view = { selection: { profiles: [], skillsets: [] }, selectionSource: 'project', skills: [], profiles: [], skillsets: [], catalogAgents: true, defaultAgent: null, agents: [
    { id: 'writer', active: true, mode: 'primary', defaultEligible: true, description: 'Writer' },
    { id: 'reviewer', active: true, mode: 'subagent', defaultEligible: false },
    { id: 'hidden', active: true, mode: 'all', hidden: true, defaultEligible: false },
    { id: 'inactive', active: false, mode: 'primary', defaultEligible: false },
    { id: 'foreign', active: true, mode: 'primary', conflict: true, defaultEligible: false },
    { id: 'blocked', active: true, mode: 'primary', defaultEligible: false },
  ] };
  const context = {
    location,
    data: { location: { agent: { sync: async () => { syncs++; } } } },
    ui: { router: { current: () => undefined }, dialog: { select: async (menu) => { menus.push(menu); return choices.shift(); } }, toast: { show: (error) => { throw new Error(JSON.stringify(error)); } } },
  };
  const rpc = {
    list: async () => structuredClone(view),
    setDefaultAgent: async ({ id }, request) => { requests.push({ id, request }); view.defaultAgent = id; return structuredClone(view); },
  };
  await showToolkit(context, rpc);
  assert.deepEqual(menus[1].options.map((option) => option.value), ['__native__', 'writer']);
  assert.deepEqual(requests.map(({ id }) => id), ['writer', null]);
  assert.ok(requests.every(({ request }) => request.location === location));
  assert.equal(syncs, 2);
});

test('agent dialog lets users deselect missing or conflicting agents without switching native sessions', async () => {
  const choices = ['agent', 'gone', 'conflict', undefined, undefined];
  const menus = [], toggled = [];
  const location = { directory: 'project' };
  const view = { selection: { profiles: [], skillsets: [] }, selectionSource: 'project', skills: [], profiles: [], skillsets: [], catalogAgents: true, defaultAgent: null, agents: [
    { id: 'gone', selected: true, active: false, available: false, missing: true },
    { id: 'conflict', selected: true, active: false, available: true, conflict: true },
    { id: 'foreign', selected: false, active: false, available: true, conflict: true },
  ] };
  const context = {
    location,
    data: { session: { get: () => ({ id: 'session', agent: 'conflict', location }) }, location: { agent: { sync: async () => {} } } },
    client: { session: { switchAgent: async () => { throw new Error('must not change the native session'); } } },
    ui: { router: { current: () => ({ type: 'session', sessionID: 'session' }) }, dialog: { select: async (menu) => { menus.push(menu); return choices.shift(); } }, toast: { show: (error) => { throw new Error(JSON.stringify(error)); } } },
  };
  const rpc = {
    list: async () => structuredClone(view),
    toggle: async ({ id }) => { toggled.push(id); view.agents = view.agents.filter((item) => item.id !== id); return structuredClone(view); },
  };
  await showToolkit(context, rpc);
  assert.equal(menus[0].options.find(({ value }) => value === 'agent').description, '0 active');
  const options = menus[1].options;
  assert.match(options.find(({ value }) => value === 'gone').title, /^\[x\]/);
  assert.equal(options.find(({ value }) => value === 'gone').disabled, false);
  assert.equal(options.find(({ value }) => value === 'conflict').disabled, false);
  assert.equal(options.find(({ value }) => value === 'foreign').disabled, true);
  assert.deepEqual(toggled, ['gone', 'conflict']);
});

test('active session replacement is applied only after a successful disable', async () => {
  for (const outcome of ['cancel', 'reject', 'success']) {
    const choices = ['agent', 'writer', outcome === 'cancel' ? undefined : 'build', undefined, undefined];
    const events = [];
    const location = { directory: 'project' };
    const view = { selection: { profiles: [], skillsets: [] }, selectionSource: 'project', skills: [], profiles: [], skillsets: [], catalogAgents: true, defaultAgent: 'writer', agents: [
      { id: 'writer', selected: true, active: true },
    ] };
    const context = {
      location,
      data: { session: { get: () => ({ id: 'session', location }) }, location: { agent: {
        sync: async () => { events.push('sync'); },
        list: () => [{ id: 'writer', mode: 'primary' }, { id: 'build', mode: 'primary' }],
      } } },
      client: { session: { switchAgent: async ({ agent }) => { events.push(`switch:${agent}`); } } },
      ui: { router: { current: () => ({ type: 'session', sessionID: 'session' }) }, dialog: { select: async () => choices.shift() }, toast: { show: () => { events.push('error'); } } },
    };
    const rpc = {
      list: async () => structuredClone(view),
      toggle: async () => {
        events.push('toggle');
        if (outcome === 'reject') throw new Error('failed');
        return { ...structuredClone(view), agentUndoToken: 'undo-token' };
      },
    };
    await showToolkit(context, rpc);
    if (outcome === 'cancel') assert.deepEqual(events, ['sync']);
    if (outcome === 'reject') assert.deepEqual(events, ['sync', 'toggle', 'error']);
    if (outcome === 'success') assert.deepEqual(events, ['sync', 'toggle', 'switch:build', 'sync']);
  }
});

test('failed session switch uses conditional undo and refreshes after success or conflict', async () => {
  for (const outcome of ['restored', 'conflict', 'missing-token']) {
    const choices = ['agent', 'writer', 'build', undefined, undefined];
    const events = [], errors = [];
    const location = { directory: 'project' };
    const view = { selection: { profiles: [], skillsets: [] }, selectionSource: 'project', skills: [], profiles: [], skillsets: [], catalogAgents: true, defaultAgent: 'writer', agents: [
      { id: 'writer', selected: true, active: true },
    ] };
    let lists = 0;
    const context = {
      location,
      data: { session: { get: () => ({ id: 'session', location }) }, location: { agent: {
        sync: async () => { events.push('sync'); },
        list: () => [{ id: 'build', mode: 'primary' }],
      } } },
      client: { session: { switchAgent: async () => { events.push('switch'); throw new Error('switch rejected'); } } },
      ui: { router: { current: () => ({ type: 'session', sessionID: 'session' }) }, dialog: { select: async () => choices.shift() }, toast: { show: (error) => { errors.push(error.message); } } },
    };
    const rpc = {
      list: async () => { lists++; if (lists > 1) events.push('list'); return structuredClone(view); },
      toggle: async () => {
        events.push('toggle');
        view.agents[0].selected = false;
        view.agents[0].active = false;
        view.defaultAgent = null;
        return { ...structuredClone(view), ...(outcome === 'missing-token' ? {} : { agentUndoToken: 'undo-token' }) };
      },
      undoAgentDisable: async ({ token }, request) => {
        assert.equal(token, 'undo-token');
        assert.equal(request.location, location);
        events.push('undo');
        if (outcome === 'conflict') throw new Error('Agent undo conflict');
        view.agents[0].selected = true;
        view.agents[0].active = true;
        view.defaultAgent = 'writer';
        return structuredClone(view);
      },
    };
    await showToolkit(context, rpc);
    if (outcome === 'restored') {
      assert.deepEqual(events, ['sync', 'toggle', 'switch', 'undo', 'list', 'sync']);
      assert.equal(view.agents[0].selected, true);
      assert.equal(view.defaultAgent, 'writer');
      assert.match(errors[0], /Session switch failed: switch rejected.*selection and Toolkit default restored/);
    } else if (outcome === 'conflict') {
      assert.deepEqual(events, ['sync', 'toggle', 'switch', 'undo', 'list', 'sync']);
      assert.match(errors[0], /Session switch failed: switch rejected.*Agent restoration failed: Agent undo conflict/);
    } else {
      assert.deepEqual(events, ['sync', 'toggle']);
      assert.match(errors[0], /disable was not confirmed; session was not switched/);
    }
  }
});
