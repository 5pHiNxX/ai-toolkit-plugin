import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { compare } from './skill-classification.mjs';
import { readUniqueJson } from './unique-json.mjs';
import { inheritanceIssues } from './generate-skillsets.mjs';
import { resolveSkillsets } from './skillset.mjs';
import { isSelector, isSourceSelector } from './skill-selectors.mjs';

const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const sortedUnique = (values) => [...new Set(values)].sort(compare);
const inputKeys = ['skillsets', 'include', 'exclude', 'sources'];

export function loadProfiles(repo) {
  const profiles = new Map();
  for (const file of readdirSync(join(repo, 'profiles'), { withFileTypes: true }).sort((a, b) => compare(a.name, b.name))) {
    if (!file.name.endsWith('.json') || file.name === 'schema.json') continue;
    const id = file.name.slice(0, -5);
    if (!file.isFile() || !slug.test(id) || id === 'all') throw new Error(`Invalid profile file: ${file.name}`);
    const data = readUniqueJson(join(repo, 'profiles', file.name), 'profile JSON');
    const fields = ['schemaVersion', 'name', 'id', 'description', 'extends', ...inputKeys];
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some((key) => !fields.includes(key))
      || !(data.schemaVersion === 1 && data.name === id && data.id === undefined && Array.isArray(data.skillsets)
        || data.id === id && data.name === undefined && data.schemaVersion === undefined)
      || typeof data.description !== 'string' || !data.description.trim()) throw new Error(`Invalid profile: ${id}`);
    const { id: ignored, ...rest } = data;
    const profile = { ...rest, schemaVersion: 1, name: id };
    for (const key of ['extends', ...inputKeys]) {
      const values = Object.hasOwn(data, key) ? data[key] : [];
      const valid = ['extends', 'skillsets'].includes(key) ? (value) => typeof value === 'string' && slug.test(value)
        : key === 'sources' ? isSourceSelector : isSelector;
      if (!Array.isArray(values) || !values.every(valid) || new Set(values).size !== values.length) throw new Error(`Invalid ${key} in profile: ${id}`);
      profile[key] = [...values].sort(compare);
    }
    profiles.set(id, profile);
  }
  if (!profiles.size) throw new Error('No profiles found');
  const problems = inheritanceIssues(profiles);
  if (problems.length) throw new Error(problems.join('; '));
  return profiles;
}

export function resolveProfiles(catalog, profiles, { names = [], skillsets = [], include = [], exclude = [], sources = [] } = {}) {
  const requested = names.length ? names : ['minimal'];
  const inputs = { skillsets: [...skillsets], include: [...include], exclude: [...exclude], sources: [...sources] };
  const visited = new Set();
  const visit = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    if (id === 'all') {
      inputs.include.push(...[...catalog.skills.values()].filter((skill) => skill.installed === true).map(({ id: skillId }) => skillId));
      return;
    }
    const profile = profiles.get(id);
    if (!profile) throw new Error(`Unknown profile: ${id}`);
    for (const parent of profile.extends) visit(parent);
    for (const key of inputKeys) inputs[key].push(...(profile[key] ?? []));
  };
  for (const id of requested) visit(id);
  return resolveSkillsets(catalog, inputs);
}

