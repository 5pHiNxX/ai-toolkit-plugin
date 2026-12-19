import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, opendir, readFile, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const MAX_ARCHIVE = 32 * 1024 * 1024;
const MAX_EXPANDED = 128 * 1024 * 1024;
const MAX_FILES = 10000;
const MAX_FILE = 16 * 1024 * 1024;
const MAX_CACHE_CANDIDATES = 32;
const MAX_NODES = 20000;
const MAX_DEPTH = 32;
const MAX_PATH = 1024;
const sha = data => createHash('sha256').update(data).digest('hex');
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function isLocalAbsolutePath(value, platform = process.platform) {
  if (typeof value !== 'string' || value.includes('\0')) return false;
  if (platform === 'win32') {
    return /^[a-zA-Z]:[\\/]/.test(value) && path.win32.isAbsolute(value) &&
      path.win32.normalize(value).length > 3 && !value.startsWith('\\\\');
  }
  return value.startsWith('/') && !value.startsWith('//') && path.posix.normalize(value) !== '/';
}

async function ensurePrivateDirectory(dir) {
  const parsed = path.parse(dir);
  let current = parsed.root;
  for (const part of dir.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { await mkdir(current, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe cache directory');
  }
}

async function durableWrite(file, data) {
  const handle = await open(file, 'wx', 0o600);
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
}

async function syncDirectory(dir) {
  let handle;
  try { handle = await open(dir, 'r'); await handle.sync(); } catch { /* Not supported on every platform. */ }
  finally { if (handle) await handle.close(); }
}

async function descriptor(root, expectedId) {
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Catalog root must be a directory');
  const manifestPath = path.join(root, 'ai-toolkit.catalog.json');
  const file = await lstat(manifestPath);
  if (!file.isFile() || file.isSymbolicLink() || file.size > 65536) throw new Error('Invalid catalog manifest');
  const data = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!data || Array.isArray(data) || typeof data !== 'object' ||
      Object.keys(data).some(k => !['version', 'id', 'defaultProfile'].includes(k)) ||
      data.version !== 1 || typeof data.id !== 'string' || !namePattern.test(data.id) ||
      (data.defaultProfile !== undefined && (typeof data.defaultProfile !== 'string' || !namePattern.test(data.defaultProfile))) ||
      (expectedId !== undefined && data.id !== expectedId)) throw new Error('Invalid catalog manifest');
  return { root: await realpath(root), id: data.id, ...(data.defaultProfile === undefined ? {} : { defaultProfile: data.defaultProfile }) };
}

async function checkValidate(value, validate) {
  if (validate !== undefined) {
    if (typeof validate !== 'function') throw new TypeError('validate must be a function');
    await validate(value);
  }
  return value;
}

function source(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('Invalid release URL'); }
  const parts = u.pathname.split('/');
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.port || u.username || u.password ||
      u.search || u.hash || parts.length !== 7 || parts[3] !== 'releases' || parts[4] !== 'download' ||
      ![parts[1], parts[2], parts[5], parts[6]].every(x => /^[A-Za-z0-9._-]+$/.test(x) && x !== '.' && x !== '..') ||
      !parts[6].toLowerCase().endsWith('.zip')) throw new Error('Only public GitHub release ZIP URLs are supported');
  return `${parts[1].toLowerCase()}/${parts[2].toLowerCase()}/${parts[6].toLowerCase()}`;
}

function redirectAllowed(url) {
  const u = new URL(url);
  return u.protocol === 'https:' && !u.port && !u.username && !u.password &&
    ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com'].includes(u.hostname);
}

async function download(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    let current = url;
    for (let i = 0; i < 5; i++) {
      const response = await fetch(current, { redirect: 'manual', signal: controller.signal, credentials: 'omit' });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new Error('Missing redirect location');
        const next = new URL(location, current).href;
        if (!redirectAllowed(next)) throw new Error('Untrusted release redirect');
        if (new URL(next).hostname === 'github.com') source(next);
        current = next;
        continue;
      }
      if (!response.ok || !response.body) throw new Error(`Release download failed (${response.status})`);
      const length = response.headers.get('content-length');
      if (length && (!/^\d+$/.test(length) || Number(length) > MAX_ARCHIVE)) throw new Error('Release archive too large');
      const chunks = [];
      let total = 0;
      for await (const chunk of response.body) {
        total += chunk.length;
        if (total > MAX_ARCHIVE) throw new Error('Release archive too large');
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, total);
    }
    throw new Error('Too many release redirects');
  } finally { clearTimeout(timer); }
}

