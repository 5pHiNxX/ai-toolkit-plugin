import { readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { loadProfiles, resolveProfiles } from './scripts/profile.mjs';
import { loadSkillsets, resolveSkillsets, skillWarnings } from './scripts/skillset.mjs';
import { projectSelection } from './project-selection.mjs';
import { safePath } from './preflight.mjs';
import { loadCatalogAgents } from './catalog-agents.mjs';

const initialSelection = (profile) => ({ profiles: profile ? [profile] : [], skillsets: [], skills: [], excluded: [] });
const kinds = { profile: 'profiles', skillset: 'skillsets', skill: 'skills' };
const canBeDefault = (definition, status, selected) => Boolean(
  selected && definition && definition.mode !== 'subagent' && !definition.hidden &&
  status?.available && !status.conflict && status.active !== false && status.mode !== 'subagent' && !status.hidden,
);

function validateSelection(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).some((key) => !['profiles', 'skillsets', 'skills', 'excluded'].includes(key))) {
    throw new Error('Invalid saved Toolkit selection');
  }
  for (const key of ['profiles', 'skillsets', 'skills', 'excluded']) {
    if (!Array.isArray(value[key]) || value[key].some((id) => typeof id !== 'string' || !id)) {
      throw new Error(`Invalid Toolkit selection: ${key}`);
    }
  }
  return structuredClone(value);
}

