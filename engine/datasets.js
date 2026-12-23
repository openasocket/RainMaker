#!/usr/bin/env node
'use strict';

// RainMaker offline dataset catalog, SHA-256-verified enclave store,
// atomic local mirror importer, Crew CLI bridge, and <= 8192-byte JSON query engine.
// Zero external npm dependencies, zero network I/O, shell: false everywhere.

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoAncestorSymlinks,
  assertNoSymlinksInTree,
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  writeAtomicNoFollow,
} = require('../lib/fs-safe');
const {
  crewConfigDir,
  findExecutableOnPath,
} = require('../hooks/tooling');
const {
  sanitizeText,
} = require('../hooks/ledger');
const {
  encodeToon,
  capToonPayload,
  parseOutputFormatFlag,
} = require('./toon-format');

const MAX_STDOUT_BYTES = 8192;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_DATASET_FILE_BYTES = 32 * 1024 * 1024;
const DEFAULT_QUERY_LIMIT = 20;
const MAX_QUERY_LIMIT = 500;
const CREW_TIMEOUT_MS = 5000;
const CREW_MAX_BUFFER = 1024 * 1024;

const DATASET_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const REMOTE_SOURCE_RE = /^([a-z][a-z0-9+.-]*:\/\/|git@|\/\/)/i;
const FORBIDDEN_FILTER_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

const SCRUBBED_ENV_KEYS = Object.freeze([
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
  'GIT_SSH_COMMAND',
  'GIT_EXEC_PATH',
  'GIT_EXTERNAL_DIFF',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
]);
const SCRUBBED_ENV_SET = new Set(SCRUBBED_ENV_KEYS);

// Metadata-only catalog descriptors (zero inline dataset tables or rows).
const DATASET_CATALOG = Object.freeze([
  Object.freeze({
    id: 'litellm-model-pricing',
    title: 'LiteLLM Model Pricing',
    owner: 'crew-shared',
    format: 'json',
    defaultFile: 'model_prices.json',
    primaryKey: 'model',
    enclaveAllowed: true,
    description: 'Crew shared LLM per-token input, output, and cached token pricing dataset.',
    fields: Object.freeze([
      'model',
      'provider',
      'input_cost_per_token',
      'output_cost_per_token',
      'cache_read_input_token_cost',
      'max_input_tokens',
      'max_output_tokens',
    ]),
  }),
  Object.freeze({
    id: 'us-census-naics-bls',
    title: 'US Census NAICS & BLS Benchmarks',
    owner: 'rainmaker',
    format: 'jsonl',
    defaultFile: 'data.jsonl',
    primaryKey: 'naics',
    enclaveAllowed: true,
    description: 'US Census NAICS establishment counts and BLS occupation/wage reference tables for TAM/SAM/SOM sizing.',
    fields: Object.freeze([
      'naics',
      'industry',
      'establishments',
      'employment',
      'median_wage_usd',
      'year',
    ]),
  }),
  Object.freeze({
    id: 'saas-pricing-benchmarks',
    title: 'SaaS Pricing & Retention Benchmarks',
    owner: 'rainmaker',
    format: 'jsonl',
    defaultFile: 'data.jsonl',
    primaryKey: 'segment',
    enclaveAllowed: true,
    description: 'SaaS conversion, ARPU, NRR, logo churn, and tier-packaging reference benchmarks.',
    fields: Object.freeze([
      'segment',
      'acv_band',
      'conversion_rate',
      'arpu_usd',
      'nrr_pct',
      'logo_churn_pct',
      'pricing_model',
    ]),
  }),
  Object.freeze({
    id: 'sec-edgar-snapshots',
    title: 'SEC EDGAR CompanyFacts Snapshots',
    owner: 'rainmaker',
    format: 'jsonl',
    defaultFile: 'data.jsonl',
    primaryKey: 'cik',
    enclaveAllowed: true,
    description: 'SEC EDGAR companyfacts revenue, gross margin, and R&D spend benchmark snapshots.',
    fields: Object.freeze([
      'cik',
      'ticker',
      'company',
      'fiscal_year',
      'revenue_usd',
      'gross_margin_pct',
      'rd_spend_usd',
    ]),
  }),
]);

const CATALOG_BY_ID = new Map(DATASET_CATALOG.map((entry) => [entry.id, entry]));

function createCodedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function buildScrubbedEnv(env = process.env) {
  const src = env && typeof env === 'object' ? env : {};
  const clean = {};
  for (const key of Object.keys(src)) {
    const upper = key.toUpperCase();
    if (SCRUBBED_ENV_SET.has(upper) || upper.startsWith('DYLD_') || upper.startsWith('LD_')) continue;
    clean[key] = src[key];
  }
  return clean;
}

function isEnclaveEnabled(env = process.env, flag = false) {
  if (flag) return true;
  const raw = env && typeof env === 'object' ? env.CREW_ENCLAVE : undefined;
  const norm = String(raw || '').trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on';
}

function isSubPath(targetPath, baseDir) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveStopDir(targetPath, cwd) {
  if (!cwd) return null;
  const resolvedCwd = path.resolve(cwd);
  return isSubPath(targetPath, resolvedCwd) ? resolvedCwd : null;
}

function classifyFsError(err, fallbackCode = 'DATASET_IO_ERROR') {
  if (err && typeof err.code === 'string' && (
    err.code === 'PATH_TRAVERSAL_REFUSED' ||
    err.code === 'SYMLINK_REFUSED' ||
    err.code === 'UNKNOWN_DATASET' ||
    err.code === 'DATASET_NOT_SYNCED' ||
    err.code === 'CHECKSUM_MISMATCH' ||
    err.code === 'MANIFEST_INVALID' ||
    err.code === 'ENCLAVE_NETWORK_REFUSED' ||
    err.code === 'REMOTE_SOURCE_REFUSED' ||
    err.code === 'CLI_ARG_ERROR'
  )) {
    return err;
  }
  if (err && (err.code === 'ELOOP' || /Refusing symlinked|Refusing non-regular/i.test(err.message || ''))) {
    return createCodedError(err.message, 'SYMLINK_REFUSED');
  }
  return createCodedError(err ? err.message : 'Unknown dataset error', fallbackCode);
}

function assertNoPathTraversal(raw, label = 'path') {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw createCodedError(`Invalid ${label}: must be a non-empty string`, 'PATH_TRAVERSAL_REFUSED');
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    throw createCodedError(`Invalid ${label}: contains control characters`, 'PATH_TRAVERSAL_REFUSED');
  }
  const normalized = raw.replace(/\\/g, '/');
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw createCodedError(`Refusing path traversal in ${label}: ${raw}`, 'PATH_TRAVERSAL_REFUSED');
  }
  return raw;
}

function validateDatasetId(datasetId) {
  if (typeof datasetId !== 'string' || !datasetId.trim()) {
    throw createCodedError('Missing dataset id', 'UNKNOWN_DATASET');
  }
  const trimmed = datasetId.trim();
  assertNoPathTraversal(trimmed, 'dataset id');
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    throw createCodedError(`Refusing path separators in dataset id: ${trimmed}`, 'PATH_TRAVERSAL_REFUSED');
  }
  if (!DATASET_ID_RE.test(trimmed)) {
    throw createCodedError(`Invalid dataset id: ${trimmed}`, 'UNKNOWN_DATASET');
  }
  const descriptor = CATALOG_BY_ID.get(trimmed);
  if (!descriptor) {
    throw createCodedError(`Unknown dataset id: ${trimmed}`, 'UNKNOWN_DATASET');
  }
  return descriptor;
}

function validateVersionId(version) {
  if (typeof version !== 'string' || !version.trim()) {
    throw createCodedError('Invalid dataset version: empty', 'MANIFEST_INVALID');
  }
  const trimmed = version.trim();
  assertNoPathTraversal(trimmed, 'dataset version');
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\')) {
    throw createCodedError(`Refusing unsafe dataset version: ${trimmed}`, 'PATH_TRAVERSAL_REFUSED');
  }
  if (!VERSION_ID_RE.test(trimmed)) {
    throw createCodedError(`Invalid dataset version identifier: ${trimmed}`, 'MANIFEST_INVALID');
  }
  return trimmed;
}

function resolveContainedPath(baseDir, relPath, label = 'dataset path') {
  assertNoPathTraversal(relPath, label);
  const trimmed = relPath.trim();
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw createCodedError(`Refusing non-relative ${label}: ${trimmed}`, 'PATH_TRAVERSAL_REFUSED');
  }
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, trimmed);
  if (!isSubPath(resolved, resolvedBase) || resolved === resolvedBase) {
    throw createCodedError(`Refusing ${label} escaping base directory: ${trimmed}`, 'PATH_TRAVERSAL_REFUSED');
  }
  try {
    assertNoAncestorSymlinks(resolved, label, resolvedBase);
    assertNotSymlinkIfExists(resolved, label);
  } catch (err) {
    throw classifyFsError(err, 'SYMLINK_REFUSED');
  }
  return resolved;
}

function resolveDatasetsRoot(env = process.env, { checkSymlinks = true } = {}) {
  const crewDir = path.resolve(crewConfigDir(env));
  const root = path.join(crewDir, 'datasets');
  if (checkSymlinks) {
    try {
      assertNoAncestorSymlinks(root, 'datasets root');
      assertNotSymlinkIfExists(root, 'datasets root');
    } catch (err) {
      throw classifyFsError(err, 'SYMLINK_REFUSED');
    }
  }
  return root;
}

