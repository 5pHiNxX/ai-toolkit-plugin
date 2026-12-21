// Prepublication harness. This file is intentionally not run by the test suite.
// node test/opencode-smoke.mjs <absolute-nonexistent-sandbox> [absolute-opencode-executable]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const input = process.argv[2];
const executable = process.argv[3];
if ((process.argv.length !== 3 && process.argv.length !== 4) || !input || !path.isAbsolute(input) || existsSync(input) ||
    (executable !== undefined && (!path.isAbsolute(executable) || !existsSync(executable) ||
      (process.platform === 'win32' && !/\.exe$/i.test(executable))))) {
  throw new Error('Provide an absolute, non-existent sandbox with an existing parent and optionally an absolute OpenCode executable path.');
}
const parent = await realpath(path.dirname(input));
const sandbox = path.join(parent, path.basename(input));
await mkdir(sandbox); // exclusive: never reuse or clean up somebody else's files
const dir = (...parts) => path.join(sandbox, ...parts);
for (const name of ['artifacts', 'consumer', 'home', 'config', 'data', 'cache', 'state', 'tmp', 'appdata', 'localappdata', 'programdata', 'project', 'catalog', 'logs']) {
  await mkdir(dir(name));
}
await writeFile(dir('npmrc'), '', { flag: 'wx' });
await writeFile(dir('global-npmrc'), '', { flag: 'wx' });

// Do not inherit credentials, proxy settings, OPENCODE*, npm_config_*, or user config.
const env = {
  PATH: process.env.PATH ?? '',
  HOME: dir('home'),
  USERPROFILE: dir('home'),
  XDG_CONFIG_HOME: dir('config'),
  XDG_DATA_HOME: dir('data'),
  XDG_CACHE_HOME: dir('cache'),
  XDG_STATE_HOME: dir('state'),
  TMPDIR: dir('tmp'),
  TEMP: dir('tmp'),
  TMP: dir('tmp'),
  APPDATA: dir('appdata'),
  LOCALAPPDATA: dir('localappdata'),
  ProgramData: dir('programdata'),
  npm_config_userconfig: dir('npmrc'),
  npm_config_globalconfig: dir('global-npmrc'),
  npm_config_cache: dir('cache', 'npm'),
};
for (const key of ['SystemRoot', 'SystemDrive', 'WINDIR', 'ComSpec', 'PATHEXT']) {
  if (process.env[key]) env[key] = process.env[key];
}
for (const [key, value] of Object.entries(env)) {
  if (['PATH', 'SystemRoot', 'SystemDrive', 'WINDIR', 'ComSpec', 'PATHEXT'].includes(key)) continue;
  assert.ok(value.startsWith(sandbox + path.sep), `Non-isolated ${key}`);
}
// npm's project-level npmrc takes precedence over userconfig; never read it.
if (existsSync(path.join(repo, '.npmrc'))) throw new Error('Refusing to run: source repository has a project .npmrc.');

