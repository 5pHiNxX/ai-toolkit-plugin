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
