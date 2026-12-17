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
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) return undefined;
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error(`Unsafe project selection: ${file}`);
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if (!same(info, fstatSync(fd))) throw new Error(`Project selection changed: ${file}`);
      const value = readFileSync(fd, 'utf8');
      checkFolder();
      return value;
    } finally { closeSync(fd); }
  }

  function load() {
    snapshot = read();
    return snapshot === undefined ? undefined : parseUniqueJson(snapshot.replace(/^\uFEFF/u, ''), file);
  }

  function create(value) {
    if (snapshot !== undefined || read() !== undefined) throw new Error(`Project selection already exists: ${file}`);
    if (!checkFolder()) mkdirSync(folder, { recursive: false });
    checkFolder();
    const text = `${JSON.stringify(value, null, 2)}\n`;
    writeFileSync(file, text, { flag: 'wx' });
    checkFolder();
    snapshot = text;
  }

  function save(value) {
    if (snapshot === undefined || read() !== snapshot) throw new Error(`Project selection changed externally: ${file}`);
    const text = `${JSON.stringify(value, null, 2)}\n`;
    const temporary = join(folder, `.ai-toolkit-${randomUUID()}.tmp`);
    let created = false;
    try {
      const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
      created = true;
      try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
      if (read() !== snapshot) throw new Error(`Project selection changed externally: ${file}`);
      checkFolder();
      renameSync(temporary, file);
      created = false;
      checkFolder();
      snapshot = text;
    } finally {
      if (created) {
        try { if (checkFolder()) unlinkSync(temporary); } catch { /* Leave an orphan rather than follow a changed directory. */ }
      }
    }
  }

  return { load, create, save };
}