const pathEntries = env.PATH.split(path.delimiter).filter(Boolean);
function findExecutable(name) {
  const candidates = process.platform === 'win32' ? [`${name}.exe`] : [name];
  for (const entry of pathEntries) for (const candidate of candidates) {
    const file = path.resolve(entry, candidate);
    if (existsSync(file)) return file;
  }
  throw new Error(`Cannot find ${name} executable on PATH`);
}
// Invoke npm's JavaScript entry directly on Windows rather than shelling through npm.cmd.
function npmCommand() {
  if (process.platform !== 'win32') return { command: findExecutable('npm'), prefix: [] };
  for (const folder of [path.dirname(process.execPath), ...pathEntries]) {
    const cli = path.resolve(folder, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (existsSync(cli)) return { command: process.execPath, prefix: [cli] };
  }
  throw new Error('Cannot locate npm-cli.js alongside node.exe or in PATH.');
}
const npm = npmCommand();
const opencode = executable ?? findExecutable('opencode');
// This synthetic credential protects the loopback server and is not inherited.
env.OPENCODE_PASSWORD = 'isolated-smoke-only';
env.OPENCODE_LOG_LEVEL = 'DEBUG';
env.OPENCODE_DISABLE_MODELS_FETCH = '1';
const report = { sandbox, repo, isolation: env, commands: [], checks: [], gaps: ['TUI interaction not tested', 'Published npm package and CLI plugin-add gate not tested'] };
await writeFile(dir('logs', 'isolation.json'), JSON.stringify(report, null, 2));
console.log(`Sandbox: ${sandbox}\nIsolation and command evidence: ${dir('logs')}`);

function commandRecord(command, args, cwd) {
  report.commands.push({ command, args, cwd });
  console.log(`Command: ${JSON.stringify([command, ...args])}\n  cwd: ${cwd}`);
}
async function run(command, args, { cwd, log, timeout = 120000 }) {
  commandRecord(command, args, cwd);
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '', timedOut = false;
  const append = (current, chunk) => (current + chunk.toString()).slice(-4_000_000);
  child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
  child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
  } finally {
    clearTimeout(timer);
    await writeFile(dir('logs', `${log}.stdout`), stdout);
    await writeFile(dir('logs', `${log}.stderr`), stderr);
  }
  if (timedOut || result.code !== 0) throw new Error(`${log} failed: ${JSON.stringify({ ...result, timedOut })}; see logs`);
  return stdout;
}

async function jsonFile(name, value) {
  const file = dir(...name.split('/'));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}
async function validateDebugPaths(output) {
  const expected = ['home', 'data', 'cache', 'config', 'state', 'tmp', 'bin', 'log', 'repos', 'db'];
  const values = {};
  for (const line of output.trim().split(/\r?\n/)) {
    const match = line.match(/^([a-z]+)\s+(.+?)\s*$/);
    if (!match || !expected.includes(match[1]) || Object.hasOwn(values, match[1])) throw new Error(`Unknown debug paths format: ${line}`);
    const value = match[2];
    if (!path.isAbsolute(value)) throw new Error(`Non-absolute debug path: ${line}`);
    const relative = path.relative(sandbox, value);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`Debug path outside sandbox: ${line}`);
    }
    // Resolve the nearest existing parent as well, so links cannot escape the sandbox.
    let existing = value;
    while (!existsSync(existing)) {
      const next = path.dirname(existing);
      if (next === existing) throw new Error(`Cannot resolve debug path: ${line}`);
      existing = next;
    }
    const resolved = await realpath(existing);
    const realRelative = path.relative(sandbox, resolved);
    if (realRelative === '..' || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative)) {
      throw new Error(`Redirected debug path outside sandbox: ${line}`);
    }
    values[match[1]] = value;
  }
  for (const key of expected) if (!values[key]) throw new Error(`Missing debug path: ${key}`);
  for (const key of ['home', 'data', 'cache', 'config', 'state', 'tmp']) {
    const relative = path.relative(dir(key), values[key]);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`Unexpected ${key} root: ${values[key]}`);
    }
  }
  return values;
}
async function fixture() {
  await jsonFile('catalog/ai-toolkit.catalog.json', { version: 1, id: 'smoke', defaultProfile: 'minimal' });
  await jsonFile('catalog/.runtime/skill-inventory.json', { diagnostics: [], skills: [{
    id: 'sample', name: 'sample', description: 'Sample', descriptionCharacters: 6,
    sourceType: 'custom', installed: true, path: 'skills/sample/SKILL.md',
  }] });
  await jsonFile('catalog/skillsets/taxonomy.json', { version: 1, categories: [] });
  await jsonFile('catalog/skillsets/assignments.json', { version: 1, assignments: [] });
  await mkdir(dir('catalog', 'skillsets', 'definitions'), { recursive: true });
  await jsonFile('catalog/profiles/minimal.json', { schemaVersion: 1, name: 'minimal', description: 'Minimal', skillsets: [], include: ['sample'] });
  await mkdir(dir('catalog', 'skills', 'sample'), { recursive: true });
  await writeFile(dir('catalog', 'skills', 'sample', 'SKILL.md'), '---\nname: sample\ndescription: Sample\n---\nSample body\n', { flag: 'wx' });
  await mkdir(dir('catalog', 'agents'));
  await writeFile(dir('catalog', 'agents', 'catalog-writer.md'), '---\ndescription: Synthetic writer\nmode: primary\nmodel: openai/example#high\npermissions:\n  - action: edit\n    resource: "*"\n    effect: deny\n---\nWrite carefully.\n', { flag: 'wx' });
}

