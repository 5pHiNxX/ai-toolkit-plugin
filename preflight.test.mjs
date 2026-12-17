import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { preflightCatalog } from './preflight.mjs';

test('preflight rejects inventory paths escaping the catalog before resolving definitions', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'toolkit-preflight-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.runtime'));
  writeFileSync(join(root, '.runtime', 'skill-inventory.json'), JSON.stringify({ skills: [{ path: '../SKILL.md', installed: true }] }));
  await assert.rejects(preflightCatalog({ root, id: 'test' }), /unsafe|outside/i);
});
