import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectSelection } from './project-selection.mjs';

test('refuses writes after the project selection directory is replaced', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'toolkit-write-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, '.opencode');
  mkdirSync(folder);
  const file = join(folder, 'ai-toolkit.json');
  writeFileSync(file, '{"old":true}');
  const project = projectSelection(root);
  project.load();
  renameSync(folder, join(root, 'old-directory'));
  mkdirSync(folder);
  writeFileSync(file, '{"old":true}');
  assert.throws(() => project.save({ changed: true }), /changed|unsafe/i);
  assert.equal(readFileSync(file, 'utf8'), '{"old":true}');
});

test('rejects project file ABA even when the original bytes return', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'toolkit-aba-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.opencode'));
  const file = join(root, '.opencode/ai-toolkit.json');
  const original = `${JSON.stringify({ value: 'original' }, null, 2)}\n`;
  writeFileSync(file, original);
  const first = projectSelection(root);
  const second = projectSelection(root);
  first.load();
  second.load();
  second.save({ value: 'changed' });
  second.save({ value: 'original' });
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.throws(() => first.save({ value: 'stale' }), /changed externally/i);
  assert.throws(() => first.save({ value: 'still stale' }), /changed externally/i);
  assert.equal(readFileSync(file, 'utf8'), original);
});