async function serve(label, installed, options, checks, { registerAgents = false, phase } = {}) {
  const config = dir('config', 'opencode');
  await mkdir(config, { recursive: true });
  await writeFile(path.join(config, 'opencode.json'), JSON.stringify({ plugins: [{ package: installed, options }] }, null, 2));
  const args = ['serve', '--hostname', '127.0.0.1', '--port', '0'];
  const childEnv = registerAgents ? { ...env, AI_TOOLKIT_REGISTER_AGENTS: '1' } : env;
  const scope = registerAgents ? 'AI_TOOLKIT_REGISTER_AGENTS=1 for this server process only' : 'catalog agent registration not opted in';
  report.commands.push({ label, environment: scope });
  console.log(`${label}: ${scope}`);
  commandRecord(opencode, args, dir('project'));
  const child = spawn(opencode, args, { cwd: dir('project'), env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '', base;
  const exited = new Promise(resolve => {
    child.once('error', error => resolve({ error: error.message }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  child.stdout.on('data', chunk => { stdout = (stdout + chunk.toString()).slice(-4_000_000); });
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4_000_000); });
  let requestNumber = 0;
  try {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const match = (stdout + '\n' + stderr).match(/https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/i);
      if (match && Number(match[1]) > 0) {
        base = `http://127.0.0.1:${match[1]}`;
        break;
      }
      const outcome = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve(null), 100))]);
      if (outcome) throw new Error(`OpenCode exited before reporting its port: ${JSON.stringify(outcome)}`);
    }
    if (!base) throw new Error('OpenCode did not report its private loopback port within 30 seconds.');
    async function request(route, input, timeout = 10000) {
      const url = new URL(route, base);
      url.searchParams.set('location[directory]', dir('project'));
      const response = await fetch(url, {
        method: input === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${env.OPENCODE_PASSWORD}`).toString('base64')}`,
          ...(input === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(input === undefined ? {} : { body: JSON.stringify({ input }) }),
        signal: AbortSignal.timeout(timeout), redirect: 'error',
      });
      const chunks = [];
      let size = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 1_000_000) throw new Error(`${route}: response exceeded 1 MB`);
          chunks.push(chunk);
        }
      }
      const body = Buffer.concat(chunks).toString('utf8');
      const evidence = { timestamp: new Date().toISOString(), route, status: response.status, body };
      await writeFile(dir('logs', `${label}-${String(++requestNumber).padStart(3, '0')}-${route.split('/').pop()}.json`), JSON.stringify(evidence, null, 2));
      if (!response.ok) throw new Error(`${route}: HTTP ${response.status}: ${body.slice(0, 1000)}`);
      return JSON.parse(body);
    }
    const diagnostics = await Promise.allSettled([
      request('/api/config'),
      request('/api/location'),
      request('/api/plugin'),
    ]);
    phase.diagnostics = diagnostics.map((result, index) => ({
      route: ['/api/config', '/api/location', '/api/plugin'][index],
      status: result.status,
      ...(result.status === 'rejected' ? { error: String(result.reason) } : {}),
    }));
    let plugins = diagnostics[2].status === 'fulfilled' ? diagnostics[2].value : undefined;
    if (diagnostics.some(result => result.status === 'rejected')) throw new Error('Diagnostic API request failed; see phase diagnostics and logs.');
    phase.pluginSamples = [];
    function recordSample(value) {
      if (!Array.isArray(value?.data)) throw new Error('Invalid plugin inventory response.');
      const states = value.data.map(({ id, state }) => ({ id, state }));
      phase.pluginSamples.push({ timestamp: new Date().toISOString(), states });
      phase.pluginListEmpty = states.length === 0;
      if (states.some(({ state }) => state?.status === 'failed')) throw new Error('Plugin inventory reports a failed plugin; see recorded sample.');
    }
    recordSample(plugins);
    const readinessDeadline = Date.now() + 10000;
    while (phase.pluginListEmpty && phase.pluginSamples.length < 10 && Date.now() < readinessDeadline) {
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, Math.max(0, readinessDeadline - Date.now()))));
      const remaining = readinessDeadline - Date.now();
      if (remaining <= 0) break;
      plugins = await request('/api/plugin', undefined, remaining);
      recordSample(plugins);
    }
    phase.readinessCompleted = true;
    await checks(request, plugins);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const stopped = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve(null), 5000))]);
    if (!stopped) {
      child.kill('SIGKILL');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
    }
    await writeFile(dir('logs', `${label}-serve.stdout`), stdout);
    await writeFile(dir('logs', `${label}-serve.stderr`), stderr);
  }
}

