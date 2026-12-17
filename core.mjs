import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { loadProfiles, resolveProfiles } from './scripts/profile.mjs';
import { loadSkillsets, resolveSkillsets, skillWarnings } from './scripts/skillset.mjs';
import { obsoleteAgentHashes } from './scripts/obsolete-agents.mjs';
import { projectSelection } from './project-selection.mjs';
import { safePath } from './preflight.mjs';

const initialSelection = (profile) => ({ profiles: profile ? [profile] : [], skillsets: [], skills: [], excluded: [] });
const kinds = { profile: 'profiles', skillset: 'skillsets', skill: 'skills' };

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

export function createController({ repo, catalogId = 'ai-toolkit', defaultProfile, catalogWarning, catalogError, storage, skill, agent, directory, registerAgents = false }) {
  const project = directory ? projectSelection(directory) : undefined;
  let selectionSource = 'local';
  let catalog;
  let profiles;
  let selection;
  let entries = [];
  let conflicts = new Set();
  let disabledAgents = [];
  const agentSources = new Set();
  let agentStatus = new Map();
  let queue = Promise.resolve();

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
        const rawProject = project?.load();
        const projectId = rawProject?.catalogId ?? 'ai-toolkit';
        const projectValue = rawProject === undefined ? undefined : (() => {
          if (projectId !== catalogId) throw new Error(`Project selection belongs to catalog ${projectId}, not ${catalogId}`);
          const { catalogId: ignored, ...value } = rawProject;
          return value;
        })();
        selectionSource = projectValue === undefined ? 'local' : 'project';
        const selectionKey = catalogId === 'ai-toolkit' ? 'selection' : `catalog/${encodeURIComponent(catalogId)}/selection`;
        selection = validateSelection(projectValue !== undefined ? projectValue : await storage.get(selectionKey) ?? initialSelection(defaultProfile));
        entries = resolveSelection(selection);
      }
    } catch (error) {
      catalogError = `Catalog or selection unavailable: ${error.message}. Fix the catalog or saved selection and reload OpenCode.`;
      catalog = { skills: new Map(), definitions: new Map(), assignments: new Map(), categories: new Map() };
      profiles = new Map();
      selection = initialSelection();
      entries = [];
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
      const marker = '\n\n<!-- AI-Toolkit managed agent -->';
      const definitions = new Map();
      const agentDir = fileURLToPath(new URL('./agents/', import.meta.url));
      for (const file of readdirSync(agentDir).filter((name) => /^[a-z][a-z0-9-]*\.md$/u.test(name))) {
        const raw = readFileSync(join(agentDir, file), 'utf8');
        const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, '').trim();
        const id = file.slice(0, -3);
        const metadata = parseYaml(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(raw)[1]);
        const [providerID, modelAndVariant] = metadata.model.split('/');
        const [model, variant] = modelAndVariant.split('#');
        definitions.set(id, { description: metadata.description, mode: metadata.mode, permissions: metadata.permissions, model: { providerID, id: model, ...(variant ? { variant } : {}) }, system: body + marker });
        agentSources.add(id);
      }
      const saved = await storage.get('disabledAgents');
      if (saved !== undefined && (!Array.isArray(saved) || saved.some((id) => !agentSources.has(id) && !Object.hasOwn(obsoleteAgentHashes, id)))) {
        throw new Error('Invalid saved Toolkit agent selection');
      }
      disabledAgents = (saved ?? []).filter((id) => agentSources.has(id));
      await agent.transform((editor) => {
        const statuses = new Map();
        for (const id of agentSources) {
          const current = editor.get(id);
          if (!current && registerAgents && !disabledAgents.includes(id)) {
            editor.update(id, (draft) => {
              const { permissions, ...definition } = definitions.get(id);
              Object.assign(draft, structuredClone(definition));
              draft.permissions = [...(draft.permissions ?? []), ...structuredClone(permissions)];
            });
            statuses.set(id, { available: true, conflict: false, description: definitions.get(id).description });
            continue;
          }
          if (!current && registerAgents && disabledAgents.includes(id)) {
            statuses.set(id, { available: true, conflict: false, description: definitions.get(id).description });
            continue;
          }
          // Existing definitions lack a trustworthy ownership token, even if their
          // prompt matches a legacy agent. Never remove or modify them.
          statuses.set(id, { available: Boolean(current), conflict: Boolean(current), description: current?.description ?? '' });
        }
        agentStatus = statuses;
      });
    }
  }

  async function list() {
    if (agent) await agent.list();
    const skillResult = skill.list ? await skill.list() : undefined;
    const registeredSkills = skillResult && (Array.isArray(skillResult) ? skillResult : skillResult.data);
    const skillPaths = registeredSkills && new Map(registeredSkills.map((item) => [item.id, item.path]));
    const samePath = (left, right) => left && right && (process.platform === 'win32'
      ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right));
    const active = new Set(entries.map(({ id }) => id));
    const catalogMessage = catalogError ?? (!repo ? 'No catalog configured. Set options.catalog.path to an absolute catalog directory; see the README.' : catalogWarning);
    return {
      selection: structuredClone(selection),
      selectionSource,
      ...(catalogMessage === undefined ? {} : { catalogMessage }),
      toolkitSkillCount: entries.filter(({ id, path }) => skillPaths
        ? samePath(skillPaths.get(id), path) : !conflicts.has(id)).length,
      agents: [...agentSources.keys()].map((id) => ({
        id, ...agentStatus.get(id), active: Boolean(agentStatus.get(id)?.available && (agentStatus.get(id)?.conflict || !disabledAgents.includes(id))),
      })),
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
      if (!agent || !agentSources.has(id)) throw new Error(`Unknown Toolkit agent: ${id}`);
      await agent.list();
      const status = agentStatus.get(id);
      if (status?.conflict) throw new Error(`Agent conflict: ${id} is not the Toolkit definition`);
      if (!status?.available) throw new Error(`Toolkit agent is not installed: ${id}`);
      const previous = disabledAgents;
      const next = previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id];
      await storage.set('disabledAgents', next);
      disabledAgents = next;
      try { await agent.reload(); }
      catch (error) {
        disabledAgents = previous;
        await storage.set('disabledAgents', previous);
        throw error;
      }
      return list();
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
    const projectValue = (value) => catalogId === 'ai-toolkit' ? value : { catalogId, ...value };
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

  function toggle(kind, id) {
    const operation = queue.then(() => change(kind, id));
    queue = operation.catch(() => {});
    return operation;
  }

  function saveProjectSelection() {
    const operation = queue.then(async () => {
      if (catalogError) throw new Error(catalogError);
      if (!repo || !project || selectionSource === 'project') throw new Error('Project selection already active or unavailable');
      project.create(catalogId === 'ai-toolkit' ? selection : { catalogId, ...selection });
      selectionSource = 'project';
      return list();
    });
    queue = operation.catch(() => {});
    return operation;
  }

  return { start, list, toggle, saveProjectSelection };
}