function resolveDatasetDir(datasetId, env = process.env) {
  const descriptor = validateDatasetId(datasetId);
  const datasetsRoot = resolveDatasetsRoot(env, { checkSymlinks: true });
  const datasetDir = path.join(datasetsRoot, descriptor.id);
  if (!isSubPath(datasetDir, datasetsRoot) || datasetDir === datasetsRoot) {
    throw createCodedError(`Dataset directory escapes root: ${descriptor.id}`, 'PATH_TRAVERSAL_REFUSED');
  }
  try {
    assertNoAncestorSymlinks(datasetDir, 'dataset directory', datasetsRoot);
    const st = assertNotSymlinkIfExists(datasetDir, 'dataset directory');
    if (st && !st.isDirectory()) {
      throw createCodedError(`Dataset path is not a directory: ${datasetDir}`, 'SYMLINK_REFUSED');
    }
  } catch (err) {
    throw classifyFsError(err, 'SYMLINK_REFUSED');
  }
  return { descriptor, datasetsRoot, datasetDir };
}

function readRegularBufferBounded(filePath, maxBytes, label = 'file', stopDir = null) {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new Error(`Invalid maxBytes for ${label}: ${maxBytes}`);
  }
  let resolved;
  try {
    resolved = assertNoAncestorSymlinks(filePath, label, stopDir);
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      throw createCodedError(`Refusing symlinked ${label}: ${resolved}`, 'SYMLINK_REFUSED');
    }
    if (!lstat.isFile()) {
      throw createCodedError(`Refusing non-regular ${label}: ${resolved}`, 'SYMLINK_REFUSED');
    }
    if (lstat.size > maxBytes) {
      throw createCodedError(`${label} exceeds ${maxBytes} bytes: ${resolved}`, 'MANIFEST_INVALID');
    }

    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(resolved, flags);
    try {
      const fstat = fs.fstatSync(fd);
      if (!fstat.isFile()) {
        throw createCodedError(`Refusing non-regular ${label}: ${resolved}`, 'SYMLINK_REFUSED');
      }
      if (fstat.size > maxBytes) {
        throw createCodedError(`${label} exceeds ${maxBytes} bytes: ${resolved}`, 'MANIFEST_INVALID');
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
          throw createCodedError(`${label} exceeds ${maxBytes} bytes: ${resolved}`, 'MANIFEST_INVALID');
        }
        chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
      }
      return Buffer.concat(chunks, total);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') throw err;
    throw classifyFsError(err, 'DATASET_IO_ERROR');
  }
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function normalizeSha256(raw, label = 'sha256') {
  if (typeof raw !== 'string' || !SHA256_RE.test(raw.trim())) {
    throw createCodedError(`Invalid SHA-256 digest in ${label}`, 'MANIFEST_INVALID');
  }
  return raw.trim().toLowerCase();
}

function normalizeManifestRelPath(raw, label = 'manifest file path') {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw createCodedError(`Invalid file path entry in ${label}`, 'MANIFEST_INVALID');
  }
  const relPath = raw.trim().replace(/\\/g, '/');
  assertNoPathTraversal(relPath, label);
  if (path.isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath) || relPath.startsWith('/')) {
    throw createCodedError(`Refusing non-relative file path in ${label}: ${relPath}`, 'PATH_TRAVERSAL_REFUSED');
  }
  const normalized = path.posix.normalize(relPath).replace(/^\.\//, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
    throw createCodedError(`Refusing unsafe relative file path in ${label}: ${raw}`, 'PATH_TRAVERSAL_REFUSED');
  }
  return normalized;
}

function normalizeManifestFiles(obj, label = 'manifest') {
  if (!isPlainObject(obj)) {
    throw createCodedError(`Invalid ${label}: must be a JSON object`, 'MANIFEST_INVALID');
  }

  const out = [];
  const seen = new Map();

  const pushEntry = (relPathRaw, shaRaw, bytesRaw) => {
    const relPath = normalizeManifestRelPath(relPathRaw, `${label} file path`);
    const sha256 = normalizeSha256(shaRaw, `${label} (${relPath})`);
    let bytes = null;
    if (bytesRaw !== undefined && bytesRaw !== null) {
      if (!Number.isInteger(bytesRaw) || bytesRaw < 0) {
        throw createCodedError(`Invalid byte length in ${label} (${relPath})`, 'MANIFEST_INVALID');
      }
      bytes = bytesRaw;
    }
    if (seen.has(relPath)) {
      const prev = seen.get(relPath);
      if (prev.sha256 !== sha256 || (bytes !== null && prev.bytes !== null && prev.bytes !== bytes)) {
        throw createCodedError(`Conflicting checksum entries for ${relPath} in ${label}`, 'MANIFEST_INVALID');
      }
      return;
    }
    const item = { path: relPath, sha256, ...(bytes !== null ? { bytes } : {}) };
    seen.set(relPath, item);
    out.push(item);
  };

  if (Array.isArray(obj.files)) {
    for (const entry of obj.files) {
      if (!isPlainObject(entry)) {
        throw createCodedError(`Invalid file descriptor in ${label}`, 'MANIFEST_INVALID');
      }
      pushEntry(entry.path || entry.file, entry.sha256, entry.bytes);
    }
  } else if (isPlainObject(obj.files)) {
    for (const [relPath, val] of Object.entries(obj.files)) {
      if (typeof val === 'string') {
        pushEntry(relPath, val, null);
      } else if (isPlainObject(val)) {
        pushEntry(relPath, val.sha256, val.bytes);
      } else {
        throw createCodedError(`Invalid file entry for ${relPath} in ${label}`, 'MANIFEST_INVALID');
      }
    }
  } else if ((obj.file || obj.entryFile) && obj.sha256) {
    pushEntry(obj.file || obj.entryFile, obj.sha256, obj.bytes);
  } else if (isPlainObject(obj.checksums)) {
    for (const [relPath, val] of Object.entries(obj.checksums)) {
      if (typeof val === 'string') {
        pushEntry(relPath, val, null);
      } else if (isPlainObject(val)) {
        pushEntry(relPath, val.sha256, val.bytes);
      } else {
        throw createCodedError(`Invalid checksum entry for ${relPath} in ${label}`, 'MANIFEST_INVALID');
      }
    }
  }

  return out;
}

function parseSha256SumsText(rawText) {
  const entries = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line);
    if (!m) {
      throw createCodedError('Malformed line in SHA256SUMS manifest', 'MANIFEST_INVALID');
    }
    const relPath = m[2].trim().replace(/^\.\//, '');
    entries.push({ path: relPath, sha256: m[1].toLowerCase() });
  }
  return entries;
}

