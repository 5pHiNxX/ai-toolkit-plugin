import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync, fsyncSync } from 'node:fs';
import { join } from 'node:path';
import { parseUniqueJson } from './scripts/unique-json.mjs';

export function projectSelection(directory) {
  const root = realpathSync(directory);
  const folder = join(root, '.opencode');
  const file = join(folder, 'ai-toolkit.json');
  let snapshot;
  let folderIdentity;
  const same = (a, b) => a.dev === b.dev && a.ino === b.ino;
  const sameVersion = (a, b) => same(a, b) && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
  const sameSnapshot = (a, b) => a === undefined || b === undefined
    ? a === b : a.text === b.text && sameVersion(a.info, b.info);

  function checkFolder() {
    const info = lstatSync(folder, { throwIfNoEntry: false });
    if (!info) {
      if (folderIdentity) throw new Error(`Project directory changed: ${folder}`);
      return false;
    }
    if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(folder) !== folder || (folderIdentity && !same(info, folderIdentity))) {
      throw new Error(`Unsafe or changed project directory: ${folder}`);
    }
    folderIdentity ??= info;
    return true;
  }

  function read() {
    if (!checkFolder()) return undefined;
    const info = lstatSync(file, { throwIfNoEntry: false, bigint: true });
    if (!info) return undefined;
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) throw new Error(`Unsafe project selection: ${file}`);
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if (!sameVersion(info, fstatSync(fd, { bigint: true }))) throw new Error(`Project selection changed: ${file}`);
      const text = readFileSync(fd, 'utf8');
      const after = fstatSync(fd, { bigint: true });
      const pathInfo = lstatSync(file, { throwIfNoEntry: false, bigint: true });
      if (!pathInfo || !sameVersion(info, after) || !sameVersion(info, pathInfo)) throw new Error(`Project selection changed: ${file}`);
      checkFolder();
      return { text, info: after };
    } finally { closeSync(fd); }
  }

  function load() {
    snapshot = read();
    return snapshot === undefined ? undefined : parseUniqueJson(snapshot.text.replace(/^\uFEFF/u, ''), file);
  }

  function create(value) {
    if (snapshot !== undefined || read() !== undefined) throw new Error(`Project selection already exists: ${file}`);
    if (!checkFolder()) mkdirSync(folder, { recursive: false });
    checkFolder();
    const text = `${JSON.stringify(value, null, 2)}\n`;
    const fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o666);
    let written;
    try { writeFileSync(fd, text); fsyncSync(fd); written = fstatSync(fd, { bigint: true }); } finally { closeSync(fd); }
    checkFolder();
    const created = read();
    if (!created || !same(written, created.info) || created.text !== text ||
        written.size !== created.info.size || written.mtimeNs !== created.info.mtimeNs) {
      throw new Error(`Project selection changed externally: ${file}`);
    }
    snapshot = created;
  }

  function save(value) {
    if (snapshot === undefined || !sameSnapshot(read(), snapshot)) throw new Error(`Project selection changed externally: ${file}`);
    const text = `${JSON.stringify(value, null, 2)}\n`;
    const temporary = join(folder, `.ai-toolkit-${randomUUID()}.tmp`);
    let created = false;
    try {
      const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
      created = true;
      let written;
      try { writeFileSync(fd, text); fsyncSync(fd); written = fstatSync(fd, { bigint: true }); } finally { closeSync(fd); }
      if (!sameSnapshot(read(), snapshot)) throw new Error(`Project selection changed externally: ${file}`);
      checkFolder();
      // Another process can still replace the file between this check and rename.
      renameSync(temporary, file);
      created = false;
      checkFolder();
      const saved = read();
      if (!saved || !same(written, saved.info) || saved.text !== text ||
          written.size !== saved.info.size || written.mtimeNs !== saved.info.mtimeNs) {
        throw new Error(`Project selection changed externally: ${file}`);
      }
      snapshot = saved;
    } finally {
      if (created) {
        try { if (checkFolder()) unlinkSync(temporary); } catch { /* Leave an orphan rather than follow a changed directory. */ }
      }
    }
  }

  return { load, create, save };
}