function safeEntry(name) {
  if (!name || name.length > MAX_PATH || name.includes('\\') || name.startsWith('/') || name.includes('\0')) throw new Error('Unsafe archive path');
  const directory = name.endsWith('/');
  const segments = (directory ? name.slice(0, -1) : name).split('/');
  if (segments.length > MAX_DEPTH) throw new Error('Archive path depth limit exceeded');
  if (segments.some(s => !s || s.length > 255 || s === '.' || s === '..' || /[<>:"|?*\x00-\x1f]/.test(s) ||
      /[. ]$/.test(s) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(s))) throw new Error('Unsafe archive path');
  if (segments[0] === '.runtime') {
    if (!(segments.length === 1 && directory) &&
        !(segments.length === 2 && segments[1] === 'skill-inventory.json' && !directory)) throw new Error('Unexpected runtime archive content');
  } else if (['skills', 'skillsets', 'profiles', 'external-skills', 'agents'].includes(segments[0])) {
    if (segments.length === 1 && !directory) throw new Error('Invalid catalog directory');
  } else if (segments.length !== 1 || directory ||
      !/^(?:ai-toolkit\.catalog\.json|LICENSE(?:\.(?:txt|md))?|NOTICE(?:\.(?:txt|md))?)$/.test(segments[0])) {
    throw new Error('Unexpected catalog archive content');
  }
  return { segments, directory };
}

async function extract(buffer, root) {
  const { default: yauzl } = await import('yauzl');
  const zip = await new Promise((resolve, reject) => yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: true, strictFileNames: true, validateEntrySizes: true }, (err, file) => err ? reject(err) : resolve(file)));
  const names = new Map();
  let count = 0, total = 0;
  try {
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', async entry => {
        try {
          if (++count > MAX_FILES || entry.uncompressedSize > MAX_FILE || (total += entry.uncompressedSize) > MAX_EXPANDED ||
              entry.generalPurposeBitFlag & 1 || ![0, 8].includes(entry.compressionMethod)) throw new Error('Archive limits exceeded or unsupported entry');
          const { segments, directory } = safeEntry(entry.fileName);
          if (names.size + segments.length > MAX_NODES) throw new Error('Archive node limit exceeded');
          const host = entry.versionMadeBy >>> 8;
          if (![0, 3, 10].includes(host) || (entry.externalFileAttributes & 0x408) ||
              (!directory && (entry.externalFileAttributes & 0x10)) ||
              entry.extraFields.some(field => [0x000d, 0x756e].includes(field.id))) throw new Error('Unsupported archive file metadata');
          const mode = entry.externalFileAttributes >>> 16;
          const type = mode & 0o170000;
          if (type && type !== (directory ? 0o040000 : 0o100000)) throw new Error('Archive links and special files are forbidden');
          for (let i = 1; i <= segments.length; i++) {
            const exact = segments.slice(0, i).join('/');
            const key = exact.normalize('NFC').toLowerCase();
            const prior = names.get(key);
            if (prior && (prior.exact !== exact || (i === segments.length && prior.explicit))) throw new Error('Duplicate or aliased archive path');
            if (prior && prior.file) throw new Error('Archive file used as directory');
            if (!prior) names.set(key, { exact, explicit: i === segments.length, file: i === segments.length && !directory });
            else if (i === segments.length) { prior.explicit = true; prior.file = !directory; }
          }
          const dest = path.join(root, ...segments);
          if (directory) await mkdir(dest, { recursive: true, mode: 0o700 });
          else {
            await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
            const stream = await new Promise((ok, fail) => zip.openReadStream(entry, (err, input) => err ? fail(err) : ok(input)));
            await pipeline(stream, createWriteStream(dest, { flags: 'wx', mode: 0o600 }));
          }
          zip.readEntry();
        } catch (error) { reject(error); }
      });
      zip.readEntry();
    });
  } finally { zip.close(); }
}