function readJsonStrictSymlink(filePath, maxBytes, label, stopDir = null) {
  try {
    return readPlainJsonObjectBounded(filePath, maxBytes, label, stopDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') throw err;
    const classified = classifyFsError(err, 'MANIFEST_INVALID');
    if (classified.code === 'SYMLINK_REFUSED') throw classified;
    throw createCodedError(classified.message, 'MANIFEST_INVALID');
  }
}

function verifyDataset(datasetId, options = {}) {
  const env = options.env || process.env;
  const { descriptor, datasetDir } = resolveDatasetDir(datasetId, env);
  const currentPath = path.join(datasetDir, 'current.json');

  let currentStat;
  try {
    assertNoAncestorSymlinks(currentPath, 'current.json', datasetDir);
    currentStat = assertNotSymlinkIfExists(currentPath, 'current.json');
  } catch (err) {
    throw classifyFsError(err, 'SYMLINK_REFUSED');
  }

  if (!currentStat) {
    return {
      ok: false,
      dataset: descriptor.id,
      synced: false,
      verified: false,
      status: 'unsynced',
      code: 'DATASET_NOT_SYNCED',
      version: null,
      entryFile: null,
      fileCount: 0,
      files: [],
    };
  }
  if (!currentStat.isFile()) {
    throw createCodedError(`Refusing non-regular current.json: ${currentPath}`, 'SYMLINK_REFUSED');
  }

  const current = readJsonStrictSymlink(currentPath, MAX_MANIFEST_BYTES, 'current.json', datasetDir);
  if (current.dataset !== undefined && current.dataset !== descriptor.id) {
    throw createCodedError(`Dataset mismatch in current.json: expected ${descriptor.id}, got ${current.dataset}`, 'MANIFEST_INVALID');
  }
  const version = validateVersionId(current.version);
  const versionDir = resolveContainedPath(datasetDir, version, 'dataset version directory');

  let versionStat;
  try {
    versionStat = fs.lstatSync(versionDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw createCodedError(`Missing dataset version directory for ${descriptor.id}@${version}`, 'MANIFEST_INVALID');
    }
    throw classifyFsError(err, 'DATASET_IO_ERROR');
  }
  if (versionStat.isSymbolicLink() || !versionStat.isDirectory()) {
    throw createCodedError(`Invalid dataset version directory: ${versionDir}`, 'SYMLINK_REFUSED');
  }
  try {
    assertNoSymlinksInTree(versionDir, 'dataset version directory');
  } catch (err) {
    throw classifyFsError(err, 'SYMLINK_REFUSED');
  }

  let manifestObj = null;
  const manifestPath = path.join(versionDir, 'manifest.json');
  let manifestExists = false;
  try {
    const mStat = assertNotSymlinkIfExists(manifestPath, 'dataset manifest.json');
    manifestExists = Boolean(mStat);
    if (mStat && !mStat.isFile()) {
      throw createCodedError(`Refusing non-regular manifest.json: ${manifestPath}`, 'SYMLINK_REFUSED');
    }
  } catch (err) {
    throw classifyFsError(err, 'SYMLINK_REFUSED');
  }

  if (current.manifestSha256 !== undefined && current.manifestSha256 !== null) {
    const expectedManifestSha = normalizeSha256(current.manifestSha256, 'current.json manifestSha256');
    if (!manifestExists) {
      throw createCodedError(`Missing pinned manifest.json for ${descriptor.id}@${version}`, 'CHECKSUM_MISMATCH');
    }
    const manifestBuf = readRegularBufferBounded(manifestPath, MAX_MANIFEST_BYTES, 'dataset manifest.json', versionDir);
    const actualManifestSha = sha256Buffer(manifestBuf);
    if (actualManifestSha !== expectedManifestSha) {
      throw createCodedError(
        `SHA-256 mismatch for ${descriptor.id}@${version} manifest.json (expected ${expectedManifestSha}, got ${actualManifestSha})`,
        'CHECKSUM_MISMATCH'
      );
    }
    try {
      manifestObj = JSON.parse(manifestBuf.toString('utf8'));
    } catch (err) {
      throw createCodedError(`Invalid manifest.json (${manifestPath}): ${err.message}`, 'MANIFEST_INVALID');
    }
    if (!isPlainObject(manifestObj)) {
      throw createCodedError('Invalid manifest.json: root must be a plain JSON object', 'MANIFEST_INVALID');
    }
  } else if (manifestExists) {
    manifestObj = readJsonStrictSymlink(manifestPath, MAX_MANIFEST_BYTES, 'dataset manifest.json', versionDir);
  }

  if (manifestObj && manifestObj.dataset !== undefined && manifestObj.dataset !== descriptor.id) {
    throw createCodedError(`Dataset mismatch in manifest.json: expected ${descriptor.id}, got ${manifestObj.dataset}`, 'MANIFEST_INVALID');
  }

  const pinnedMap = new Map();
  const registerPinned = (entries) => {
    for (const item of entries) {
      if (pinnedMap.has(item.path)) {
        const prev = pinnedMap.get(item.path);
        if (prev.sha256 !== item.sha256 || (item.bytes !== undefined && prev.bytes !== undefined && prev.bytes !== item.bytes)) {
          throw createCodedError(`Conflicting SHA-256 checksums for ${item.path} in ${descriptor.id}@${version}`, 'CHECKSUM_MISMATCH');
        }
        if (prev.bytes === undefined && item.bytes !== undefined) prev.bytes = item.bytes;
      } else {
        pinnedMap.set(item.path, { ...item });
      }
    }
  };

  if (current.files || current.checksums || (current.file && current.sha256) || (current.entryFile && current.sha256)) {
    registerPinned(normalizeManifestFiles(current, 'current.json'));
  }
  if (manifestObj) {
    registerPinned(normalizeManifestFiles(manifestObj, 'manifest.json'));
  }

  if (pinnedMap.size === 0) {
    throw createCodedError(`No SHA-256 pinned files found for ${descriptor.id}@${version}`, 'MANIFEST_INVALID');
  }

  const verifiedFiles = [];
  const verifiedBuffers = options.includeEntryBuffer ? new Map() : null;
  let totalBytes = 0;
  for (const pinned of pinnedMap.values()) {
    const filePath = resolveContainedPath(versionDir, pinned.path, 'dataset file');
    let fileBuf;
    try {
      fileBuf = readRegularBufferBounded(filePath, MAX_DATASET_FILE_BYTES, `dataset file (${pinned.path})`, versionDir);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw createCodedError(`Missing pinned dataset file ${pinned.path} in ${descriptor.id}@${version}`, 'CHECKSUM_MISMATCH');
      }
      throw err;
    }
    const actualSha = sha256Buffer(fileBuf);
    if (actualSha !== pinned.sha256) {
      throw createCodedError(
        `SHA-256 checksum mismatch for ${descriptor.id}@${version}:${pinned.path} (expected ${pinned.sha256}, got ${actualSha})`,
        'CHECKSUM_MISMATCH'
      );
    }
    if (pinned.bytes !== undefined && fileBuf.length !== pinned.bytes) {
      throw createCodedError(
        `Byte-length mismatch for ${descriptor.id}@${version}:${pinned.path} (expected ${pinned.bytes}, got ${fileBuf.length})`,
        'CHECKSUM_MISMATCH'
      );
    }
    if (verifiedBuffers) {
      verifiedBuffers.set(pinned.path, fileBuf);
    }
    totalBytes += fileBuf.length;
    verifiedFiles.push({
      path: pinned.path,
      sha256: actualSha,
      bytes: fileBuf.length,
    });
  }

  let entryRel = current.entryFile || (manifestObj && manifestObj.entryFile) || null;
  if (entryRel) {
    entryRel = normalizeManifestRelPath(String(entryRel), 'current.json entryFile');
    if (!pinnedMap.has(entryRel)) {
      throw createCodedError(`Entry file "${entryRel}" is not covered by SHA-256 pins`, 'CHECKSUM_MISMATCH');
    }
  } else {
    const fallbackFile =
      verifiedFiles.find((f) => f.path === descriptor.defaultFile) ||
      verifiedFiles.find((f) => /\.(jsonl?|ndjson)$/i.test(f.path)) ||
      verifiedFiles[0];
    entryRel = fallbackFile ? fallbackFile.path : null;
  }

  return {
    ok: true,
    dataset: descriptor.id,
    synced: true,
    verified: true,
    status: 'verified',
    version,
    versionDir,
    entryFile: entryRel,
    entryPath: entryRel ? resolveContainedPath(versionDir, entryRel, 'dataset entry file') : null,
    ...(options.includeEntryBuffer ? { entryBuffer: entryRel ? (verifiedBuffers.get(entryRel) || null) : null } : {}),
    importedAt: current.importedAt || (manifestObj && manifestObj.importedAt) || null,
    source: current.source || (manifestObj && manifestObj.source) || 'local',
    fileCount: verifiedFiles.length,
    totalBytes,
    files: verifiedFiles,
  };
}

function listDatasets() {
  return {
    ok: true,
    schemaVersion: 1,
    mode: 'list',
    count: DATASET_CATALOG.length,
    datasets: DATASET_CATALOG.map((d) => ({
      id: d.id,
      title: d.title,
      owner: d.owner,
      format: d.format,
      defaultFile: d.defaultFile,
      primaryKey: d.primaryKey,
      enclaveAllowed: d.enclaveAllowed,
      description: d.description,
      fields: [...d.fields],
    })),
  };
}

function getDatasetStatus(options = {}) {
  const env = options.env || process.env;
  const enclave = isEnclaveEnabled(env, options.enclave);
  const targetIds = options.dataset
    ? [validateDatasetId(options.dataset).id]
    : DATASET_CATALOG.map((d) => d.id);

  const datasetsRoot = resolveDatasetsRoot(env, { checkSymlinks: true });
  const statuses = [];
  let syncedCount = 0;
  let verifiedCount = 0;
  let tamperedCount = 0;

  for (const id of targetIds) {
    const desc = CATALOG_BY_ID.get(id);
    try {
      const res = verifyDataset(id, { env });
      if (res.synced) syncedCount += 1;
      if (res.verified) verifiedCount += 1;
      statuses.push({
        id: desc.id,
        owner: desc.owner,
        format: desc.format,
        enclaveAllowed: desc.enclaveAllowed,
        synced: res.synced,
        verified: res.verified,
        status: res.status,
        version: res.version,
        entryFile: res.entryFile,
        fileCount: res.fileCount,
        totalBytes: res.totalBytes || 0,
      });
    } catch (err) {
      if (err && err.code === 'SYMLINK_REFUSED') {
        throw err;
      }
      syncedCount += 1;
      tamperedCount += 1;
      statuses.push({
        id: desc.id,
        owner: desc.owner,
        format: desc.format,
        enclaveAllowed: desc.enclaveAllowed,
        synced: true,
        verified: false,
        status: 'tampered',
        code: err.code || 'CHECKSUM_MISMATCH',
        error: sanitizeText(err.message, 180),
      });
    }
  }

  return {
    ok: tamperedCount === 0,
    schemaVersion: 1,
    mode: 'status',
    enclave,
    datasetsRoot,
    totalDatasets: statuses.length,
    syncedCount,
    verifiedCount,
    tamperedCount,
    datasets: statuses,
  };
}

