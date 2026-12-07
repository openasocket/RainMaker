'use strict';
// Zero-dependency shared filesystem safety primitives: symlink refusal,
// bounded regular-file reads, plain-object JSON parsing, exclusive atomic writes,
// and safe tree copies without following symlinks.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DARWIN_SYSTEM_SYMLINKS = new Set(['/var', '/tmp', '/etc']);

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function samePath(a, b) {
  if (process.platform === 'win32') {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function assertNotSymlinkIfExists(targetPath, label = 'path') {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw new Error(`Invalid ${label}: empty path`);
  }
  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlinked ${label}: ${targetPath}`);
  }
  return st;
}

function assertNoAncestorSymlinks(targetPath, label = 'path', stopDir = null) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw new Error(`Invalid ${label}: empty path`);
  }
  const MAX_ANCESTOR_DEPTH = 128;
  const resolved = path.resolve(targetPath);
  const resolvedStop = stopDir ? path.resolve(stopDir) : null;

  const chain = [];
  let cur = resolved;
  while (true) {
    chain.push(cur);
    if (chain.length > MAX_ANCESTOR_DEPTH) {
      throw new Error(`Refusing excessive ancestor path depth for ${label}: ${resolved}`);
    }
    if (resolvedStop && samePath(cur, resolvedStop)) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  chain.reverse();

  for (let i = 0; i < chain.length; i += 1) {
    const entry = chain[i];
    const isLeaf = i === chain.length - 1;
    if (process.platform === 'darwin' && !isLeaf && DARWIN_SYSTEM_SYMLINKS.has(entry)) {
      continue;
    }
    assertNotSymlinkIfExists(entry, label);
  }
  return resolved;
}

function assertNoSymlinksInTree(rootPath, label = 'directory tree', options = {}) {
  if (typeof rootPath !== 'string' || !rootPath.trim()) {
    throw new Error(`Invalid ${label}: empty path`);
  }
  const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 0 ? options.maxDepth : 64;
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : 50000;
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000;
  const deadline = Date.now() + timeoutMs;
  const seenDirs = new Set();
  let entriesVisited = 0;

  const resolvedRoot = path.resolve(rootPath);
  const stack = [{ p: resolvedRoot, depth: 0 }];
  let rootStat = null;

  while (stack.length > 0) {
    const { p: cur, depth } = stack.pop();
    entriesVisited += 1;
    if (entriesVisited > maxEntries) {
      throw new Error(`Refusing excessive directory entries (>${maxEntries}) in ${label}: ${resolvedRoot}`);
    }
    if ((entriesVisited & 255) === 0 && Date.now() > deadline) {
      throw new Error(`Timed out walking ${label} after ${timeoutMs}ms: ${resolvedRoot}`);
    }
    if (depth > maxDepth) {
      throw new Error(`Refusing excessive directory depth (>${maxDepth}) in ${label}: ${cur}`);
    }

    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        if (cur === resolvedRoot) return null;
        continue;
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlinked nested entry in ${label}: ${cur}`);
    }
    if (cur === resolvedRoot) rootStat = st;
    if (st.isDirectory()) {
      if (st.dev !== undefined && st.ino !== undefined && st.ino !== 0) {
        const dirKey = `${st.dev}:${st.ino}`;
        if (seenDirs.has(dirKey)) {
          throw new Error(`Refusing directory cycle in ${label}: ${cur}`);
        }
        seenDirs.add(dirKey);
      }
      const entries = fs.readdirSync(cur);
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        stack.push({ p: path.join(cur, entries[i]), depth: depth + 1 });
      }
    }
  }
  return rootStat;
}

function copyTreeNoFollow(srcPath, destPath, label = 'tree', stopDir = null) {
  assertNoAncestorSymlinks(destPath, label, stopDir);
  assertNoSymlinksInTree(srcPath, label);
  assertNoSymlinksInTree(destPath, label);
  fs.cpSync(srcPath, destPath, { recursive: true, force: true, dereference: false });
}