async function limitedNames(dir) {
  const names = [];
  for await (const entry of await opendir(dir)) {
    if (names.length >= MAX_NODES) throw new Error('Cache tree limit exceeded');
    names.push(entry.name);
  }
  return names.sort();
}

async function equalTrees(a, b, limits = { entries: 0, bytes: 0 }, depth = 0) {
  if (depth > MAX_DEPTH) return false;
  const [aRoot, bRoot] = await Promise.all([lstat(a), lstat(b)]);
  if (!aRoot.isDirectory() || !bRoot.isDirectory() || aRoot.isSymbolicLink() || bRoot.isSymbolicLink()) return false;
  const aa = await limitedNames(a), bb = await limitedNames(b);
  if ((limits.entries += aa.length) > MAX_NODES || bb.length > MAX_NODES) return false;
  if (JSON.stringify(aa) !== JSON.stringify(bb)) return false;
  for (const name of aa) {
    const ap = path.join(a, name), bp = path.join(b, name);
    const [as, bs] = await Promise.all([lstat(ap), lstat(bp)]);
    if (as.isSymbolicLink() || bs.isSymbolicLink()) return false;
    if (as.isDirectory() && bs.isDirectory()) { if (!await equalTrees(ap, bp, limits, depth + 1)) return false; }
    else if (!as.isFile() || !bs.isFile() || as.size !== bs.size || as.size > MAX_FILE ||
      (limits.bytes += as.size) > MAX_EXPANDED || sha(await readFile(ap)) !== sha(await readFile(bp))) return false;
  }
  return true;
}

async function candidate(buffer, dir, id, validate) {
  const root = path.join(dir, 'root');
  await mkdir(root, { mode: 0o700 });
  await extract(buffer, root);
  return checkValidate(await descriptor(root, id), validate);
}

async function readArchive(dir) {
  const directory = await lstat(dir);
  const archive = path.join(dir, 'archive.zip');
  const info = await lstat(archive);
  if (!directory.isDirectory() || directory.isSymbolicLink() ||
      !info.isFile() || info.isSymbolicLink() || info.size > MAX_ARCHIVE) throw new Error('Invalid cached archive');
  return readFile(archive);
}