function readMirrorChecksumManifest(resolvedMirrorDir) {
  const jsonCandidates = ['manifest.json', 'checksums.json'];
  for (const candidate of jsonCandidates) {
    const candidatePath = resolveContainedPath(resolvedMirrorDir, candidate, `mirror ${candidate}`);
    let st;
    try {
      st = assertNotSymlinkIfExists(candidatePath, `mirror ${candidate}`);
    } catch (err) {
      throw classifyFsError(err, 'SYMLINK_REFUSED');
    }
    if (!st) continue;
    if (!st.isFile()) {
      throw createCodedError(`Mirror ${candidate} is not a regular file`, 'SYMLINK_REFUSED');
    }
    const rawBuf = readRegularBufferBounded(candidatePath, MAX_MANIFEST_BYTES, `mirror ${candidate}`, resolvedMirrorDir);
    let parsed;
    try {
      parsed = JSON.parse(rawBuf.toString('utf8'));
    } catch (err) {
      throw createCodedError(`Invalid mirror ${candidate}: ${err.message}`, 'MANIFEST_INVALID');
    }
    const entries = normalizeManifestFiles(parsed, `mirror ${candidate}`);
    return { manifestObj: parsed, rawBuf, entries, sourceName: candidate };
  }

  for (const sumName of ['SHA256SUMS', 'sha256sums.txt']) {
    const sumPath = resolveContainedPath(resolvedMirrorDir, sumName, `mirror ${sumName}`);
    let st;
    try {
      st = assertNotSymlinkIfExists(sumPath, `mirror ${sumName}`);
    } catch (err) {
      throw classifyFsError(err, 'SYMLINK_REFUSED');
    }
    if (!st) continue;
    if (!st.isFile()) {
      throw createCodedError(`Mirror ${sumName} is not a regular file`, 'SYMLINK_REFUSED');
    }
    const rawBuf = readRegularBufferBounded(sumPath, MAX_MANIFEST_BYTES, `mirror ${sumName}`, resolvedMirrorDir);
    const rawEntries = parseSha256SumsText(rawBuf.toString('utf8'));
    const entries = normalizeManifestFiles({ files: rawEntries }, `mirror ${sumName}`);
    return { manifestObj: {}, rawBuf, entries, sourceName: sumName };
  }

  throw createCodedError(
    'Mirror directory lacks manifest.json, checksums.json, or SHA256SUMS; refusing unverified mirror',
    'MANIFEST_INVALID'
  );
}

function importMirror(options = {}) {
  const env = options.env || process.env;
  const enclave = isEnclaveEnabled(env, options.enclave);
  const descriptor = validateDatasetId(options.dataset);
  const rawMirror = options.mirrorDir || options.mirrorPath || '';

  if (typeof rawMirror !== 'string' || !rawMirror.trim()) {
    throw createCodedError('Missing --import-mirror directory path', 'CLI_ARG_ERROR');
  }
  const trimmedMirror = rawMirror.trim();
  if (REMOTE_SOURCE_RE.test(trimmedMirror)) {
    throw createCodedError(
      enclave
        ? `Refusing remote mirror URL in --enclave mode: ${trimmedMirror}`
        : `Refusing remote URL in --import-mirror (local mirror directory only): ${trimmedMirror}`,
      enclave ? 'ENCLAVE_NETWORK_REFUSED' : 'REMOTE_SOURCE_REFUSED'
    );
  }

  const resolvedMirror = path.resolve(options.cwd || process.cwd(), trimmedMirror);
  let mirrorStat;
  try {
    assertNoAncestorSymlinks(resolvedMirror, 'mirror directory');
    mirrorStat = fs.lstatSync(resolvedMirror);
  } catch (err) {
    throw classifyFsError(err, 'DATASET_IO_ERROR');
  }
  if (mirrorStat.isSymbolicLink() || !mirrorStat.isDirectory()) {
    throw createCodedError(`Refusing non-directory or symlinked mirror: ${resolvedMirror}`, 'SYMLINK_REFUSED');
  }
  try {
    assertNoSymlinksInTree(resolvedMirror, 'mirror directory');
  } catch (err) {
    throw classifyFsError(err, 'SYMLINK_REFUSED');
  }

  const { manifestObj, rawBuf, entries } = readMirrorChecksumManifest(resolvedMirror);
  if (manifestObj.dataset !== undefined && manifestObj.dataset !== descriptor.id) {
    throw createCodedError(`Mirror manifest dataset mismatch: expected ${descriptor.id}, got ${manifestObj.dataset}`, 'MANIFEST_INVALID');
  }
  if (!entries || entries.length === 0) {
    throw createCodedError('Mirror manifest contains zero SHA-256 pinned files', 'MANIFEST_INVALID');
  }

  const versionRaw = options.version || manifestObj.version || `mirror-${sha256Buffer(rawBuf).slice(0, 12)}`;
  const version = validateVersionId(String(versionRaw));

  // Verify every pinned file inside mirror BEFORE touching destination store or current.json.
  const verifiedPayloadFiles = [];
  for (const entry of entries) {
    const srcPath = resolveContainedPath(resolvedMirror, entry.path, `mirror file (${entry.path})`);
    let buf;
    try {
      buf = readRegularBufferBounded(srcPath, MAX_DATASET_FILE_BYTES, `mirror file (${entry.path})`, resolvedMirror);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw createCodedError(`Mirror missing pinned file: ${entry.path}`, 'CHECKSUM_MISMATCH');
      }
      throw err;
    }
    const actualSha = sha256Buffer(buf);
    if (actualSha !== entry.sha256) {
      throw createCodedError(
        `Mirror SHA-256 mismatch for ${entry.path} (expected ${entry.sha256}, got ${actualSha})`,
        'CHECKSUM_MISMATCH'
      );
    }
    if (entry.bytes !== undefined && buf.length !== entry.bytes) {
      throw createCodedError(
        `Mirror byte-length mismatch for ${entry.path} (expected ${entry.bytes}, got ${buf.length})`,
        'CHECKSUM_MISMATCH'
      );
    }
    verifiedPayloadFiles.push({
      path: entry.path,
      sha256: actualSha,
      bytes: buf.length,
      buf,
    });
  }

  const payloadFiles = verifiedPayloadFiles.filter((f) => f.path !== 'manifest.json');
  if (payloadFiles.length === 0) {
    throw createCodedError('Mirror manifest contains zero non-manifest payload files', 'MANIFEST_INVALID');
  }

  let entryFile = manifestObj.entryFile || null;
  if (entryFile) {
    entryFile = normalizeManifestRelPath(String(entryFile), 'mirror entryFile');
    if (entryFile === 'manifest.json' || !payloadFiles.some((f) => f.path === entryFile)) {
      throw createCodedError(`Mirror entryFile "${entryFile}" is not listed in SHA-256 payload pins`, 'MANIFEST_INVALID');
    }
  } else {
    const preferred =
      payloadFiles.find((f) => f.path === descriptor.defaultFile) ||
      payloadFiles.find((f) => /\.(jsonl?|ndjson)$/i.test(f.path)) ||
      payloadFiles[0];
    entryFile = preferred.path;
  }

  const { datasetsRoot, datasetDir } = resolveDatasetDir(descriptor.id, env);
  fs.mkdirSync(datasetsRoot, { recursive: true, mode: 0o700 });
  fs.mkdirSync(datasetDir, { recursive: true, mode: 0o700 });

  const currentPath = path.join(datasetDir, 'current.json');
  try {
    assertNoAncestorSymlinks(currentPath, 'dataset current.json', datasetDir);
    const curStat = assertNotSymlinkIfExists(currentPath, 'dataset current.json');
    if (curStat && !curStat.isFile()) {
      throw createCodedError(`Refusing non-regular current.json: ${currentPath}`, 'SYMLINK_REFUSED');
    }
  } catch (err) {
    throw classifyFsError(err, 'SYMLINK_REFUSED');
  }

  const targetVersionDir = resolveContainedPath(datasetDir, version, 'target dataset version directory');
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
  const stagingDir = path.join(datasetDir, `.staging-${suffix}`);
  const backupDir = path.join(datasetDir, `.backup-${suffix}`);
  let movedExisting = false;
  let movedStagingToTarget = false;

  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  try {
    for (const fileItem of payloadFiles) {
      const destFile = resolveContainedPath(stagingDir, fileItem.path, `staged file (${fileItem.path})`);
      writeAtomicNoFollow(destFile, fileItem.buf, {
        label: `staged dataset file (${fileItem.path})`,
        mode: 0o600,
        dirMode: 0o700,
        stopDir: stagingDir,
      });
    }

    const importedAt = new Date().toISOString();
    const manifestOut = {
      schemaVersion: 1,
      dataset: descriptor.id,
      version,
      importedAt,
      source: 'local-mirror',
      entryFile,
      files: payloadFiles.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
    };
    const manifestJsonStr = JSON.stringify(manifestOut, null, 2) + '\n';
    const manifestSha256 = sha256Buffer(Buffer.from(manifestJsonStr, 'utf8'));
    const stagedManifestPath = path.join(stagingDir, 'manifest.json');
    writeAtomicNoFollow(stagedManifestPath, manifestJsonStr, {
      label: 'staged dataset manifest.json',
      mode: 0o600,
      dirMode: 0o700,
      stopDir: stagingDir,
    });

    const existingVerStat = assertNotSymlinkIfExists(targetVersionDir, 'target dataset version directory');
    if (existingVerStat) {
      fs.renameSync(targetVersionDir, backupDir);
      movedExisting = true;
    }
    fs.renameSync(stagingDir, targetVersionDir);
    movedStagingToTarget = true;

    const currentPointer = {
      schemaVersion: 1,
      dataset: descriptor.id,
      version,
      importedAt,
      source: 'local-mirror',
      entryFile,
      manifestSha256,
      files: manifestOut.files,
    };
    writeAtomicNoFollow(currentPath, JSON.stringify(currentPointer, null, 2) + '\n', {
      label: 'dataset current.json',
      mode: 0o600,
      dirMode: 0o700,
      stopDir: datasetDir,
    });

    if (movedExisting) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (err) {
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
    if (movedStagingToTarget) {
      try { fs.rmSync(targetVersionDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    if (movedExisting) {
      try {
        if (!fs.existsSync(targetVersionDir) && fs.existsSync(backupDir)) {
          fs.renameSync(backupDir, targetVersionDir);
        }
      } catch { /* ignore */ }
    }
    throw classifyFsError(err, 'DATASET_IO_ERROR');
  }

  const verified = verifyDataset(descriptor.id, { env });
  return {
    ok: true,
    schemaVersion: 1,
    mode: 'import-mirror',
    dataset: descriptor.id,
    version: verified.version,
    verified: verified.verified,
    enclave,
    entryFile: verified.entryFile,
    fileCount: verified.fileCount,
    totalBytes: verified.totalBytes,
    files: verified.files,
  };
}

function parseDatasetRecords(entryPath, rawText, primaryKey = 'id') {
  const ext = path.extname(entryPath || '').toLowerCase();
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return [];

  if (ext === '.jsonl' || ext === '.ndjson') {
    const rows = [];
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        throw createCodedError(`Malformed JSONL row in ${path.basename(entryPath)}: ${err.message}`, 'MANIFEST_INVALID');
      }
      if (isPlainObject(parsed)) rows.push(parsed);
    }
    return rows;
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw createCodedError(`Malformed JSON dataset file ${path.basename(entryPath)}: ${err.message}`, 'MANIFEST_INVALID');
  }

  if (Array.isArray(parsed)) {
    return parsed.filter(isPlainObject);
  }
  if (isPlainObject(parsed)) {
    if (Array.isArray(parsed.records)) return parsed.records.filter(isPlainObject);
    if (Array.isArray(parsed.data)) return parsed.data.filter(isPlainObject);
    if (Array.isArray(parsed.items)) return parsed.items.filter(isPlainObject);
    const mapSource = isPlainObject(parsed.models) ? parsed.models : parsed;
    const rows = [];
    for (const [key, val] of Object.entries(mapSource)) {
      if (key === 'sample_spec' || !isPlainObject(val)) continue;
      const row = { [primaryKey]: val[primaryKey] !== undefined ? val[primaryKey] : key, ...val };
      if (primaryKey === 'model' && row.provider === undefined && typeof val.litellm_provider === 'string') {
        row.provider = val.litellm_provider;
      }
      rows.push(row);
    }
    return rows;
  }
  return [];
}

const FILTER_OPS = ['~=', '>=', '<=', '=', '>', '<'];

function parseFilterExpr(expr) {
  if (typeof expr !== 'string' || !expr.trim()) {
    throw createCodedError('Invalid --filter: must be non-empty key=value', 'CLI_ARG_ERROR');
  }
  let op = null;
  let splitIdx = -1;
  for (const candidateOp of FILTER_OPS) {
    const idx = expr.indexOf(candidateOp);
    if (idx !== -1 && (splitIdx === -1 || idx < splitIdx || (idx === splitIdx && candidateOp.length > op.length))) {
      op = candidateOp;
      splitIdx = idx;
    }
  }
  if (!op || splitIdx <= 0) {
    throw createCodedError(`Invalid --filter "${expr}": expected key=value, key~=value, or numeric comparison`, 'CLI_ARG_ERROR');
  }
  const field = expr.slice(0, splitIdx).trim();
  const value = expr.slice(splitIdx + op.length).trim();
  if (!field) {
    throw createCodedError(`Invalid --filter "${expr}": empty field name`, 'CLI_ARG_ERROR');
  }
  const segments = field.split('.');
  if (segments.some((seg) => !seg || FORBIDDEN_FILTER_SEGMENTS.has(seg))) {
    throw createCodedError(`Refusing unsafe filter field "${field}"`, 'CLI_ARG_ERROR');
  }
  const numericValue = value === '' ? NaN : Number(value);
  return {
    field,
    segments,
    op,
    value,
    lowerValue: value.toLowerCase(),
    numericValue,
  };
}

function readRecordField(record, fieldOrSegments) {
  const parts = Array.isArray(fieldOrSegments) ? fieldOrSegments : String(fieldOrSegments).split('.');
  let cur = record;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) {
      return undefined;
    }
    cur = cur[part];
  }
  return cur;
}