export function createController({ repo, catalogId = 'ai-toolkit', defaultProfile, catalogWarning, catalogError, storage, agentStorage = storage, skill, agent, directory, registerAgents = false }) {
  const project = directory ? projectSelection(directory) : undefined;
  let selectionSource = 'local';
  let catalog;
  let profiles;
  let selection;
  let entries = [];
  let conflicts = new Set();
  let catalogAgentDefinitions;
  let agentSelection = { agents: [], defaultAgent: null };
  let projectHasAgents = false;
  const agentSelectionKey = `catalog/${encodeURIComponent(catalogId)}/agents`;
  const agentSources = new Set();
  let agentStatus = new Map();
  let queue = Promise.resolve();
  let agentUndo;

  function validateAgentSelection(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some((key) => !['agents', 'defaultAgent'].includes(key)) ||
        !Array.isArray(value.agents) || value.agents.some((id) => typeof id !== 'string' || !id) ||
        new Set(value.agents).size !== value.agents.length ||
        !(value.defaultAgent === null || typeof value.defaultAgent === 'string' && value.defaultAgent)) {
      throw new Error('Invalid saved Toolkit agent selection');
    }
    return structuredClone(value);
  }

  function projectValue(value, selectedAgents = agentSelection, includeAgents = projectHasAgents) {
    return { ...(catalogId === 'ai-toolkit' ? {} : { catalogId }), ...value,
      ...(includeAgents ? selectedAgents : {}) };
  }

  function resolveSelection(next) {
    for (const id of next.skills.concat(next.excluded)) {
      if (!catalog.skills.has(id)) throw new Error(`Unknown skill: ${id}`);
    }
    const options = { skillsets: next.skillsets, include: next.skills, exclude: next.excluded };
    const result = next.profiles.length
      ? resolveProfiles(catalog, profiles, { ...options, names: next.profiles })
      : resolveSkillsets(catalog, options);
    return result.skills.map((item) => {
      const path = item.path && safePath(repo, item.path, item.installed === false);
      if (!path || item.installed === false || !statSync(path, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`Selected Toolkit skill is not installed: ${item.id}. Run npm run sync.`);
      }
      const raw = readFileSync(path, 'utf8');
      const content = raw.replace(/^\uFEFF?---\s*\r?\n[\s\S]*?\r?\n---[^\S\r\n]*(?:\r?\n|$)/u, '');
      return { id: item.id, name: item.name, description: item.description, autoinvoke: !item.manualOnly, path, content };
    });
  }

  async function start() {
    catalog = { skills: new Map(), definitions: new Map(), assignments: new Map(), categories: new Map() };
    profiles = new Map();
    selection = initialSelection();
    try {
      if (catalogError) throw new Error(catalogError);
      if (repo) {
        catalog = loadSkillsets(repo);
        profiles = loadProfiles(repo);
        catalogAgentDefinitions = loadCatalogAgents(repo) ?? new Map();
        const rawProject = project?.load();
        const projectId = rawProject?.catalogId ?? 'ai-toolkit';
        const projectValue = rawProject === undefined ? undefined : (() => {
          if (projectId !== catalogId) throw new Error(`Project selection belongs to catalog ${projectId}, not ${catalogId}`);
          const { catalogId: ignored, agents: ignoredAgents, defaultAgent: ignoredDefault, ...value } = rawProject;
          return value;
        })();
        selectionSource = projectValue === undefined ? 'local' : 'project';
        const selectionKey = catalogId === 'ai-toolkit' ? 'selection' : `catalog/${encodeURIComponent(catalogId)}/selection`;
        selection = validateSelection(projectValue !== undefined ? projectValue : await storage.get(selectionKey) ?? initialSelection(defaultProfile));
        if (catalogAgentDefinitions) {
          projectHasAgents = rawProject !== undefined && (Object.hasOwn(rawProject, 'agents') || Object.hasOwn(rawProject, 'defaultAgent'));
          agentSelection = validateAgentSelection(projectHasAgents
            ? { agents: rawProject.agents, defaultAgent: rawProject.defaultAgent ?? null }
            : await agentStorage.get(agentSelectionKey) ?? { agents: [], defaultAgent: null });
        }
        entries = resolveSelection(selection);
      }
    } catch (error) {
      catalogError = `Catalog or selection unavailable: ${error.message}. Fix the catalog or saved selection and reload OpenCode.`;
      catalog = { skills: new Map(), definitions: new Map(), assignments: new Map(), categories: new Map() };
      profiles = new Map();
      selection = initialSelection();
      entries = [];
      catalogAgentDefinitions = undefined;
    }
    await skill.transform((editor) => {
      const currentConflicts = new Set();
      for (const entry of entries) {
        // Never replace an unrelated OpenCode skill with the same ID.
        if (!editor.get(entry.id)) editor.add(entry);
        else currentConflicts.add(entry.id);
      }
      conflicts = currentConflicts;
    });
    if (agent) {
      const definitions = catalogAgentDefinitions ?? new Map();
      for (const id of definitions.keys()) agentSources.add(id);
      await agent.transform((editor) => {
        const statuses = new Map();
        for (const id of agentSources) {
          const current = editor.get(id);
          const enabled = agentSelection.agents.includes(id);
          if (!current && registerAgents && enabled) {
            editor.update(id, (draft) => {
              const { permissions, ...definition } = definitions.get(id);
              if (definition.request) definition.request = { ...draft.request, ...definition.request };
              Object.assign(draft, structuredClone(definition));
              draft.permissions = [...(draft.permissions ?? []), ...structuredClone(permissions ?? [])];
            });
            statuses.set(id, { available: true, conflict: false, description: definitions.get(id).description, mode: definitions.get(id).mode, hidden: definitions.get(id).hidden ?? false });
            continue;
          }
          if (!current && registerAgents && !enabled) {
            statuses.set(id, { available: true, conflict: false, description: definitions.get(id).description, mode: definitions.get(id).mode, hidden: definitions.get(id).hidden ?? false });
            continue;
          }
          // Existing definitions lack a trustworthy ownership token, even if their
          // prompt matches a legacy agent. Never remove or modify them.
          statuses.set(id, { available: Boolean(current), conflict: Boolean(current), description: definitions.get(id).description, mode: definitions.get(id).mode, hidden: definitions.get(id).hidden ?? false });
        }
        const chosen = agentSelection.defaultAgent;
        const candidate = chosen && definitions.get(chosen);
        if (chosen && canBeDefault(candidate, statuses.get(chosen), agentSelection.agents.includes(chosen))) editor.default(chosen);
        agentStatus = statuses;
      });
    }
  }

  async function refreshAgents() {
    if (!agent) return;
    const result = await agent.list();
    const finalAgents = Array.isArray(result) ? result : result?.data;
    const byId = new Map((finalAgents ?? []).map((item) => [item.id, item]));
    agentStatus = new Map([...agentStatus].map(([id, status]) => {
      const effective = byId.get(id);
      const active = Boolean(agentSelection.agents.includes(id) && !status.conflict && status.available && effective);
      return [id, { ...status, active, ...(active ? { mode: effective.mode, hidden: effective.hidden ?? false } : {}) }];
    }));
  }

  async function list() {
    await refreshAgents();
    const skillResult = skill.list ? await skill.list() : undefined;
    const registeredSkills = skillResult && (Array.isArray(skillResult) ? skillResult : skillResult.data);
    const skillPaths = registeredSkills && new Map(registeredSkills.map((item) => [item.id, item.path]));
    const samePath = (left, right) => left && right && (process.platform === 'win32'
      ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right));
    const active = new Set(entries.map(({ id }) => id));
    const catalogMessage = catalogError ?? (!repo ? 'No catalog configured. Set options.catalog.path to an absolute catalog directory; see the README.' : catalogWarning);
    const missingAgents = catalogAgentDefinitions ? agentSelection.agents.filter((id) => !agentSources.has(id)) : [];
    const chosen = agentSelection.defaultAgent && catalogAgentDefinitions?.get(agentSelection.defaultAgent);
    const status = agentSelection.defaultAgent && agentStatus.get(agentSelection.defaultAgent);
    const invalidDefault = agentSelection.defaultAgent && !canBeDefault(chosen, status, agentSelection.agents.includes(agentSelection.defaultAgent));
    const agentWarnings = [
      ...(missingAgents.length ? [`Saved catalog agents are missing: ${missingAgents.join(', ')}. The saved selection was preserved.`] : []),
      ...(invalidDefault ? [`Saved default agent ${agentSelection.defaultAgent} is unavailable; OpenCode will use its native default.`] : []),
    ];
    return {
      selection: structuredClone(selection),
      selectionSource,
      ...(catalogMessage === undefined ? {} : { catalogMessage }),
      toolkitSkillCount: entries.filter(({ id, path }) => skillPaths
        ? samePath(skillPaths.get(id), path) : !conflicts.has(id)).length,
      agents: [
        ...[...agentSources].map((id) => ({
          id, ...agentStatus.get(id), selected: agentSelection.agents.includes(id),
          active: Boolean(agentStatus.get(id)?.active),
          defaultEligible: canBeDefault(catalogAgentDefinitions.get(id), agentStatus.get(id), agentSelection.agents.includes(id)),
        })),
        ...missingAgents.map((id) => ({ id, selected: true, active: false, defaultEligible: false, available: false, missing: true, conflict: false, description: 'No longer present in the catalog' })),
      ],
      ...(catalogAgentDefinitions ? { defaultAgent: agentSelection.defaultAgent, catalogAgents: true } : {}),
      ...(catalogAgentDefinitions && agentWarnings.length ? { agentWarning: agentWarnings.join(' ') } : {}),
      ...(catalogAgentDefinitions && !registerAgents && agentSources.size
        ? { agentRegistrationDisabled: true } : {}),
      profiles: [{ id: 'all', description: 'All installed Toolkit skills' }, ...[...profiles].map(([id, value]) => ({ id, description: value.description }))],
      skillsets: [...catalog.definitions].map(([id, value]) => ({ id, description: value.description })),
      skills: [...catalog.skills.values()].map((item) => ({
        id: item.id, description: item.description, installed: item.installed === true,
        active: active.has(item.id), warnings: [
          ...skillWarnings(catalog, item),
          ...(conflicts.has(item.id) ? ['ID already provided by another OpenCode skill'] : []),
        ],
      })),
    };
  }

  async function change(kind, id) {
    if (kind === 'agent') {
      if (catalogError) throw new Error(catalogError);
      if (!agent || (!agentSources.has(id) && !agentSelection.agents.includes(id))) throw new Error(`Unknown Toolkit agent: ${id}`);
      if (!agentSelection.agents.includes(id)) {
        await agent.list();
        const status = agentStatus.get(id);
        if (status?.conflict) throw new Error(`Agent conflict: ${id} is not the Toolkit definition`);
        if (!status?.available) throw new Error(`Toolkit agent is not installed: ${id}`);
      }
      const next = structuredClone(agentSelection);
      const disabling = next.agents.includes(id);
      if (disabling) {
        next.agents = next.agents.filter((value) => value !== id);
        if (next.defaultAgent === id) next.defaultAgent = null;
      } else next.agents.push(id);
      const previous = agentSelection;
      const previousProjectHasAgents = projectHasAgents;
      const view = await saveAgentSelection(next);
      agentUndo = disabling ? { token: randomUUID(), selection: previous, projectHasAgents: previousProjectHasAgents } : undefined;
      return agentUndo ? { ...view, agentUndoToken: agentUndo.token } : view;
    }
    if (catalogError) throw new Error(catalogError);
    if (!repo) throw new Error('No catalog configured. Set options.catalog.path; see the README.');
    if (!kinds[kind] || typeof id !== 'string' || !id) throw new Error('Invalid selection');
    const next = structuredClone(selection);
    const key = kinds[kind];
    if (kind === 'skill') {
      if (!catalog.skills.has(id)) throw new Error(`Unknown skill: ${id}`);
      const wasActive = entries.some((entry) => entry.id === id);
      next.skills = next.skills.filter((value) => value !== id);
      next.excluded = next.excluded.filter((value) => value !== id);
      if (wasActive) next.excluded.push(id);
      else next.skills.push(id);
    } else if (next[key].includes(id)) next[key] = next[key].filter((value) => value !== id);
    else next[key].push(id);
    const updated = resolveSelection(next);
    const selectionKey = catalogId === 'ai-toolkit' ? 'selection' : `catalog/${encodeURIComponent(catalogId)}/selection`;
    if (selectionSource === 'project') project.save(projectValue(next));
    else {
      if (project?.load() !== undefined) throw new Error('Project selection appeared externally; restart OpenCode');
      await storage.set(selectionKey, next);
    }
    const oldSelection = selection;
    const oldEntries = entries;
    selection = next;
    entries = updated;
    try {
      await skill.reload();
    } catch (error) {
      selection = oldSelection;
      entries = oldEntries;
      if (selectionSource === 'project') project.save(projectValue(oldSelection));
      else await storage.set(selectionKey, oldSelection);
      throw error;
    }
    return list();
  }

  async function saveAgentSelection(next, includeProjectAgents = true) {
    const previous = agentSelection;
    const previousProjectHasAgents = projectHasAgents;
    try {
      if (selectionSource === 'project') project.save(projectValue(selection, next, includeProjectAgents));
      else {
        if (project?.load() !== undefined) throw new Error('Project selection appeared externally; restart OpenCode');
        await agentStorage.set(agentSelectionKey, next);
      }
    } catch (error) {
      // Persistence may have partially succeeded; an earlier undo is no longer safe.
      agentUndo = undefined;
      throw error;
    }
    agentSelection = next;
    if (selectionSource === 'project') projectHasAgents = includeProjectAgents;
    try {
      await agent.reload();
      return await list();
    }
    catch (error) {
      agentSelection = previous;
      projectHasAgents = previousProjectHasAgents;
      const failures = [];
      try {
        if (selectionSource === 'project') project.save(projectValue(selection, previous, previousProjectHasAgents));
        else await agentStorage.set(agentSelectionKey, previous);
      } catch (rollbackError) { failures.push(rollbackError); }
      try { await agent.reload(); } catch (rollbackError) { failures.push(rollbackError); }
      if (failures.length) {
        agentUndo = undefined;
        throw new AggregateError([error, ...failures], `Agent selection failed: ${error.message}; rollback failed: ${failures.map((failure) => failure.message).join('; ')}`);
      }
      throw error;
    }
  }

  function setDefaultAgent(id) {
    const operation = queue.then(async () => {
      if (catalogError) throw new Error(catalogError);
      if (!catalogAgentDefinitions || !agent) throw new Error('No catalog agents available');
      if (id !== null) {
        await refreshAgents();
        const definition = catalogAgentDefinitions.get(id);
        if (!canBeDefault(definition, agentStatus.get(id), agentSelection.agents.includes(id))) {
          throw new Error(`Agent cannot be used as default: ${id}`);
        }
      }
      const view = await saveAgentSelection({ ...agentSelection, defaultAgent: id });
      agentUndo = undefined;
      return view;
    });
    queue = operation.catch(() => {});
    return operation;
  }

  function toggle(kind, id) {
    const operation = queue.then(() => change(kind, id));
    queue = operation.catch(() => {});
    return operation;
  }

  function undoAgentDisable(token) {
    const operation = queue.then(async () => {
      if (!agentUndo || typeof token !== 'string' || token !== agentUndo.token) {
        throw new Error('Agent undo conflict: token is stale or invalid');
      }
      const { selection: previous, projectHasAgents: previousProjectHasAgents } = agentUndo;
      agentUndo = undefined;
      return saveAgentSelection(previous, previousProjectHasAgents);
    });
    queue = operation.catch(() => {});
    return operation;
  }

  function saveProjectSelection() {
    const operation = queue.then(async () => {
      if (catalogError) throw new Error(catalogError);
      if (!repo || !project || selectionSource === 'project') throw new Error('Project selection already active or unavailable');
      project.create(projectValue(selection, agentSelection, Boolean(catalogAgentDefinitions)));
      selectionSource = 'project';
      projectHasAgents = Boolean(catalogAgentDefinitions);
      agentUndo = undefined;
      return list();
    });
    queue = operation.catch(() => {});
    return operation;
  }

  return { start, list, toggle, setDefaultAgent, undoAgentDisable, saveProjectSelection };
}
