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

test('preflight rejects malformed catalog agents before activating a catalog', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'toolkit-agents-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['.runtime', 'agents']) mkdirSync(join(root, dir));
  writeFileSync(join(root, '.runtime/skill-inventory.json'), '{"skills":[]}');
  writeFileSync(join(root, 'agents/bad.md'), '---\ndescription: Bad\nmode: invalid\n---\nBody');
  await assert.rejects(preflightCatalog({ root }), /agent metadata/i);
});

test('preflight rejects unsupported agent fields and invalid model references', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'toolkit-agents-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'agents'));
  const file = join(root, 'agents/writer.md');
  for (const metadata of [
    'description: Writer\nmodel: invalid',
    'description: Writer\nmode: primary\nunknown: true',
    'description: Writer\ndescription: Duplicate',
    'description: Writer\npermissions:\n  - action: edit\n    resource: "*"\n    effect: maybe',
  ]) {
    writeFileSync(file, `---\n${metadata}\n---\nWrite.`);
    await assert.rejects(preflightCatalog({ root }), /agent (?:metadata|yaml)/i);
  }
});