function recordMatchesFilters(record, parsedFilters) {
  for (let i = 0; i < parsedFilters.length; i += 1) {
    const f = parsedFilters[i];
    const val = readRecordField(record, f.segments || f.field);
    if (val === undefined || val === null) return false;
    if (f.op === '~=') {
      if (!String(val).toLowerCase().includes(f.lowerValue)) return false;
    } else if (f.op === '=') {
      if (String(val).toLowerCase() !== f.lowerValue) return false;
    } else {
      const lhsNum = typeof val === 'number' ? val : (String(val).trim() === '' ? NaN : Number(val));
      if (!Number.isFinite(lhsNum) || !Number.isFinite(f.numericValue)) return false;
      if (f.op === '>=' && !(lhsNum >= f.numericValue)) return false;
      if (f.op === '<=' && !(lhsNum <= f.numericValue)) return false;
      if (f.op === '>' && !(lhsNum > f.numericValue)) return false;
      if (f.op === '<' && !(lhsNum < f.numericValue)) return false;
    }
  }
  return true;
}

function invokeCrewDatasetsQuery(options = {}) {
  const env = options.env || process.env;
  const crewBin = options.crewBin || findExecutableOnPath('crew', env);
  if (!crewBin) {
    return { used: false, reason: 'crew-not-found' };
  }
  const spawnImpl = typeof options.spawnSync === 'function' ? options.spawnSync : spawnSync;
  const args = ['datasets', 'query', '--dataset', options.dataset];
  for (const f of options.filters || []) {
    args.push('--filter', f);
  }
  if (options.limit !== undefined) {
    args.push('--limit', String(options.limit));
  }
  args.push('--json');

  const res = spawnImpl(crewBin, args, {
    env: buildScrubbedEnv(env),
    encoding: 'utf8',
    shell: false,
    timeout: CREW_TIMEOUT_MS,
    maxBuffer: CREW_MAX_BUFFER,
    windowsHide: true,
  });

  if (res.error || res.status !== 0 || typeof res.stdout !== 'string' || !res.stdout.trim()) {
    return { used: false, reason: res.error ? res.error.message : 'crew-query-failed' };
  }

  let parsed;
  try {
    parsed = JSON.parse(res.stdout);
  } catch {
    return { used: false, reason: 'crew-invalid-json' };
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.records)) {
    return { used: false, reason: 'crew-unexpected-shape' };
  }
  return {
    used: true,
    records: parsed.records.filter(isPlainObject),
    totalMatched: Number.isInteger(parsed.totalMatched) ? parsed.totalMatched : parsed.records.length,
    version: typeof parsed.version === 'string' ? parsed.version : null,
  };
}

function loadVerifiedDatasetRecords(datasetId, options = {}) {
  const env = options.env || process.env;
  const descriptor = validateDatasetId(datasetId);
  const verified = verifyDataset(descriptor.id, { env, includeEntryBuffer: true });
  const { entryBuffer, ...verifiedMeta } = verified;
  if (!verified.synced) {
    return { ...verifiedMeta, records: [] };
  }
  const rawText = entryBuffer ? entryBuffer.toString('utf8') : '';
  const records = parseDatasetRecords(verified.entryPath, rawText, descriptor.primaryKey);
  return {
    ...verifiedMeta,
    records,
  };
}

function queryDataset(options = {}) {
  const env = options.env || process.env;
  const enclave = isEnclaveEnabled(env, options.enclave);
  const descriptor = validateDatasetId(options.dataset);
  const rawFilters = Array.isArray(options.filters) ? options.filters : (options.filters ? [options.filters] : []);
  const parsedFilters = rawFilters.map(parseFilterExpr);

  let limit = options.limit !== undefined ? Number(options.limit) : DEFAULT_QUERY_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_QUERY_LIMIT) {
    throw createCodedError(`Invalid --limit: expected integer between 1 and ${MAX_QUERY_LIMIT}`, 'CLI_ARG_ERROR');
  }

  // Always verify local store first; tampered or symlinked bundles MUST fail closed.
  const verified = verifyDataset(descriptor.id, { env, includeEntryBuffer: true });

  let bridgeAttempted = false;
  if (!enclave && options.bridge !== 'local') {
    bridgeAttempted = true;
    const bridgeRes = invokeCrewDatasetsQuery({
      dataset: descriptor.id,
      filters: rawFilters,
      limit,
      env,
      crewBin: options.crewBin,
      spawnSync: options.spawnSync,
    });
    if (bridgeRes.used) {
      const sliced = bridgeRes.records.slice(0, limit);
      return {
        ok: true,
        schemaVersion: 1,
        mode: 'query',
        dataset: descriptor.id,
        version: bridgeRes.version || verified.version || 'crew-cli',
        enclave: false,
        querySource: 'crew-cli',
        totalRecords: bridgeRes.totalMatched,
        totalMatched: bridgeRes.totalMatched,
        returnedCount: sliced.length,
        limit,
        filters: rawFilters,
        records: sliced,
      };
    }
  }

  if (!verified.synced) {
    throw createCodedError(
      `Dataset "${descriptor.id}" is not synced locally under ${resolveDatasetsRoot(env, { checkSymlinks: false })}`,
      'DATASET_NOT_SYNCED'
    );
  }

  const rawText = verified.entryBuffer ? verified.entryBuffer.toString('utf8') : '';
  const allRecords = parseDatasetRecords(verified.entryPath, rawText, descriptor.primaryKey);
  const matched = parsedFilters.length > 0
    ? allRecords.filter((row) => recordMatchesFilters(row, parsedFilters))
    : allRecords;
  const sliced = matched.slice(0, limit);

  return {
    ok: true,
    schemaVersion: 1,
    mode: 'query',
    dataset: descriptor.id,
    version: verified.version,
    enclave,
    querySource: enclave ? 'local-enclave' : (bridgeAttempted ? 'local-fallback' : 'local'),
    totalRecords: allRecords.length,
    totalMatched: matched.length,
    returnedCount: sliced.length,
    limit,
    filters: rawFilters,
    records: sliced,
  };
}

