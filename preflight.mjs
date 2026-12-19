import { lstatSync, realpathSync, readdirSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readUniqueJson } from './scripts/unique-json.mjs';
import { loadSkillsets, resolveSkillsets } from './scripts/skillset.mjs';
import { loadProfiles, resolveProfiles } from './scripts/profile.mjs';
import { loadCatalogAgents } from './catalog-agents.mjs';

// Reject links on every component before any catalog-controlled file is read.
export function safePath(root, path, optional = false) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.includes('\\') || path.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`Unsafe catalog path: ${path}`);
  }
  let current = root;
  for (const part of path.split('/')) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat && optional) return undefined;
    if (!stat || stat.isSymbolicLink()) throw new Error(`Missing or unsafe catalog path: ${path}`);
  }
  const actual = realpathSync(current);
  const rel = relative(root, actual);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`Catalog path outside root: ${path}`);
  return current;
}

export async function preflightCatalog({ root, defaultProfile }) {
  root = realpathSync(root);
  loadCatalogAgents(root);
  const inventory = readUniqueJson(safePath(root, '.runtime/skill-inventory.json'), 'inventory');
  if (!Array.isArray(inventory?.skills)) throw new Error('Invalid catalog inventory');
  for (const skill of inventory.skills) {
    if (!skill.path && skill.installed === false) continue;
    if (typeof skill.path !== 'string' || basename(skill.path) !== 'SKILL.md') throw new Error('Unsafe inventory skill path');
    const file = safePath(root, skill.path, skill.installed === false);
    if (file && !lstatSync(file).isFile()) throw new Error(`Invalid skill file: ${skill.path}`);
  }
  for (const file of ['skillsets/taxonomy.json', 'skillsets/assignments.json']) safePath(root, file);
  for (const dir of ['profiles', 'skillsets/definitions', 'skillsets/custom']) {
    const folder = safePath(root, dir, dir.endsWith('/custom'));
    if (!folder) continue;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.endsWith('.json')) safePath(root, `${dir}/${entry.name}`);
    }
  }
  const catalog = loadSkillsets(root);
  const profiles = loadProfiles(root);
  for (const id of catalog.definitions.keys()) resolveSkillsets(catalog, { skillsets: [id] });
  for (const id of profiles.keys()) resolveProfiles(catalog, profiles, { names: [id] });
  if (defaultProfile && !profiles.has(defaultProfile) && defaultProfile !== 'all') throw new Error(`Unknown default profile: ${defaultProfile}`);
  if (defaultProfile) {
    for (const item of resolveProfiles(catalog, profiles, { names: [defaultProfile] }).skills) {
      if (item.installed !== true || !item.path) throw new Error(`Default profile skill is not installed: ${item.id}`);
      readFileSync(safePath(root, item.path));
    }
  }
}