function readRegularFileBounded(filePath, maxBytes, label = 'file', stopDir = null) {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new Error(`Invalid maxBytes for ${label}: ${maxBytes}`);
  }
  const resolved = assertNoAncestorSymlinks(filePath, label, stopDir);
  const lstat = fs.lstatSync(resolved);
  if (lstat.isSymbolicLink()) {
    throw new Error(`Refusing symlinked ${label}: ${resolved}`);
  }
  if (!lstat.isFile()) {
    throw new Error(`Refusing non-regular ${label}: ${resolved}`);
  }
  if (lstat.size > maxBytes) {
    throw new Error(`${label} exceeds ${maxBytes} bytes: ${resolved}`);
  }

  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(resolved, flags);
  try {
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile()) {
      throw new Error(`Refusing non-regular ${label}: ${resolved}`);
    }
    if (fstat.size > maxBytes) {
      throw new Error(`${label} exceeds ${maxBytes} bytes: ${resolved}`);
    }

    const chunkSize = Math.min(65536, maxBytes + 1);
    const buf = Buffer.allocUnsafe(chunkSize);
    const chunks = [];
    let total = 0;

    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, chunkSize, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new Error(`${label} exceeds ${maxBytes} bytes: ${resolved}`);
      }
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function readPlainJsonObjectBounded(filePath, maxBytes, label = 'JSON file', stopDir = null) {
  const raw = readRegularFileBounded(filePath, maxBytes, label, stopDir);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid ${label} (${filePath}): ${err.message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid ${label} (${filePath}): root must be a plain JSON object`);
  }
  return parsed;
}

const WINDOWS_RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function renameNoFollowCrossPlatform(tmpPath, resolved, label) {
  if (process.platform !== 'win32') {
    assertNotSymlinkIfExists(resolved, label);
    fs.renameSync(tmpPath, resolved);
    return;
  }
  const waitBuf = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const existing = assertNotSymlinkIfExists(resolved, label);
    if (existing && existing.isDirectory()) {
      fs.renameSync(tmpPath, resolved);
      return;
    }
    try {
      fs.renameSync(tmpPath, resolved);
      return;
    } catch (err) {
      if (!err || !WINDOWS_RETRYABLE_RENAME_CODES.has(err.code) || attempt === 7) throw err;
      Atomics.wait(waitBuf, 0, 0, 10 * (attempt + 1));
    }
  }
}

function writeAtomicNoFollow(filePath, content, options = {}) {
  const label = options.label || 'file';
  const mode = options.mode !== undefined ? options.mode : 0o600;
  const dirMode = options.dirMode !== undefined ? options.dirMode : 0o700;
  const stopDir = options.stopDir !== undefined ? options.stopDir : null;

  const resolved = assertNoAncestorSymlinks(filePath, label, stopDir);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true, mode: dirMode });

  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(resolved)}.${process.pid}.${Date.now()}.${rand}.tmp`);
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(tmpPath, flags, mode);

  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  let fdClosed = false;
  try {
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    try {
      fs.fsyncSync(fd);
    } catch (err) {
      if (!err || (err.code !== 'EINVAL' && err.code !== 'EPERM' && err.code !== 'ENOSYS')) {
        throw err;
      }
    }
    fs.closeSync(fd);
    fdClosed = true;

    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, mode);
    }
    renameNoFollowCrossPlatform(tmpPath, resolved, label);
  } catch (err) {
    if (!fdClosed) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try {
      const tmpSt = fs.lstatSync(tmpPath);
      if (!tmpSt.isSymbolicLink() && tmpSt.isFile()) {
        fs.unlinkSync(tmpPath);
      }
    } catch { /* ignore */ }
    throw err;
  }
}

function appendLineNoFollow(filePath, line, options = {}) {
  const label = options.label || 'file';
  const mode = options.mode !== undefined ? options.mode : 0o600;
  const dirMode = options.dirMode !== undefined ? options.dirMode : 0o700;
  const stopDir = options.stopDir !== undefined ? options.stopDir : null;

  const resolved = assertNoAncestorSymlinks(filePath, label, stopDir);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true, mode: dirMode });

  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(resolved, flags, mode);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`Refusing non-regular ${label}: ${resolved}`);
    }
    const buf = Buffer.isBuffer(line) ? line : Buffer.from(String(line), 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = {
  DARWIN_SYSTEM_SYMLINKS,
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoAncestorSymlinks,
  assertNoSymlinksInTree,
  copyTreeNoFollow,
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  writeAtomicNoFollow,
  appendLineNoFollow,
};