async function writeActivation(base, entry) {
  const marker = path.join(base, 'activation.json');
  try {
    const info = await lstat(marker);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unsafe activation record');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temp = path.join(base, `.activation-${randomUUID()}`);
  try {
    await durableWrite(temp, JSON.stringify({ version: 1, digest: entry.digest, entry: path.basename(entry.full) }));
    await rename(temp, marker);
    await syncDirectory(base);
  } finally { await rm(temp, { force: true }); }
}

async function readActivation(base) {
  try {
    const marker = path.join(base, 'activation.json');
    const info = await lstat(marker);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return undefined;
    const data = JSON.parse(await readFile(marker, 'utf8'));
    if (data.version !== 1 || typeof data.digest !== 'string' || !/^[a-f0-9]{64}$/.test(data.digest) ||
        typeof data.entry !== 'string' ||
        !(data.entry === data.digest || new RegExp(`^${data.digest}-[a-f0-9-]{36}$`).test(data.entry))) return undefined;
    return { digest: data.digest, full: path.join(base, data.entry) };
  } catch { return undefined; }
}

async function cacheEntries(base) {
  const entries = [];
  const directory = await opendir(base);
  let scanned = 0;
  for await (const entry of directory) {
    if (++scanned > MAX_FILES) break;
    const match = /^([a-f0-9]{64})(?:-[a-f0-9-]{36})?$/.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    const full = path.join(base, entry.name);
    try {
      const info = await lstat(full);
      if (info.isDirectory() && !info.isSymbolicLink()) entries.push({ digest: match[1], full, time: info.mtimeMs });
    } catch { /* An entry may disappear during another process's cleanup. */ }
  }
  return entries.sort((a, b) => b.time - a.time);
}

async function verifiedCached(entry, base, id, validate) {
  let temp;
  try {
    const bytes = await readArchive(entry.full);
    if (sha(bytes) !== entry.digest) return undefined;
    temp = await mkdtemp(path.join(base, '.verify-'));
    await candidate(bytes, temp, id, validate);
    let intact = false;
    try { intact = await equalTrees(path.join(temp, 'root'), path.join(entry.full, 'root')); } catch { /* Rebuild from the verified archive. */ }
    if (intact) return { result: await checkValidate(await descriptor(path.join(entry.full, 'root'), id), validate), entry };
    await durableWrite(path.join(temp, 'archive.zip'), bytes);
    const repaired = { digest: entry.digest, full: path.join(base, `${entry.digest}-${randomUUID()}`) };
    await rename(temp, repaired.full);
    temp = undefined;
    await syncDirectory(base);
    return { result: await checkValidate(await descriptor(path.join(repaired.full, 'root'), id), validate), entry: repaired };
  } catch { return undefined; }
  finally { if (temp) await rm(temp, { recursive: true, force: true }); }
}

export async function resolveCatalog(options = {}, { cacheDir, validate } = {}) {
  const config = options.catalog;
  if (config === undefined) return undefined;
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid catalog configuration');
  if ('path' in config) {
    if (Object.keys(config).some(k => !['path', 'legacy'].includes(k)) || typeof config.path !== 'string' ||
        !isLocalAbsolutePath(config.path) || (config.legacy !== undefined && typeof config.legacy !== 'boolean')) throw new Error('Catalog path must be local and absolute');
    if (!config.legacy) return checkValidate(await descriptor(config.path), validate);
    const root = await realpath(config.path);
    for (const name of ['skills', 'skillsets', 'profiles']) {
      const info = await lstat(path.join(root, name));
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid legacy catalog');
    }
    return checkValidate({ root, id: 'ai-toolkit', defaultProfile: 'minimal' }, validate);
  }
  if (Object.keys(config).some(k => !['id', 'url', 'sha256'].includes(k)) || typeof config.id !== 'string' ||
      !namePattern.test(config.id) || typeof config.url !== 'string' || typeof config.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(config.sha256)) throw new Error('Invalid remote catalog configuration');
  const identity = source(config.url);
  if (!isLocalAbsolutePath(cacheDir)) throw new Error('A local absolute user cache directory is required');
  await ensurePrivateDirectory(path.resolve(cacheDir));
  const cacheRoot = await realpath(cacheDir);
  const base = path.join(cacheRoot, `catalog-${sha(`${config.id}\0${identity}`)}`);
  await ensurePrivateDirectory(base);
  const baseInfo = await lstat(base);
  if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink()) throw new Error('Invalid catalog cache');
  for (const entry of (await cacheEntries(base)).filter(entry => entry.digest === config.sha256).slice(0, MAX_CACHE_CANDIDATES)) {
    const verified = await verifiedCached(entry, base, config.id, validate);
    if (verified) {
      await writeActivation(base, verified.entry);
      return verified.result;
    }
  }
  let stage;
  let failure;
  try {
    const bytes = await download(config.url);
    if (sha(bytes) !== config.sha256) throw new Error('Release checksum mismatch');
    stage = await mkdtemp(path.join(base, '.stage-'));
    await candidate(bytes, stage, config.id, validate);
    await durableWrite(path.join(stage, 'archive.zip'), bytes);
    const target = path.join(base, `${config.sha256}-${randomUUID()}`);
    await rename(stage, target);
    stage = undefined;
    await syncDirectory(base);
    const result = await checkValidate(await descriptor(path.join(target, 'root'), config.id), validate);
    await writeActivation(base, { digest: config.sha256, full: target });
    return result;
  } catch (error) { failure = error; }
  finally { if (stage) await rm(stage, { recursive: true, force: true }); }

  const last = await readActivation(base);
  if (last && last.digest !== config.sha256) {
    const verified = await verifiedCached(last, base, config.id, validate);
    if (verified) {
      if (verified.entry.full !== last.full) await writeActivation(base, verified.entry);
      verified.result.warning = `Pinned catalog release could not be loaded: ${failure.message}. Using the last verified cached release.`;
      return verified.result;
    }
  }
  throw failure;
}