try {
  report.opencodeVersion = (await run(opencode, ['--version'], { cwd: dir('project'), log: 'opencode-version', timeout: 30000 })).trim();
  if (!report.opencodeVersion) throw new Error('OpenCode version output is empty.');
  console.log(`OpenCode: ${report.opencodeVersion}`);
  const pathsOutput = await run(opencode, ['debug', 'paths'], { cwd: dir('project'), log: 'opencode-paths', timeout: 30000 });
  report.debugPaths = await validateDebugPaths(pathsOutput);
  report.checks.push('OpenCode debug paths are all contained in the sandbox.');
  const packArgs = ['pack', '--json', '--ignore-scripts', '--pack-destination', dir('artifacts')];
  const packed = JSON.parse(await run(npm.command, [...npm.prefix, ...packArgs], { cwd: repo, log: 'npm-pack' }));
  assert.equal(packed.length, 1);
  const info = packed[0];
  assert.equal(path.basename(info.filename), info.filename);
  const rootFiles = new Set(['package.json', 'README.md', 'LICENSE', 'LICENSE.md', 'server.js', 'rpc.js', 'tui.tsx',
    'catalog-source.mjs', 'catalog-agents.mjs', 'core.mjs', 'preflight.mjs', 'project-selection.mjs', 'sidebar-state.mjs', 'ui.mjs']);
  const scriptFiles = new Set(['unique-json.mjs', 'skillset.mjs', 'skill-selectors.mjs', 'skill-lock-identity.mjs',
    'skill-classification.mjs', 'profile.mjs', 'generate-skillsets.mjs']);
  for (const { path: file } of info.files) {
    const allowed = rootFiles.has(file) ||
      (file.startsWith('scripts/') && scriptFiles.has(file.slice('scripts/'.length)));
    assert.ok(allowed, `Unexpected packed file (catalogs and test data are forbidden): ${file}`);
  }
  for (const required of ['package.json', 'server.js', 'rpc.js', 'catalog-agents.mjs']) {
    assert.ok(info.files.some(file => file.path === required), `Missing packed file: ${required}`);
  }
  assert.ok(!info.files.some(({ path: file }) => file.startsWith('agents/')), 'Plugin package must not include agent definitions');
  report.checks.push('Packed files match the plugin allowlist and exclude agents, catalogs and test data.');
  const archive = dir('artifacts', info.filename);
  report.package = { name: info.name, version: info.version, archive, sha256: createHash('sha256').update(await readFile(archive)).digest('hex'), files: info.files.map(file => file.path) };
  console.log(`Package: ${info.name}@${info.version}\nSHA-256: ${report.package.sha256}\nFiles:\n${report.package.files.join('\n')}`);
  const installArgs = ['install', '--prefix', dir('consumer'), '--ignore-scripts', '--no-audit', '--no-fund', '--registry', 'https://registry.npmjs.org', archive];
  await run(npm.command, [...npm.prefix, ...installArgs], { cwd: dir('consumer'), log: 'npm-install' });
  const installed = dir('consumer', 'node_modules', 'ai-toolkit-plugin');
  const installedManifest = JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8'));
  assert.equal(installedManifest.name, 'ai-toolkit-plugin');
  assert.equal(installedManifest.name, info.name);
  assert.equal(installedManifest.version, info.version);
  report.checks.push('Installed package identity and version match the packed package.');
  await fixture();
  report.phases = [];
  const first = { name: 'no-catalog-native-path', specifier: installed, status: 'pending' };
  report.phases.push(first);
  try {
    await serve('no-catalog', installed, {}, async (request, plugins) => {
    assert.ok(plugins.data.some(plugin => plugin.id === 'ai-toolkit' && plugin.state?.status === 'active'), 'Toolkit plugin must be active');
    const agents = await request('/api/agent');
    assert.ok(!agents.data.some(agent => agent.id === 'orchestrator'), 'No plugin agent may register without a catalog');
    const { output } = await request('/api/rpc/ai-toolkit/list', {});
    assert.match(output.catalogMessage, /catalog.*(path|configure)/i);
    assert.deepEqual(output.skills, []);
    assert.deepEqual(output.agents, []);
    report.checks.push('No catalog: no plugin agents, even with registration opted in; RPC reports actionable catalog status.');
    }, { registerAgents: true, phase: first });
    first.status = 'passed';
  } catch (error) {
    first.status = 'failed';
    first.error = error.stack ?? String(error);
  }
  const compare = first.readinessCompleted === true && first.pluginListEmpty === true;
  const second = { name: compare ? 'no-catalog-file-url-diagnostic' : 'local-catalog-native-path',
    specifier: compare ? pathToFileURL(installed).href : installed, status: 'pending' };
  report.phases.push(second);
  try {
    await serve(compare ? 'no-catalog-file-url' : 'local-catalog', second.specifier,
      compare ? {} : { catalog: { path: dir('catalog') } }, async (request, plugins) => {
    assert.ok(plugins.data.some(plugin => plugin.id === 'ai-toolkit' && plugin.state?.status === 'active'), 'Toolkit plugin must be active');
    if (compare) {
      const { output } = await request('/api/rpc/ai-toolkit/list', {});
      assert.match(output.catalogMessage, /catalog.*(path|configure)/i);
      assert.deepEqual(output.skills, []);
      report.checks.push('File URL diagnostic: plugin active without a catalog; catalog workflow not tested.');
      return;
    }
    const managedId = 'catalog-writer';
    const agents = await request('/api/agent');
    assert.ok(!agents.data.some(agent => agent.id === managedId), 'Catalog agents start unselected');
    const agentOn = (await request('/api/rpc/ai-toolkit/toggle', { kind: 'agent', id: managedId })).output;
    assert.equal(agentOn.agents.find(agent => agent.id === managedId)?.active, true);
    const afterOn = await request('/api/agent');
    assert.deepEqual(afterOn.data.find(agent => agent.id === managedId).model, { providerID: 'openai', id: 'example', variant: 'high' });
    const defaultView = (await request('/api/rpc/ai-toolkit/setDefaultAgent', { id: managedId })).output;
    assert.equal(defaultView.defaultAgent, managedId);
    assert.equal((await request('/api/agent')).data[0].id, managedId);
    const agentOff = (await request('/api/rpc/ai-toolkit/toggle', { kind: 'agent', id: managedId })).output;
    assert.equal(agentOff.agents.find(agent => agent.id === managedId)?.active, false);
    assert.equal(agentOff.defaultAgent, null);
    const afterOff = await request('/api/agent');
    assert.ok(!afterOff.data.some(agent => agent.id === managedId), 'Managed agent must be removed after disabling');
    await request('/api/rpc/ai-toolkit/toggle', { kind: 'agent', id: managedId });
    await request('/api/rpc/ai-toolkit/setDefaultAgent', { id: managedId });
    const { output } = await request('/api/rpc/ai-toolkit/list', {});
    assert.ok(output.skills.some(skill => skill.id === 'sample' && skill.active));
    assert.ok(!output.catalogMessage);
    assert.equal(output.toolkitSkillCount, 1);
    const skills = await request('/api/skill');
    assert.ok(skills.data.some(skill => skill.id === 'sample'), 'Sample skill must be registered');
    const disabled = (await request('/api/rpc/ai-toolkit/toggle', { kind: 'skill', id: 'sample' })).output;
    assert.ok(disabled.selection.excluded.includes('sample'));
    assert.equal(disabled.toolkitSkillCount, 0);
    const enabled = (await request('/api/rpc/ai-toolkit/toggle', { kind: 'skill', id: 'sample' })).output;
    assert.ok(!enabled.selection.excluded.includes('sample'));
    assert.equal(enabled.toolkitSkillCount, 1);
    const profileOff = (await request('/api/rpc/ai-toolkit/toggle', { kind: 'profile', id: 'minimal' })).output;
    assert.ok(!profileOff.selection.profiles.includes('minimal'));
    const profileOn = (await request('/api/rpc/ai-toolkit/toggle', { kind: 'profile', id: 'minimal' })).output;
    assert.ok(profileOn.selection.profiles.includes('minimal'));
    const saved = (await request('/api/rpc/ai-toolkit/saveProjectSelection', {})).output;
    assert.equal(saved.selectionSource, 'project');
    const selection = JSON.parse(await readFile(dir('project', '.opencode', 'ai-toolkit.json'), 'utf8'));
    assert.equal(selection.catalogId, 'smoke');
    assert.deepEqual(selection.agents, [managedId]);
    assert.equal(selection.defaultAgent, managedId);
    report.checks.push(`Explicit catalog: sample skill and minimal profile toggled and exported; ${managedId} toggled off/on with process-only opt-in.`);
    }, { registerAgents: !compare, phase: second });
    second.status = 'passed';
  } catch (error) {
    second.status = 'failed';
    second.error = error.stack ?? String(error);
  }
  if (!compare && second.status === 'passed') {
    const restored = { name: 'project-selection-reload', specifier: installed, status: 'pending' };
    report.phases.push(restored);
    try {
      await serve('project-selection-reload', installed, { catalog: { path: dir('catalog') } }, async (request) => {
        const view = (await request('/api/rpc/ai-toolkit/list', {})).output;
        assert.equal(view.selectionSource, 'project');
        assert.equal(view.defaultAgent, 'catalog-writer');
        assert.equal(view.agents.find((item) => item.id === 'catalog-writer')?.active, true);
        assert.equal((await request('/api/agent')).data[0].id, 'catalog-writer');
        report.checks.push('Project agent selection and default survive a new OpenCode server.');
      }, { registerAgents: true, phase: restored });
      restored.status = 'passed';
    } catch (error) {
      restored.status = 'failed';
      restored.error = error.stack ?? String(error);
    }
  }
  if (compare) report.gaps.push('Local-catalog and agent opt-in workflow not tested during file URL comparison');
  report.success = first.status === 'passed' && second.status === 'passed' && !compare && report.phases[2]?.status === 'passed';
  if (!report.success) process.exitCode = 1;
} catch (error) {
  report.success = false;
  report.error = error.stack ?? String(error);
  process.exitCode = 1;
} finally {
  await writeFile(dir('logs', 'report.json'), JSON.stringify(report, null, 2));
  console.log(`Results: ${dir('logs', 'report.json')}\nGaps: ${report.gaps.join('; ')}`);
}