const MODEL_DATE_SUFFIX_RE = /(?:(?:[-@])(?:20\d{2}-?(?:0[1-9]|1[0-2])-?(?:0[1-9]|[12]\d|3[01]))|-latest|-v\d+:\d+)$/i;

function stripModelDateAlias(modelName) {
  let cur = String(modelName || '').trim().toLowerCase();
  for (let i = 0; i < 2; i += 1) {
    const next = cur.replace(MODEL_DATE_SUFFIX_RE, '');
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

function toFiniteCost(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function normalizePricingRecord(record) {
  const inputCostPerToken = toFiniteCost(record.input_cost_per_token ?? record.inputCostPerToken);
  const outputCostPerToken = toFiniteCost(record.output_cost_per_token ?? record.outputCostPerToken);
  const cacheReadCostPerToken = toFiniteCost(
    record.cache_read_input_token_cost ?? record.cacheReadInputTokenCost ?? record.cache_read_cost_per_token
  );
  const cacheWriteCostPerToken = toFiniteCost(
    record.cache_creation_input_token_cost ?? record.cacheCreationInputTokenCost ?? record.cache_write_cost_per_token
  );
  const inputCostPerTokenAbove200k = toFiniteCost(
    record.input_cost_per_token_above_200k_tokens ??
    record.inputCostPerTokenAbove200kTokens ??
    record.inputCostPerTokenAbove200k
  );
  const outputCostPerTokenAbove200k = toFiniteCost(
    record.output_cost_per_token_above_200k_tokens ??
    record.outputCostPerTokenAbove200kTokens ??
    record.outputCostPerTokenAbove200k
  );
  const cacheReadCostPerTokenAbove200k = toFiniteCost(
    record.cache_read_input_token_cost_above_200k_tokens ??
    record.cacheReadInputTokenCostAbove200kTokens ??
    record.cacheReadCostPerTokenAbove200k
  );
  const cacheWriteCostPerTokenAbove200k = toFiniteCost(
    record.cache_creation_input_token_cost_above_200k_tokens ??
    record.cacheCreationInputTokenCostAbove200kTokens ??
    record.cacheWriteCostPerTokenAbove200k
  );
  return {
    provider: typeof record.litellm_provider === 'string'
      ? record.litellm_provider
      : (typeof record.provider === 'string' ? record.provider : null),
    inputCostPerToken,
    outputCostPerToken,
    cacheReadCostPerToken,
    cacheWriteCostPerToken,
    inputCostPerTokenAbove200k,
    outputCostPerTokenAbove200k,
    cacheReadCostPerTokenAbove200k,
    cacheWriteCostPerTokenAbove200k,
    maxInputTokens: toFiniteCost(record.max_input_tokens ?? record.maxInputTokens),
    maxOutputTokens: toFiniteCost(record.max_output_tokens ?? record.maxOutputTokens),
  };
}

function shouldReplaceAliasEntry(existing, candidate) {
  if (!existing) return true;
  if (existing.isCanonicalUndated !== candidate.isCanonicalUndated) {
    return candidate.isCanonicalUndated;
  }
  if (existing.hasProviderPrefix !== candidate.hasProviderPrefix) {
    return !candidate.hasProviderPrefix;
  }
  return candidate.lower > existing.lower;
}

function createModelPricingIndex(records = [], meta = {}) {
  const synced = meta.synced !== undefined ? Boolean(meta.synced) : true;
  const version = meta.version !== undefined ? meta.version : null;

  const exactMap = new Map();
  const lowerMap = new Map();
  const bareMap = new Map();
  const strippedLowerMap = new Map();
  const strippedBareMap = new Map();
  const providerBareMap = new Map();
  const providerStrippedBareMap = new Map();

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (!isPlainObject(rec)) continue;
    const rawModel = String(rec.model || '').trim();
    if (!rawModel) continue;
    const pricing = normalizePricingRecord(rec);
    const lower = rawModel.toLowerCase();
    const slashIdx = lower.lastIndexOf('/');
    const bareLower = slashIdx !== -1 ? lower.slice(slashIdx + 1) : lower;
    const strippedLower = stripModelDateAlias(lower);
    const strippedBare = stripModelDateAlias(bareLower);
    const entry = {
      model: rawModel,
      lower,
      hasProviderPrefix: slashIdx !== -1,
      isCanonicalUndated: strippedBare === bareLower,
      pricing,
    };

    if (!exactMap.has(rawModel)) exactMap.set(rawModel, entry);
    if (!lowerMap.has(lower)) lowerMap.set(lower, entry);

    if (!bareMap.has(bareLower) || (!entry.hasProviderPrefix && bareMap.get(bareLower).hasProviderPrefix)) {
      bareMap.set(bareLower, entry);
    }

    if (shouldReplaceAliasEntry(strippedLowerMap.get(strippedLower), entry)) {
      strippedLowerMap.set(strippedLower, entry);
    }
    if (shouldReplaceAliasEntry(strippedBareMap.get(strippedBare), entry)) {
      strippedBareMap.set(strippedBare, entry);
    }

    if (pricing.provider) {
      const prov = pricing.provider.trim().toLowerCase();
      if (prov) {
        const provBareKey = `${prov}/${bareLower}`;
        if (!providerBareMap.has(provBareKey)) {
          providerBareMap.set(provBareKey, entry);
        }
        const provStrippedKey = `${prov}/${strippedBare}`;
        if (shouldReplaceAliasEntry(providerStrippedBareMap.get(provStrippedKey), entry)) {
          providerStrippedBareMap.set(provStrippedKey, entry);
        }
      }
    }
  }

  function lookup(modelName) {
    const requested = typeof modelName === 'string' ? modelName.trim() : '';
    if (!synced) {
      return {
        found: false,
        synced: false,
        pricingSource: 'unavailable',
        version: null,
        model: requested || null,
        pricing: null,
      };
    }
    if (!requested) {
      return {
        found: false,
        synced: true,
        pricingSource: 'litellm-model-pricing',
        version,
        model: null,
        pricing: null,
      };
    }

    const lower = requested.toLowerCase();
    const slashIdx = lower.lastIndexOf('/');
    const hasPrefix = slashIdx !== -1;
    const prefix = hasPrefix ? lower.slice(0, slashIdx) : '';
    const bareLower = hasPrefix ? lower.slice(slashIdx + 1) : lower;
    const strippedLower = stripModelDateAlias(lower);
    const strippedBare = stripModelDateAlias(bareLower);

    const match = (
      exactMap.get(requested) ||
      lowerMap.get(lower) ||
      strippedLowerMap.get(strippedLower) ||
      (hasPrefix ? providerBareMap.get(`${prefix}/${bareLower}`) : null) ||
      (hasPrefix ? providerStrippedBareMap.get(`${prefix}/${strippedBare}`) : null) ||
      bareMap.get(bareLower) ||
      strippedBareMap.get(strippedBare) ||
      null
    );

    if (!match) {
      return {
        found: false,
        synced: true,
        pricingSource: 'litellm-model-pricing',
        version,
        model: requested,
        pricing: null,
      };
    }

    return {
      found: true,
      synced: true,
      pricingSource: 'litellm-model-pricing',
      version,
      model: match.model,
      pricing: match.pricing,
    };
  }

  return {
    synced,
    version,
    recordCount: exactMap.size,
    lookup,
  };
}

function loadModelPricingIndex(options = {}) {
  const env = options.env || process.env;
  const loaded = loadVerifiedDatasetRecords('litellm-model-pricing', { env });
  if (!loaded.synced) {
    return createModelPricingIndex([], { synced: false, version: null });
  }
  return createModelPricingIndex(loaded.records, { synced: true, version: loaded.version });
}

function lookupModelPricing(modelName, options = {}) {
  const index = options.pricingIndex || loadModelPricingIndex(options);
  return index.lookup(modelName);
}

function buildCompactSummary(payload, outputPath, limit) {
  const summary = {
    ok: Boolean(payload.ok),
    schemaVersion: payload.schemaVersion || 1,
    ...(payload.mode ? { mode: payload.mode } : {}),
    ...(payload.dataset ? { dataset: payload.dataset } : {}),
    ...(payload.version ? { version: payload.version } : {}),
    ...(payload.enclave !== undefined ? { enclave: Boolean(payload.enclave) } : {}),
    ...(payload.querySource ? { querySource: payload.querySource } : {}),
    ...(payload.totalRecords !== undefined ? { totalRecords: payload.totalRecords } : {}),
    ...(payload.totalMatched !== undefined ? { totalMatched: payload.totalMatched } : {}),
    ...(payload.returnedCount !== undefined ? { returnedCount: payload.returnedCount } : {}),
    ...(payload.syncedCount !== undefined ? { syncedCount: payload.syncedCount } : {}),
    ...(payload.verifiedCount !== undefined ? { verifiedCount: payload.verifiedCount } : {}),
    ...(payload.tamperedCount !== undefined ? { tamperedCount: payload.tamperedCount } : {}),
    truncated: true,
    outputPath,
  };

  if (Array.isArray(payload.records)) {
    summary.records = limit > 0 ? payload.records.slice(0, limit) : [];
  }
  if (Array.isArray(payload.datasets)) {
    summary.datasets = limit > 0 ? payload.datasets.slice(0, limit) : [];
  }
  if (Array.isArray(payload.files)) {
    summary.fileCount = payload.files.length;
    summary.files = limit > 0 ? payload.files.slice(0, limit) : [];
  }
  if (payload.error) {
    summary.error = sanitizeText(String(payload.error), 200);
  }
  if (payload.code) {
    summary.code = payload.code;
  }
  return summary;
}

function writeSpillFile(targetPath, payload, cwd) {
  const resolved = path.resolve(cwd, targetPath);
  const stopDir = resolveStopDir(resolved, cwd);
  writeAtomicNoFollow(resolved, JSON.stringify(payload, null, 2) + '\n', {
    label: 'datasets output',
    mode: 0o600,
    dirMode: 0o700,
    stopDir,
  });
  return resolved;
}

function enforceBoundedJsonOutput(payload, options = {}) {
  const cwd = options.cwd || process.cwd();
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_STDOUT_BYTES;
  // Reserve 1 byte for trailing newline when printed to stdout.
  const jsonBudget = Math.max(128, maxBytes - 1);

  let wroteExplicitOut = false;
  if (options.outPath) {
    writeSpillFile(options.outPath, payload, cwd);
    wroteExplicitOut = true;
  }

  const directPayload = options.outPath
    ? { ...payload, truncated: false, outputPath: options.outPath }
    : payload;
  const directJson = JSON.stringify(directPayload);
  if (Buffer.byteLength(directJson, 'utf8') <= jsonBudget) {
    return {
      json: directJson,
      bytes: Buffer.byteLength(directJson, 'utf8'),
      truncated: false,
      outputPath: options.outPath || null,
      data: directPayload,
    };
  }

  const displayOutPath = options.outPath || options.defaultOutPath || path.join('.local', 'datasets-report.json');
  if (!wroteExplicitOut) {
    writeSpillFile(displayOutPath, payload, cwd);
  }

  for (const limit of [16, 8, 4, 2, 1, 0]) {
    const candidate = buildCompactSummary(payload, displayOutPath, limit);
    const json = JSON.stringify(candidate);
    if (Buffer.byteLength(json, 'utf8') <= jsonBudget) {
      return {
        json,
        bytes: Buffer.byteLength(json, 'utf8'),
        truncated: true,
        outputPath: displayOutPath,
        data: candidate,
      };
    }
  }

  const minimal = {
    ok: Boolean(payload.ok),
    ...(payload.mode ? { mode: payload.mode } : {}),
    ...(payload.dataset ? { dataset: payload.dataset } : {}),
    ...(payload.code ? { code: payload.code } : {}),
    truncated: true,
    outputPath: displayOutPath,
  };
  const minimalJson = JSON.stringify(minimal);
  if (Buffer.byteLength(minimalJson, 'utf8') <= jsonBudget) {
    return {
      json: minimalJson,
      bytes: Buffer.byteLength(minimalJson, 'utf8'),
      truncated: true,
      outputPath: displayOutPath,
      data: minimal,
    };
  }

  const hardFallback = JSON.stringify({ ok: Boolean(payload.ok), truncated: true });
  return {
    json: hardFallback,
    bytes: Buffer.byteLength(hardFallback, 'utf8'),
    truncated: true,
    outputPath: displayOutPath,
    data: { ok: Boolean(payload.ok), truncated: true },
  };
}

function enforceBoundedToonOutput(payload, options = {}) {
  const cwd = options.cwd || process.cwd();
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_STDOUT_BYTES;
  // Reserve 1 byte for trailing newline when printed to stdout.
  const toonBudget = Math.max(64, maxBytes - 1);

  let wroteExplicitOut = false;
  if (options.outPath) {
    writeSpillFile(options.outPath, payload, cwd);
    wroteExplicitOut = true;
  }

  const directPayload = options.outPath
    ? { ...payload, truncated: false, outputPath: options.outPath }
    : payload;
  const directToon = encodeToon(directPayload);
  const directBytes = Buffer.byteLength(directToon, 'utf8');
  if (directBytes <= toonBudget) {
    return {
      toon: directToon,
      bytes: directBytes,
      truncated: false,
      outputPath: options.outPath || null,
    };
  }

  const displayOutPath = options.outPath || options.defaultOutPath || path.join('.local', 'datasets-report.json');
  if (!wroteExplicitOut) {
    writeSpillFile(displayOutPath, payload, cwd);
  }

  const toon = capToonPayload({ ...payload, outputPath: displayOutPath }, toonBudget);
  return {
    toon,
    bytes: Buffer.byteLength(toon, 'utf8'),
    truncated: true,
    outputPath: displayOutPath,
  };
}

function formatHumanSummary(report, outputPath = null) {
  const lines = [];
  if (report.mode === 'list') {
    lines.push(`RainMaker Offline Datasets (${report.count} catalog entries):`);
    for (const d of report.datasets || []) {
      lines.push(`- ${d.id} [${d.owner}, ${d.format}, enclave=${d.enclaveAllowed ? 'yes' : 'no'}] — ${d.description}`);
    }
  } else if (report.mode === 'status') {
    lines.push(
      `RainMaker Datasets Status (enclave=${report.enclave ? 'on' : 'off'}): synced=${report.syncedCount}/${report.totalDatasets}, verified=${report.verifiedCount}, tampered=${report.tamperedCount}`
    );
    for (const d of report.datasets || []) {
      lines.push(`- ${d.id}: ${d.status}${d.version ? `@${d.version}` : ''}`);
    }
  } else if (report.mode === 'verify') {
    lines.push(
      `RainMaker Dataset Verify (${report.dataset || 'all'}): ok=${report.ok} verified=${report.verifiedCount ?? (report.verified ? 1 : 0)}`
    );
  } else if (report.mode === 'import-mirror') {
    lines.push(
      `RainMaker Dataset Imported: ${report.dataset}@${report.version} (${report.fileCount} files, ${report.totalBytes} bytes, verified=${report.verified})`
    );
  } else if (report.mode === 'query') {
    lines.push(
      `RainMaker Dataset Query (${report.dataset}@${report.version}, source=${report.querySource}): matched=${report.totalMatched}, returned=${report.returnedCount}/${report.totalRecords}`
    );
  } else {
    lines.push(JSON.stringify(report));
  }
  if (outputPath) lines.push(`Full output: ${outputPath}`);
  return lines.join('\n').slice(0, MAX_STDOUT_BYTES - 1);
}

function parseCliArgs(argv = []) {
  const modes = new Set();
  let dataset = null;
  const filters = [];
  let limit = DEFAULT_QUERY_LIMIT;
  let version = null;
  let importMirrorDir = null;
  let remoteUrl = null;
  let enclave = false;
  let outPath = null;
  let cwd = process.cwd();
  let sawJson = false;
  let sawToon = false;
  const seenFormats = new Set();
  let help = false;

  const takeValue = (arg, idx, flagName) => {
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), nextIdx: idx };
    if (idx + 1 >= argv.length) {
      throw createCodedError(`Missing value for ${flagName}`, 'CLI_ARG_ERROR');
    }
    return { value: argv[idx + 1], nextIdx: idx + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--list') {
      modes.add('list');
    } else if (arg === '--status') {
      modes.add('status');
    } else if (arg === '--verify') {
      modes.add('verify');
    } else if (arg === '--query') {
      modes.add('query');
    } else if (arg === '--sync') {
      modes.add('sync');
    } else if (arg === '--enclave') {
      enclave = true;
    } else if (arg === '--json') {
      sawJson = true;
    } else if (arg === '--toon') {
      sawToon = true;
    } else if (arg === '--format' || arg.startsWith('--format=')) {
      const { value, nextIdx } = takeValue(arg, i, '--format');
      i = nextIdx;
      try {
        seenFormats.add(parseOutputFormatFlag(value));
      } catch (err) {
        throw createCodedError(err.message, 'CLI_ARG_ERROR');
      }
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--dataset' || arg.startsWith('--dataset=')) {
      const { value, nextIdx } = takeValue(arg, i, '--dataset');
      i = nextIdx;
      dataset = value;
    } else if (arg === '--filter' || arg.startsWith('--filter=')) {
      const { value, nextIdx } = takeValue(arg, i, '--filter');
      i = nextIdx;
      filters.push(value);
    } else if (arg === '--limit' || arg.startsWith('--limit=')) {
      const { value, nextIdx } = takeValue(arg, i, '--limit');
      i = nextIdx;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_QUERY_LIMIT) {
        throw createCodedError(`Invalid --limit "${value}": expected integer 1..${MAX_QUERY_LIMIT}`, 'CLI_ARG_ERROR');
      }
      limit = parsed;
    } else if (arg === '--version' || arg.startsWith('--version=')) {
      const { value, nextIdx } = takeValue(arg, i, '--version');
      i = nextIdx;
      version = value;
    } else if (arg === '--import-mirror' || arg.startsWith('--import-mirror=')) {
      const { value, nextIdx } = takeValue(arg, i, '--import-mirror');
      i = nextIdx;
      modes.add('import-mirror');
      importMirrorDir = value;
    } else if (arg === '--remote' || arg.startsWith('--remote=') || arg === '--url' || arg.startsWith('--url=')) {
      const flag = arg.startsWith('--url') ? '--url' : '--remote';
      const { value, nextIdx } = takeValue(arg, i, flag);
      i = nextIdx;
      remoteUrl = value;
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      const { value, nextIdx } = takeValue(arg, i, '--out');
      i = nextIdx;
      if (!String(value || '').trim()) throw createCodedError('Missing value for --out', 'CLI_ARG_ERROR');
      outPath = value;
    } else if (arg === '--cwd' || arg.startsWith('--cwd=')) {
      const { value, nextIdx } = takeValue(arg, i, '--cwd');
      i = nextIdx;
      if (!String(value || '').trim()) throw createCodedError('Missing value for --cwd', 'CLI_ARG_ERROR');
      cwd = value;
    } else {
      throw createCodedError(`Unknown argument: ${arg}`, 'CLI_ARG_ERROR');
    }
  }

  if (seenFormats.size > 1) {
    throw createCodedError(`Conflicting --format values: ${[...seenFormats].join(', ')}`, 'CLI_ARG_ERROR');
  }
  const explicitFormat = seenFormats.size === 1 ? [...seenFormats][0] : null;
  if (sawJson && sawToon) {
    throw createCodedError('Conflicting output flags: --json and --toon cannot be combined', 'CLI_ARG_ERROR');
  }
  if (sawJson && explicitFormat === 'toon') {
    throw createCodedError('Conflicting output flags: --json and --format toon cannot be combined', 'CLI_ARG_ERROR');
  }
  if (sawToon && explicitFormat === 'json') {
    throw createCodedError('Conflicting output flags: --toon and --format json cannot be combined', 'CLI_ARG_ERROR');
  }

  if (modes.size === 0) modes.add('list');
  if (modes.size > 1) {
    throw createCodedError(`Conflicting mode flags: ${[...modes].join(', ')}`, 'CLI_ARG_ERROR');
  }

  const format = explicitFormat || (sawJson ? 'json' : (sawToon ? 'toon' : 'text'));
  const mode = [...modes][0];
  return {
    mode,
    dataset,
    filters,
    limit,
    version,
    importMirrorDir,
    remoteUrl,
    enclave,
    outPath,
    cwd,
    json: format === 'json',
    toon: format === 'toon',
    format,
    help,
  };
}

function cliHelpText() {
  return [
    'Usage: node engine/datasets.js (--list | --status | --verify [--dataset <id>] |',
    '  --query --dataset <id> [--filter <k=v>] [--limit <n>] |',
    '  --import-mirror <dir> --dataset <id> [--version <ver>])',
    '  [--enclave] [--out <path>] [--cwd <path>] [--json | --format json|toon | --toon]',
  ].join('\n');
}

function detectRequestedErrorFormat(argv, err) {
  const msg = String((err && err.message) || '');
  if (/--format|--toon|Conflicting output flags|INVALID_OUTPUT_FORMAT/i.test(msg)) {
    return 'text';
  }
  let explicit = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') explicit = 'json';
    else if (a === '--toon') explicit = 'toon';
    else if (a.startsWith('--format=')) {
      const v = a.slice('--format='.length).trim().toLowerCase();
      if (v === 'json' || v === 'toon') explicit = v;
    } else if (a === '--format' && i + 1 < argv.length) {
      const v = String(argv[i + 1]).trim().toLowerCase();
      if (v === 'json' || v === 'toon') explicit = v;
    }
  }
  return explicit || 'text';
}

function runCli(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    const errFmt = detectRequestedErrorFormat(argv, err);
    if (errFmt === 'json') {
      const errOut = enforceBoundedJsonOutput(
        { ok: false, error: sanitizeText(err.message, 240), code: err.code || 'CLI_ARG_ERROR' },
        { maxBytes: MAX_STDOUT_BYTES }
      );
      process.stdout.write(errOut.json + '\n');
    } else if (errFmt === 'toon') {
      const errToon = capToonPayload(
        { ok: false, error: sanitizeText(err.message, 240), code: err.code || 'CLI_ARG_ERROR' },
        MAX_STDOUT_BYTES - 1
      );
      process.stdout.write(errToon + '\n');
    } else {
      process.stderr.write(`${sanitizeText(err.message, 500)}\n`);
    }
    return 2;
  }

  if (opts.help) {
    process.stdout.write(cliHelpText() + '\n');
    return 0;
  }

  try {
    const resolvedCwd = path.resolve(opts.cwd);
    const enclave = isEnclaveEnabled(env, opts.enclave);

    if (opts.mode === 'sync' || opts.remoteUrl) {
      throw createCodedError(
        enclave
          ? 'Refusing outbound network sync in --enclave mode; use local --import-mirror or already-synced bundles'
          : 'Remote network sync is disabled in engine/datasets.js; use `crew datasets sync` or local --import-mirror',
        enclave ? 'ENCLAVE_NETWORK_REFUSED' : 'REMOTE_SOURCE_REFUSED'
      );
    }

    let payload;
    let defaultOutPath = path.join('.local', `datasets-${opts.mode}.json`);

    if (opts.mode === 'list') {
      payload = listDatasets();
    } else if (opts.mode === 'status') {
      payload = getDatasetStatus({ dataset: opts.dataset, env, enclave });
    } else if (opts.mode === 'verify') {
      if (opts.dataset) {
        const verified = verifyDataset(opts.dataset, { env });
        if (!verified.synced) {
          throw createCodedError(`Dataset "${opts.dataset}" is not synced locally`, 'DATASET_NOT_SYNCED');
        }
        payload = {
          ok: true,
          schemaVersion: 1,
          mode: 'verify',
          enclave,
          dataset: verified.dataset,
          version: verified.version,
          synced: verified.synced,
          verified: verified.verified,
          entryFile: verified.entryFile,
          fileCount: verified.fileCount,
          totalBytes: verified.totalBytes,
          files: verified.files,
        };
      } else {
        const status = getDatasetStatus({ env, enclave });
        payload = {
          ...status,
          mode: 'verify',
        };
        if (!status.ok) {
          throw createCodedError(`SHA-256 verification failed for ${status.tamperedCount} dataset(s)`, 'CHECKSUM_MISMATCH');
        }
      }
    } else if (opts.mode === 'import-mirror') {
      if (!opts.dataset) {
        throw createCodedError('--import-mirror requires --dataset <id>', 'CLI_ARG_ERROR');
      }
      payload = importMirror({
        dataset: opts.dataset,
        mirrorDir: opts.importMirrorDir,
        version: opts.version,
        cwd: resolvedCwd,
        env,
        enclave,
      });
      defaultOutPath = path.join('.local', `datasets-import-${opts.dataset}.json`);
    } else if (opts.mode === 'query') {
      if (!opts.dataset) {
        throw createCodedError('--query requires --dataset <id>', 'CLI_ARG_ERROR');
      }
      payload = queryDataset({
        dataset: opts.dataset,
        filters: opts.filters,
        limit: opts.limit,
        env,
        enclave,
      });
      defaultOutPath = path.join('.local', `datasets-query-${opts.dataset}.json`);
    }

    if (opts.format === 'toon') {
      const boundedToon = enforceBoundedToonOutput(payload, {
        cwd: resolvedCwd,
        outPath: opts.outPath,
        defaultOutPath,
        maxBytes: MAX_STDOUT_BYTES,
      });
      process.stdout.write(boundedToon.toon + '\n');
    } else {
      const bounded = enforceBoundedJsonOutput(payload, {
        cwd: resolvedCwd,
        outPath: opts.outPath,
        defaultOutPath,
        maxBytes: MAX_STDOUT_BYTES,
      });

      if (opts.json) {
        process.stdout.write(bounded.json + '\n');
      } else {
        process.stdout.write(formatHumanSummary(bounded.data, bounded.outputPath) + '\n');
      }
    }
    return payload.ok ? 0 : 1;
  } catch (err) {
    const code = err.code || 'DATASETS_ERROR';
    const exitCode = code === 'CLI_ARG_ERROR' ? 2 : 1;
    if (opts.format === 'toon') {
      const errToon = capToonPayload(
        { ok: false, error: sanitizeText(err.message, 240), code },
        MAX_STDOUT_BYTES - 1
      );
      process.stdout.write(errToon + '\n');
    } else if (opts.json) {
      const errOut = enforceBoundedJsonOutput(
        { ok: false, error: sanitizeText(err.message, 240), code },
        { maxBytes: MAX_STDOUT_BYTES }
      );
      process.stdout.write(errOut.json + '\n');
    } else {
      process.stderr.write(`${sanitizeText(err.message, 500)}\n`);
    }
    return exitCode;
  }
}

if (require.main === module) {
  process.exit(runCli());
}

module.exports = {
  MAX_STDOUT_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_DATASET_FILE_BYTES,
  DEFAULT_QUERY_LIMIT,
  MAX_QUERY_LIMIT,
  SCRUBBED_ENV_KEYS,
  DATASET_CATALOG,
  buildScrubbedEnv,
  isEnclaveEnabled,
  validateDatasetId,
  validateVersionId,
  resolveDatasetsRoot,
  resolveDatasetDir,
  resolveContainedPath,
  sha256Buffer,
  listDatasets,
  verifyDataset,
  getDatasetStatus,
  importMirror,
  parseDatasetRecords,
  parseFilterExpr,
  invokeCrewDatasetsQuery,
  loadVerifiedDatasetRecords,
  queryDataset,
  stripModelDateAlias,
  normalizePricingRecord,
  createModelPricingIndex,
  loadModelPricingIndex,
  lookupModelPricing,
  enforceBoundedJsonOutput,
  enforceBoundedToonOutput,
  formatHumanSummary,
  parseCliArgs,
  runCli,
};
