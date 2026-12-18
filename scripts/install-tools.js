#!/usr/bin/env node
'use strict';
// RainMaker Cross-Platform Local CLI Tool Installer (macOS / Linux / Windows).
// Explicit, user-invoked installer for optional local CLI utilities (crew-graph, jq, duckdb, gh).
// Never invoked automatically during normal agent turns.
// Security invariants:
//   - shell: false everywhere (strict argv arrays, no shell pipelines)
//   - scrubbed child environment (strips NODE_OPTIONS, LD_PRELOAD, DYLD_*, BASH_ENV, ENV, PROMPT_COMMAND, GIT_*)
//   - SHA-256-verified prebuilt release downloads over HTTPS from trusted GitHub hosts + symlink-safe atomic writes
//   - fail-closed exit code 2 on unknown tools, categories, platforms, or options

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const {
  assertNoAncestorSymlinks,
  assertNotSymlinkIfExists,
  writeAtomicNoFollow,
} = require('../lib/fs-safe');
const {
  FLASHMOB_OWNER,
  crewConfigDir,
  readGraphOwner,
} = require('../hooks/tooling');

const VALID_CATEGORIES = Object.freeze(new Set(['graph', 'data', 'backlog', 'all']));

const CREW_GRAPH_REPO_URL = 'https://github.com/openasocket/crew-graph';
const CREW_GRAPH_RELEASE_BASE = `${CREW_GRAPH_REPO_URL}/releases/latest/download`;
const MIN_CREW_GRAPH_VERSION = '0.4.0';
const SEMVER_TOKEN_RE = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-([0-9A-Za-z.-]{1,32}))?$/;
const DEFAULT_VERSION_TIMEOUT_MS = 3000;
const MAX_CHECKSUMS_BYTES = 256 * 1024;
const MAX_RELEASE_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_RELEASE_BINARY_BYTES = 16 * 1024 * 1024;
const MAX_RELEASE_REDIRECTS = 5;
const DEFAULT_HTTPS_TIMEOUT_MS = 30000;
const HEX_SHA256_RE = /^[a-fA-F0-9]{64}$/;
const SAFE_ASSET_NAME_RE = /^[A-Za-z0-9._-]+$/;

const ALLOWED_RELEASE_HOSTS = Object.freeze(new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]));

const CREW_GRAPH_RELEASE_TARGETS = Object.freeze({
  'darwin:arm64': Object.freeze({
    asset: 'crew-graph-aarch64-apple-darwin.tar.gz',
    format: 'tar.gz',
    binaryName: 'crew-graph',
  }),
  'darwin:x64': Object.freeze({
    asset: 'crew-graph-x86_64-apple-darwin.tar.gz',
    format: 'tar.gz',
    binaryName: 'crew-graph',
  }),
  'linux:x64': Object.freeze({
    asset: 'crew-graph-x86_64-unknown-linux-gnu.tar.gz',
    format: 'tar.gz',
    binaryName: 'crew-graph',
  }),
  'linux:arm64': Object.freeze({
    asset: 'crew-graph-aarch64-unknown-linux-gnu.tar.gz',
    format: 'tar.gz',
    binaryName: 'crew-graph',
  }),
  'win32:x64': Object.freeze({
    asset: 'crew-graph-x86_64-pc-windows-msvc.zip',
    format: 'zip',
    binaryName: 'crew-graph.exe',
  }),
});

const SCRUBBED_ENV_KEYS = Object.freeze(new Set([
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
]));

const ALLOWED_WIN_PATHEXT = Object.freeze(['.exe', '.cmd', '.bat', '.com']);
const ALLOWED_WIN_PATHEXT_SET = new Set(ALLOWED_WIN_PATHEXT);

const TOOL_CATALOG = Object.freeze({
  'crew-graph': Object.freeze({
    id: 'crew-graph',
    category: 'graph',
    binaries: Object.freeze(['crew-graph']),
    minVersion: MIN_CREW_GRAPH_VERSION,
    description: 'Standalone pure-Rust 25-language code-graph builder (AGPL-3.0-only) producing .crew/graph.json',
    homepage: CREW_GRAPH_REPO_URL,
  }),
  jq: Object.freeze({
    id: 'jq',
    category: 'data',
    binaries: Object.freeze(['jq']),
    description: 'Lightweight JSON processor for ledger, inbox, and connector payloads',
    homepage: 'https://jqlang.org/download/',
  }),
  duckdb: Object.freeze({
    id: 'duckdb',
    category: 'data',
    binaries: Object.freeze(['duckdb']),
    description: 'Embedded analytical SQL engine for CSV, JSONL, and Parquet datasets',
    homepage: 'https://duckdb.org/docs/installation/',
  }),
  gh: Object.freeze({
    id: 'gh',
    category: 'backlog',
    binaries: Object.freeze(['gh']),
    description: 'GitHub CLI for read-only issue, PR, and discussion backlog queries',
    homepage: 'https://cli.github.com/',
  }),
});

const TOOL_INSTALL_RECIPES = Object.freeze({
  'crew-graph': Object.freeze({
    homepage: CREW_GRAPH_REPO_URL,
    darwin: Object.freeze([
      Object.freeze({
        manager: 'cargo',
        args: Object.freeze([
          'install',
          '--git',
          `${CREW_GRAPH_REPO_URL}.git`,
          '--locked',
          'crew-graph',
        ]),
        note: `Builds crew-graph from source into ~/.cargo/bin; prebuilt SHA-256-verified binaries live at ${CREW_GRAPH_REPO_URL}/releases/latest.`,
      }),
    ]),
    linux: Object.freeze([
      Object.freeze({
        manager: 'cargo',
        args: Object.freeze([
          'install',
          '--git',
          `${CREW_GRAPH_REPO_URL}.git`,
          '--locked',
          'crew-graph',
        ]),
        note: `Builds crew-graph from source into ~/.cargo/bin; prebuilt SHA-256-verified binaries live at ${CREW_GRAPH_REPO_URL}/releases/latest.`,
      }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'cargo',
        args: Object.freeze([
          'install',
          '--git',
          `${CREW_GRAPH_REPO_URL}.git`,
          '--locked',
          'crew-graph',
        ]),
        note: `Builds crew-graph from source into %USERPROFILE%\\.cargo\\bin; prebuilt SHA-256-verified binaries live at ${CREW_GRAPH_REPO_URL}/releases/latest.`,
      }),
    ]),
  }),
  jq: Object.freeze({
    homepage: 'https://jqlang.org/download/',
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'jq']) }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'jq']) }),
    ]),
    win32: Object.freeze([
      Object.freeze({ manager: 'winget', args: Object.freeze(['install', '--id', 'jqlang.jq', '-e', '--accept-package-agreements', '--accept-source-agreements']) }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'jq']) }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'jq', '-y']) }),
    ]),
  }),
  duckdb: Object.freeze({
    homepage: 'https://duckdb.org/docs/installation/',
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'duckdb']) }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'duckdb']) }),
    ]),
    win32: Object.freeze([
      Object.freeze({ manager: 'winget', args: Object.freeze(['install', '--id', 'DuckDB.cli', '-e', '--accept-package-agreements', '--accept-source-agreements']) }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'duckdb']) }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'duckdb', '-y']) }),
    ]),
  }),
  gh: Object.freeze({
    homepage: 'https://cli.github.com/',
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'gh']) }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'gh']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'gh']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'github-cli']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'gh']) }),
    ]),
    win32: Object.freeze([
      Object.freeze({ manager: 'winget', args: Object.freeze(['install', '--id', 'GitHub.cli', '-e', '--accept-package-agreements', '--accept-source-agreements']) }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'gh']) }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'gh', '-y']) }),
    ]),
  }),
});

const PACKAGE_MANAGER_BINARIES = Object.freeze({
  brew: Object.freeze(['brew']),
  cargo: Object.freeze(['cargo']),
  apt: Object.freeze(['apt-get']),
  dnf: Object.freeze(['dnf']),
  pacman: Object.freeze(['pacman']),
  winget: Object.freeze(['winget']),
  scoop: Object.freeze(['scoop']),
  choco: Object.freeze(['choco']),
  sudo: Object.freeze(['sudo']),
});

function createCliError(message, exitCode = 2) {
  const err = new Error(message);
  err.exitCode = exitCode;
  return err;
}

function getEnvValue(env, key) {
  if (!env || typeof env !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(env, key)) return env[key];
  const target = key.toUpperCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === target) return v;
  }
  return undefined;
}

function getHomeDir(env = process.env) {
  const safeEnv = env || {};
  const rawHome = getEnvValue(safeEnv, 'HOME');
  const rawProfile = getEnvValue(safeEnv, 'USERPROFILE');
  const home = (typeof rawHome === 'string' && rawHome.trim())
    || (typeof rawProfile === 'string' && rawProfile.trim())
    || os.homedir();
  return home;
}

function filterWindowsPathext(pathextEnv) {
  if (typeof pathextEnv !== 'string' || !pathextEnv.trim()) {
    return [...ALLOWED_WIN_PATHEXT];
  }
  const seen = new Set();
  const filtered = [];
  for (const raw of pathextEnv.split(';')) {
    const ext = raw.trim().toLowerCase();
    if (!ext || seen.has(ext)) continue;
    if (ALLOWED_WIN_PATHEXT_SET.has(ext)) {
      seen.add(ext);
      filtered.push(ext);
    }
  }
  return filtered.length > 0 ? filtered : [...ALLOWED_WIN_PATHEXT];
}

function scrubChildEnv(env = process.env) {
  const clean = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (!SCRUBBED_ENV_KEYS.has(k.toUpperCase())) {
      clean[k] = v;
    }
  }
  return clean;
}

function findExecutable(binName, env = process.env, options = {}) {
  const platform = options.platform || process.platform;
  const isWin = platform === 'win32';
  const home = getHomeDir(env);
  const crewBin = path.join(crewConfigDir(env), 'bin');
  const pathSep = isWin ? ';' : ':';
  const rawDirs = String(getEnvValue(env, 'PATH') || '').split(pathSep).filter(Boolean);
  const extraDirs = options.includeDefaultDirs === false
    ? []
    : (isWin
      ? [
        crewBin,
        path.join(home, '.local', 'bin'),
        path.join(home, '.cargo', 'bin'),
        path.join(home, 'scoop', 'shims'),
        'C:\\ProgramData\\chocolatey\\bin',
      ]
      : [
        crewBin,
        path.join(home, '.local', 'bin'),
        path.join(home, '.cargo', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        path.posix.join('/', 'home', 'linuxbrew', '.linuxbrew', 'bin'),
      ]);
  const dirs = [...new Set([...rawDirs, ...extraDirs])];
  const exts = isWin ? filterWindowsPathext(getEnvValue(env, 'PATHEXT')) : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.resolve(dir, isWin ? `${binName}${ext}` : binName);
      try {
        const st = fs.statSync(candidate);
        if (!st.isFile()) continue;
        if (!isWin) fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // continue searching remaining directories
      }
    }
  }
  return null;
}

function normalizeArch(rawArch = process.arch) {
  const a = String(rawArch || process.arch).trim().toLowerCase();
  if (a === 'arm64' || a === 'aarch64') return 'arm64';
  if (a === 'x64' || a === 'x86_64' || a === 'amd64') return 'x64';
  return a;
}

function getCrewGraphReleaseAsset(rawPlatform = process.platform, rawArch = process.arch) {
  const plat = normalizePlatform(rawPlatform);
  const arch = normalizeArch(rawArch);
  const spec = CREW_GRAPH_RELEASE_TARGETS[`${plat}:${arch}`];
  if (!spec) return null;
  return Object.freeze({
    platform: plat,
    arch,
    asset: spec.asset,
    format: spec.format,
    binaryName: spec.binaryName,
    assetUrl: `${CREW_GRAPH_RELEASE_BASE}/${spec.asset}`,
    checksumsUrl: `${CREW_GRAPH_RELEASE_BASE}/SHA256SUMS.txt`,
  });
}

function validateReleaseUrl(rawUrl, allowedHosts = ALLOWED_RELEASE_HOSTS) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || /[\r\n\0]/.test(rawUrl)) {
    throw new Error('Invalid release download URL');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid release download URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Refusing non-HTTPS release URL: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Refusing release URL containing embedded credentials');
  }
  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.has(host)) {
    throw new Error(`Refusing untrusted release host "${host}"`);
  }
  return parsed;
}

function parseSha256Sums(checksumsText, assetName) {
  if (typeof checksumsText !== 'string' || !checksumsText.trim()) {
    throw new Error('Empty or invalid SHA256SUMS.txt content');
  }
  if (Buffer.byteLength(checksumsText, 'utf8') > MAX_CHECKSUMS_BYTES) {
    throw new Error(`Oversized SHA256SUMS.txt (> ${MAX_CHECKSUMS_BYTES} bytes)`);
  }
  const target = String(assetName || '').trim();
  if (!target || !SAFE_ASSET_NAME_RE.test(target) || target.includes('..') || target === '.') {
    throw new Error(`Invalid release asset name for SHA-256 lookup: "${String(assetName)}"`);
  }

  let matchedHash = null;
  for (const rawLine of checksumsText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(\S+)$/);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const entry = match[2].replace(/^\.\//, '');
    if (entry.includes('/') || entry.includes('\\') || entry.includes('..')) continue;
    if (entry === target) {
      if (matchedHash && matchedHash !== hash) {
        throw new Error(`Conflicting SHA-256 entries in SHA256SUMS.txt for ${target}`);
      }
      matchedHash = hash;
    }
  }
  if (!matchedHash) {
    throw new Error(`Missing SHA-256 entry in SHA256SUMS.txt for ${target}`);
  }
  return matchedHash;
}

function verifyBufferSha256(buf, expectedHex) {
  const payload = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || '');
  if (payload.length === 0) {
    throw new Error('Refusing empty binary payload during SHA-256 verification');
  }
  const expected = String(expectedHex || '').trim().toLowerCase();
  if (!HEX_SHA256_RE.test(expected)) {
    throw new Error('Invalid expected SHA-256 digest: expected 64 hex characters');
  }
  const actual = crypto.createHash('sha256').update(payload).digest('hex').toLowerCase();
  const actualBuf = Buffer.from(actual, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    throw new Error(`SHA-256 mismatch: expected ${expected}, got ${actual}`);
  }
  return actual;
}

function readTarString(block, start, length) {
  const slice = block.subarray(start, start + length);
  const nulIdx = slice.indexOf(0);
  return (nulIdx === -1 ? slice : slice.subarray(0, nulIdx)).toString('utf8').trim();
}

function extractBinaryFromTarGz(gzBuf, binaryName, maxBytes = MAX_RELEASE_BINARY_BYTES) {
  const maxTarBytes = Math.max(maxBytes + 1024 * 1024, 4 * 1024 * 1024);
  const tarBuf = zlib.gunzipSync(gzBuf, { maxOutputLength: maxTarBytes });
  let offset = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const fullName = (prefix ? `${prefix}/${name}` : name).replace(/\\/g, '/');
    const sizeRaw = readTarString(header, 124, 12);
    const size = sizeRaw ? parseInt(sizeRaw, 8) : 0;
    if (!Number.isFinite(size) || size < 0 || offset + 512 + size > tarBuf.length) {
      throw new Error('Malformed tar archive header in crew-graph release asset');
    }

    const typeByte = header[156];
    const isRegular = typeByte === 0 || typeByte === 0x30;
    const isLink = typeByte === 0x31 || typeByte === 0x32;
    const segments = fullName.split('/').filter(Boolean);
    if (segments.includes('..')) {
      throw new Error(`Refusing path-traversal tar entry: ${fullName}`);
    }
    const base = segments.length > 0 ? segments[segments.length - 1] : '';
    if (base === binaryName) {
      if (isLink || !isRegular) {
        throw new Error(`Refusing non-regular tar entry for ${binaryName}`);
      }
      if (size === 0 || size > maxBytes) {
        throw new Error(`Refusing invalid ${binaryName} binary size (${size} bytes)`);
      }
      return Buffer.from(tarBuf.subarray(offset + 512, offset + 512 + size));
    }

    offset += 512 + Math.ceil(size / 512) * 512;
  }

  throw new Error(`Binary "${binaryName}" not found inside .tar.gz release archive`);
}

function extractBinaryFromZip(zipBuf, binaryName, maxBytes = MAX_RELEASE_BINARY_BYTES) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('Malformed zip archive: too small');
  }
  const minEocdOffset = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let pos = zipBuf.length - 22; pos >= minEocdOffset; pos -= 1) {
    if (zipBuf.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Malformed zip archive: End of Central Directory not found');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > zipBuf.length) {
    throw new Error('Malformed zip archive: Central Directory out of bounds');
  }

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > zipBuf.length || zipBuf.readUInt32LE(ptr) !== 0x02014b4d) {
      throw new Error('Malformed zip archive: invalid Central Directory entry');
    }
    const method = zipBuf.readUInt16LE(ptr + 10);
    const compSize = zipBuf.readUInt32LE(ptr + 20);
    const uncompSize = zipBuf.readUInt32LE(ptr + 24);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const externalAttrs = zipBuf.readUInt32LE(ptr + 38);
    const localHeaderOffset = zipBuf.readUInt32LE(ptr + 42);

    if (ptr + 46 + nameLen + extraLen + commentLen > zipBuf.length) {
      throw new Error('Malformed zip archive: truncated entry metadata');
    }
    const entryName = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;

    const segments = entryName.split('/').filter(Boolean);
    if (segments.includes('..')) {
      throw new Error(`Refusing path-traversal zip entry: ${entryName}`);
    }
    const base = segments.length > 0 ? segments[segments.length - 1] : '';
    if (base !== binaryName || entryName.endsWith('/')) continue;

    const unixFileType = (externalAttrs >>> 16) & 0o170000;
    if (unixFileType === 0o120000) {
      throw new Error(`Refusing symlink zip entry for ${binaryName}`);
    }
    if (uncompSize === 0 || uncompSize > maxBytes) {
      throw new Error(`Refusing invalid ${binaryName} binary size (${uncompSize} bytes)`);
    }
    if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error('Malformed zip archive: invalid Local File Header');
    }
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBuf.length) {
      throw new Error('Malformed zip archive: compressed data out of bounds');
    }

    const rawData = zipBuf.subarray(dataStart, dataEnd);
    let extracted;
    if (method === 0) {
      extracted = Buffer.from(rawData);
    } else if (method === 8) {
      extracted = zlib.inflateRawSync(rawData, { maxOutputLength: maxBytes });
    } else {
      throw new Error(`Unsupported zip compression method ${method} for ${binaryName}`);
    }
    if (extracted.length !== uncompSize) {
      throw new Error(`Zip size mismatch for ${binaryName}: expected ${uncompSize}, got ${extracted.length}`);
    }
    return extracted;
  }

  throw new Error(`Binary "${binaryName}" not found inside .zip release archive`);
}

function fetchReleaseBufferAsync(rawUrl, options = {}) {
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_RELEASE_ARCHIVE_BYTES;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_HTTPS_TIMEOUT_MS;
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : MAX_RELEASE_REDIRECTS;
  const httpsGet = options.httpsGetFn || https.get;

  return new Promise((resolve, reject) => {
    const step = (targetUrl, redirectsRemaining) => {
      let parsedUrl;
      try {
        parsedUrl = validateReleaseUrl(targetUrl);
      } catch (err) {
        reject(err);
        return;
      }

      let settled = false;
      const fail = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
      const done = (buf) => {
        if (!settled) {
          settled = true;
          resolve(buf);
        }
      };

      const req = httpsGet(
        parsedUrl,
        {
          headers: {
            'User-Agent': 'rainmaker-install-tools',
            Accept: 'application/octet-stream, text/plain, */*',
          },
          rejectUnauthorized: true,
          timeout: timeoutMs,
        },
        (res) => {
          const status = Number(res.statusCode || 0);
          if (status >= 300 && status < 400) {
            res.resume();
            if (redirectsRemaining <= 0) {
              fail(new Error(`Exceeded maximum ${maxRedirects} redirects`));
              return;
            }
            const location = res.headers && res.headers.location;
            if (typeof location !== 'string' || !location.trim()) {
              fail(new Error(`HTTP ${status} redirect missing Location header`));
              return;
            }
            let nextUrl;
            try {
              nextUrl = new URL(location, parsedUrl).toString();
              validateReleaseUrl(nextUrl);
            } catch (err) {
              fail(err);
              return;
            }
            step(nextUrl, redirectsRemaining - 1);
            return;
          }

          if (status !== 200) {
            res.resume();
            fail(new Error(`HTTPS release download failed with HTTP ${status}`));
            return;
          }

          const chunks = [];
          let total = 0;
          res.on('data', (chunk) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
              req.destroy();
              fail(new Error(`Release download exceeded ${maxBytes} bytes limit`));
              return;
            }
            chunks.push(buf);
          });
          res.on('error', (err) => fail(err));
          res.on('end', () => done(Buffer.concat(chunks, total)));
        }
      );

      req.on('timeout', () => req.destroy(new Error(`HTTPS download timed out after ${timeoutMs}ms`)));
      req.on('error', (err) => fail(err));
    };

    step(rawUrl, maxRedirects);
  });
}

function fetchReleaseBufferSync(rawUrl, options = {}) {
  validateReleaseUrl(rawUrl);
  if (typeof options.fetchFn === 'function') {
    const res = options.fetchFn(rawUrl, options);
    if (Buffer.isBuffer(res)) return res;
    if (typeof res === 'string') return Buffer.from(res, 'utf8');
    throw new Error('Custom fetchFn must return a Buffer or string');
  }

  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_RELEASE_ARCHIVE_BYTES;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_HTTPS_TIMEOUT_MS;
  const spawnFn = options.spawnFn || spawnSync;
  const workerCode = [
    'const mod = require(process.argv[1]);',
    'mod.fetchReleaseBufferAsync(process.argv[2], {',
    '  maxBytes: Number(process.argv[3]),',
    '  timeoutMs: Number(process.argv[4]),',
    '}).then((buf) => {',
    '  process.stdout.write(buf);',
    '}).catch((err) => {',
    '  process.stderr.write(String((err && err.message) || err));',
    '  process.exit(1);',
    '});',
  ].join(' ');

  const res = spawnFn(
    process.execPath,
    ['-e', workerCode, __filename, String(rawUrl), String(maxBytes), String(timeoutMs)],
    {
      env: scrubChildEnv(options.env || process.env),
      timeout: timeoutMs + 3000,
      maxBuffer: maxBytes + 65536,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  if (!res || res.error || res.status !== 0) {
    const detail = res && res.error
      ? res.error.message
      : String((res && res.stderr ? res.stderr.toString('utf8') : '') || '').trim();
    throw new Error(detail || 'HTTPS release download failed');
  }
  return Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout || '');
}

function installCrewGraphFromRelease(options = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const releaseAsset = getCrewGraphReleaseAsset(platform, arch);
  if (!releaseAsset) {
    return {
      ok: false,
      error: `No prebuilt crew-graph release asset for ${normalizePlatform(platform)}:${normalizeArch(arch)}`,
    };
  }

  try {
    const checksumsBuf = fetchReleaseBufferSync(releaseAsset.checksumsUrl, {
      env,
      maxBytes: MAX_CHECKSUMS_BYTES,
      timeoutMs: options.timeoutMs,
      fetchFn: options.fetchFn,
      spawnFn: options.spawnFn,
    });
    const expectedSha256 = parseSha256Sums(checksumsBuf.toString('utf8'), releaseAsset.asset);

    const archiveBuf = fetchReleaseBufferSync(releaseAsset.assetUrl, {
      env,
      maxBytes: MAX_RELEASE_ARCHIVE_BYTES,
      timeoutMs: options.timeoutMs,
      fetchFn: options.fetchFn,
      spawnFn: options.spawnFn,
    });
    const verifiedSha256 = verifyBufferSha256(archiveBuf, expectedSha256);

    const binaryBuf = releaseAsset.format === 'zip'
      ? extractBinaryFromZip(archiveBuf, releaseAsset.binaryName, MAX_RELEASE_BINARY_BYTES)
      : extractBinaryFromTarGz(archiveBuf, releaseAsset.binaryName, MAX_RELEASE_BINARY_BYTES);

    const targetDir = path.resolve(options.installDir || path.join(getHomeDir(env), '.local', 'bin'));
    const destPath = path.join(targetDir, releaseAsset.binaryName);

    assertNoAncestorSymlinks(targetDir, 'crew-graph install dir');
    assertNotSymlinkIfExists(targetDir, 'crew-graph install dir');
    assertNotSymlinkIfExists(destPath, 'crew-graph binary');

    writeAtomicNoFollow(destPath, binaryBuf, {
      label: 'crew-graph binary',
      mode: 0o755,
      dirMode: 0o700,
    });

    return {
      ok: true,
      installedPath: destPath,
      sha256: verifiedSha256,
      asset: releaseAsset.asset,
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err),
    };
  }
}

function detectPackageManagers(env = process.env, options = {}) {
  const platform = options.platform || process.platform;
  const detected = {};
  for (const [mgr, bins] of Object.entries(PACKAGE_MANAGER_BINARIES)) {
    for (const bin of bins) {
      const found = findExecutable(bin, env, {
        platform,
        includeDefaultDirs: options.includeDefaultDirs,
      });
      if (found) {
        detected[mgr] = found;
        break;
      }
    }
  }
  return detected;
}

function detectToolBinary(toolId, env = process.env, options = {}) {
  const spec = TOOL_CATALOG[toolId];
  if (!spec) return null;
  for (const bin of spec.binaries) {
    const found = findExecutable(bin, env, options);
    if (found) return found;
  }
  return null;
}

function normalizePlatform(rawPlatform) {
  const p = String(rawPlatform || process.platform).trim().toLowerCase();
  if (p === 'macos' || p === 'mac' || p === 'osx' || p === 'darwin') return 'darwin';
  if (p === 'linux') return 'linux';
  if (p === 'windows' || p === 'win' || p === 'win32') return 'win32';
  throw createCliError(`Unsupported platform "${rawPlatform}". Expected darwin, linux, or win32.`, 2);
}

function selectTargetTools({ tools = [], categories = [] } = {}) {
  const allIds = Object.keys(TOOL_CATALOG);

  const normalizedTools = [];
  if (tools.length > 0) {
    const unknown = [];
    for (const raw of tools) {
      const id = String(raw || '').trim().toLowerCase();
      if (!id) continue;
      if (!TOOL_CATALOG[id]) {
        unknown.push(raw);
      } else if (!normalizedTools.includes(id)) {
        normalizedTools.push(id);
      }
    }
    if (unknown.length > 0) {
      throw createCliError(`Unknown tool ID(s): ${unknown.join(', ')}. Valid IDs: ${allIds.join(', ')}`, 2);
    }
  }

  const wantedCats = new Set();
  let includeAllCats = false;
  if (categories.length > 0) {
    for (const raw of categories) {
      const cat = String(raw || '').trim().toLowerCase();
      if (!cat) continue;
      if (!VALID_CATEGORIES.has(cat)) {
        throw createCliError(`Unknown category "${raw}". Valid categories: graph, data, backlog, all`, 2);
      }
      if (cat === 'all') {
        includeAllCats = true;
      } else {
        wantedCats.add(cat);
      }
    }
  }

  if (normalizedTools.length > 0) {
    if (wantedCats.size > 0 && !includeAllCats) {
      return normalizedTools.filter((id) => wantedCats.has(TOOL_CATALOG[id].category));
    }
    return normalizedTools;
  }

  if (wantedCats.size > 0 && !includeAllCats) {
    return allIds.filter((id) => wantedCats.has(TOOL_CATALOG[id].category));
  }

  return allIds;
}

function resolveInstallCommand(toolId, {
  platform = process.platform,
  arch = process.arch,
  managers = {},
  noSudo = false,
  preferCargo = false,
  isRoot = (typeof process.getuid === 'function' ? process.getuid() === 0 : false),
} = {}) {
  const plat = normalizePlatform(platform);
  const recipe = TOOL_INSTALL_RECIPES[toolId];
  if (!recipe) return null;
  const strategies = recipe[plat] || [];

  let cargoOrPkgPlan = null;
  for (const strat of strategies) {
    const mgrBin = managers[strat.manager];
    if (!mgrBin) continue;

    if (strat.needsRoot && plat === 'linux' && !isRoot) {
      if (noSudo || !managers.sudo) continue;
      cargoOrPkgPlan = {
        manager: strat.manager,
        binary: managers.sudo,
        args: [mgrBin, ...strat.args],
        display: `sudo ${path.basename(mgrBin)} ${strat.args.join(' ')}`,
        note: strat.note || null,
        homepage: recipe.homepage,
      };
      break;
    }

    cargoOrPkgPlan = {
      manager: strat.manager,
      binary: mgrBin,
      args: [...strat.args],
      display: `${path.basename(mgrBin)} ${strat.args.join(' ')}`,
      note: strat.note || null,
      homepage: recipe.homepage,
    };
    break;
  }

  if (toolId === 'crew-graph' && !preferCargo) {
    const releaseAsset = getCrewGraphReleaseAsset(plat, arch);
    if (releaseAsset) {
      return {
        manager: 'release',
        binary: null,
        args: [],
        releaseAsset,
        fallback: cargoOrPkgPlan,
        display: `download SHA-256-verified ${releaseAsset.asset} -> ~/.local/bin/${releaseAsset.binaryName}`,
        note: `Downloads SHA-256-verified ${releaseAsset.asset} from ${CREW_GRAPH_RELEASE_BASE} (falls back to cargo install).`,
        homepage: recipe.homepage,
      };
    }
  }

  if (cargoOrPkgPlan) return cargoOrPkgPlan;

  return {
    manager: null,
    binary: null,
    args: [],
    display: null,
    note: `No supported package manager found on PATH for ${toolId} on ${plat}. Install manually: ${recipe.homepage}`,
    homepage: recipe.homepage,
    suggestedManagers: [...new Set(strategies.map((s) => s.manager))],
  };
}

function isEnclaveBlocked(env = process.env, explicitEnclave = false) {
  if (explicitEnclave === true) return true;
  if (!env || typeof env !== 'object') return false;
  const enc = String(getEnvValue(env, 'CREW_ENCLAVE') || '').trim().toLowerCase();
  const noNet = String(getEnvValue(env, 'CREW_NO_NETWORK') || '').trim().toLowerCase();
  return enc === '1' || enc === 'true' || enc === 'yes' || noNet === '1' || noNet === 'true' || noNet === 'yes';
}

function parseSemverParts(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;
  const m = trimmed.match(SEMVER_TOKEN_RE);
  if (!m) return null;
  const major = Number.parseInt(m[1], 10);
  const minor = Number.parseInt(m[2], 10);
  const patch = Number.parseInt(m[3], 10);
  const prerelease = m[4] || '';
  return {
    major,
    minor,
    patch,
    prerelease,
    normalized: `${major}.${minor}.${patch}${prerelease ? `-${prerelease}` : ''}`,
  };
}

function parseCrewGraphVersion(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const bounded = raw.slice(0, 512);
  for (const tok of bounded.split(/[\s,();]+/)) {
    if (!tok) continue;
    const parsed = parseSemverParts(tok);
    if (parsed) return parsed.normalized;
  }
  return null;
}

function compareSemver(a, b) {
  const pa = parseSemverParts(String(a || ''));
  const pb = parseSemverParts(String(b || ''));
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  return pa.prerelease < pb.prerelease ? -1 : 1;
}

function getCrewGraphVersion(binPath, options = {}) {
  if (typeof binPath !== 'string' || !binPath.trim()) return null;
  const env = options.env || process.env;
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawnSync;
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? Math.min(options.timeoutMs, 10000)
    : DEFAULT_VERSION_TIMEOUT_MS;
  try {
    const res = spawnFn(binPath, ['--version'], {
      encoding: 'utf8',
      shell: false,
      env: scrubChildEnv(env),
      timeout: timeoutMs,
      maxBuffer: 16 * 1024,
    });
    if (!res || res.error || res.status !== 0) return null;
    return parseCrewGraphVersion(`${String(res.stdout || '')}\n${String(res.stderr || '')}`);
  } catch {
    return null;
  }
}

function withCargoForceArg(planEntry) {
  if (!planEntry || planEntry.manager !== 'cargo' || !Array.isArray(planEntry.args)) {
    return planEntry;
  }
  if (planEntry.args.includes('--force')) return planEntry;
  const nextArgs = [...planEntry.args.slice(0, -1), '--force', planEntry.args[planEntry.args.length - 1]];
  const binLabel = planEntry.binary ? path.basename(planEntry.binary) : planEntry.manager;
  return {
    ...planEntry,
    args: nextArgs,
    display: `${binLabel} ${nextArgs.join(' ')}`,
  };
}

function buildInstallPlan(options = {}) {
  const env = options.env || process.env;
  const platform = normalizePlatform(options.platform || process.platform);
  const arch = normalizeArch(options.arch || process.arch);
  const managers = options.managers || detectPackageManagers(env, {
    platform,
    includeDefaultDirs: options.includeDefaultDirs,
  });
  const selectedIds = selectTargetTools({
    tools: options.tools || [],
    categories: options.categories || [],
  });
  const graphOwner = options.graphOwner || readGraphOwner(env, { strict: false });
  if (graphOwner && graphOwner.symlinkRejected && selectedIds.includes('crew-graph')) {
    throw createCliError('Refusing symlinked $CREW_CONFIG_DIR/graph-owner.json', 2);
  }
  const noSudo = Boolean(options.noSudo);
  const preferCargo = Boolean(options.preferCargo);
  const upgrade = Boolean(options.upgrade);
  const enclave = isEnclaveBlocked(env, Boolean(options.enclave));
  const isRoot = typeof options.isRoot === 'boolean'
    ? options.isRoot
    : (typeof process.getuid === 'function' ? process.getuid() === 0 : false);

  const items = selectedIds.map((id) => {
    const spec = TOOL_CATALOG[id];
    const installedPath = options.skipDetectInstalled
      ? null
      : detectToolBinary(id, env, { platform, includeDefaultDirs: options.includeDefaultDirs });
    const installedVersion =
      installedPath && id === 'crew-graph' && !options.skipVersionProbe
        ? getCrewGraphVersion(installedPath, { env, spawnFn: options.versionSpawnFn })
        : null;
    const minVersion = spec.minVersion || null;
    const outdated = Boolean(
      installedVersion && minVersion && compareSemver(installedVersion, minVersion) < 0
    );

    if (id === 'crew-graph' && graphOwner && graphOwner.ownedByFlashmob) {
      return {
        id,
        category: spec.category,
        binaries: [...spec.binaries],
        description: spec.description,
        installed: Boolean(installedPath),
        installedPath: installedPath || null,
        installedVersion,
        minVersion,
        outdated,
        action: 'managed-by-flashmob',
        managedBy: FLASHMOB_OWNER,
        manager: null,
        binary: null,
        args: [],
        command: null,
        note: outdated
          ? `Owned by crew-flashmob ($CREW_CONFIG_DIR/graph-owner.json); installed v${installedVersion} < v${minVersion} — run crew-flashmob graph upgrade.`
          : 'Owned by crew-flashmob ($CREW_CONFIG_DIR/graph-owner.json); manage via crew-flashmob graph status / build / upgrade.',
        homepage: spec.homepage,
        suggestedManagers: [],
      };
    }

    const basePlan = resolveInstallCommand(id, { platform, arch, managers, noSudo, preferCargo, isRoot });
    const wantsUpgrade = Boolean(installedPath && upgrade);
    const plan = wantsUpgrade && basePlan
      ? {
          ...withCargoForceArg(basePlan),
          ...(basePlan.fallback ? { fallback: withCargoForceArg(basePlan.fallback) } : {}),
        }
      : basePlan;
    const canInstall = Boolean(plan && (plan.manager === 'release' || plan.binary));

    let action;
    if (installedPath && !wantsUpgrade) {
      action = 'already-installed';
    } else if (enclave) {
      action = 'blocked-enclave';
    } else if (canInstall) {
      action = wantsUpgrade ? 'upgrade' : 'install';
    } else {
      action = 'manual-required';
    }

    return {
      id,
      category: spec.category,
      binaries: [...spec.binaries],
      description: spec.description,
      installed: Boolean(installedPath),
      installedPath: installedPath || null,
      installedVersion,
      minVersion,
      outdated,
      action,
      manager: plan ? plan.manager : null,
      binary: plan ? plan.binary : null,
      args: plan ? plan.args : [],
      command: plan ? plan.display : null,
      releaseAsset: plan && plan.releaseAsset ? plan.releaseAsset : null,
      fallback: plan && plan.fallback ? plan.fallback : null,
      note: action === 'blocked-enclave'
        ? 'Blocked by --enclave / CREW_ENCLAVE / CREW_NO_NETWORK (offline check only).'
        : (plan ? plan.note : null),
      homepage: plan ? plan.homepage : null,
      suggestedManagers: (plan && plan.suggestedManagers) || [],
    };
  });

  return {
    platform,
    arch,
    enclave,
    managers: Object.keys(managers).sort(),
    graphOwner: {
      owner: (graphOwner && graphOwner.owner) || null,
      ownedByFlashmob: Boolean(graphOwner && graphOwner.ownedByFlashmob),
    },
    totalSelected: items.length,
    alreadyInstalled: items.filter((i) => i.installed).length,
    managedByFlashmob: items.filter((i) => i.action === 'managed-by-flashmob').length,
    toInstall: items.filter((i) => i.action === 'install').length,
    toUpgrade: items.filter((i) => i.action === 'upgrade').length,
    blockedEnclave: items.filter((i) => i.action === 'blocked-enclave').length,
    manualRequired: items.filter((i) => i.action === 'manual-required').length,
    items,
  };
}

function resolveWindowsSafeInvocation(binary, args, env = process.env, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32' || typeof binary !== 'string') {
    return { binary, args };
  }
  const lower = binary.toLowerCase();
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat')) {
    return { binary, args };
  }
  // Prefer sibling .ps1 invoked via pwsh/powershell with shell: false
  const siblingPs1 = binary.slice(0, -4) + '.ps1';
  if (fs.existsSync(siblingPs1)) {
    const pwsh = findExecutable('pwsh', env, { platform })
      || findExecutable('powershell', env, { platform })
      || 'powershell.exe';
    return {
      binary: pwsh,
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', siblingPs1, ...args],
    };
  }
  return { binary, args };
}

function executeInstallPlan(plan, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const checkOnly = Boolean(options.checkOnly);
  const env = scrubChildEnv(options.env || process.env);
  const spawnFn = options.spawnFn || spawnSync;
  const failFast = Boolean(options.failFast);
  const timeoutMs = Math.max(10000, Number(options.timeoutMs) || 300000);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const results = [];
  for (const item of plan.items) {
    if (item.action === 'managed-by-flashmob') {
      const rec = { ...item, status: 'managed-by-flashmob', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }
    if (item.action === 'already-installed') {
      const rec = { ...item, status: 'skipped-installed', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }
    if (item.action === 'blocked-enclave') {
      const rec = { ...item, status: 'blocked-enclave', ok: Boolean(dryRun || checkOnly) };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }
    if (item.action === 'manual-required' || (item.manager !== 'release' && !item.binary)) {
      const rec = { ...item, status: 'manual-required', ok: false };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }
    if (dryRun) {
      const rec = { ...item, status: item.action === 'upgrade' ? 'would-upgrade' : 'would-install', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    const successStatus = item.action === 'upgrade' ? 'upgraded' : 'installed';

    if (item.manager === 'release') {
      const rel = installCrewGraphFromRelease({
        platform: plan.platform,
        arch: options.arch || plan.arch || process.arch,
        env,
        installDir: options.installDir,
        fetchFn: options.fetchFn,
        spawnFn,
        timeoutMs,
      });
      if (rel.ok) {
        const rec = {
          ...item,
          status: successStatus,
          ok: true,
          installedPath: rel.installedPath,
          sha256: rel.sha256,
          exitCode: 0,
          error: null,
        };
        results.push(rec);
        if (onProgress) onProgress(rec);
        continue;
      }

      if (item.fallback && item.fallback.binary) {
        const fbInv = resolveWindowsSafeInvocation(item.fallback.binary, item.fallback.args, env, { platform: plan.platform });
        const fbRes = spawnFn(fbInv.binary, fbInv.args, {
          env,
          encoding: 'utf8',
          timeout: timeoutMs,
          shell: false,
          stdio: options.inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
        });
        const fbOk = !fbRes.error && fbRes.status === 0;
        const rec = {
          ...item,
          manager: item.fallback.manager,
          command: item.fallback.display,
          fallbackFrom: 'release',
          releaseError: rel.error,
          status: fbOk ? successStatus : 'failed',
          ok: fbOk,
          exitCode: typeof fbRes.status === 'number' ? fbRes.status : -1,
          error: fbRes.error
            ? fbRes.error.message
            : (!fbOk ? String(fbRes.stderr || fbRes.stdout || '').trim().slice(0, 400) : null),
        };
        results.push(rec);
        if (onProgress) onProgress(rec);
        if (!fbOk && failFast) break;
        continue;
      }

      const rec = {
        ...item,
        status: 'failed',
        ok: false,
        exitCode: -1,
        error: rel.error,
      };
      results.push(rec);
      if (onProgress) onProgress(rec);
      if (failFast) break;
      continue;
    }

    const inv = resolveWindowsSafeInvocation(item.binary, item.args, env, { platform: plan.platform });
    const res = spawnFn(inv.binary, inv.args, {
      env,
      encoding: 'utf8',
      timeout: timeoutMs,
      shell: false,
      stdio: options.inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const ok = !res.error && res.status === 0;
    const rec = {
      ...item,
      status: ok ? successStatus : 'failed',
      ok,
      exitCode: typeof res.status === 'number' ? res.status : -1,
      error: res.error
        ? res.error.message
        : (!ok ? String(res.stderr || res.stdout || '').trim().slice(0, 400) : null),
    };
    results.push(rec);
    if (onProgress) onProgress(rec);
    if (!ok && failFast) break;
  }

  const installedCount = results.filter((r) => r.status === 'installed').length;
  const upgradedCount = results.filter((r) => r.status === 'upgraded').length;
  const wouldUpgradeCount = results.filter((r) => r.status === 'would-upgrade').length;
  const blockedEnclaveCount = results.filter((r) => r.status === 'blocked-enclave').length;
  const failedCount = results.filter((r) => r.status === 'failed').length;
  const manualCount = results.filter((r) => r.status === 'manual-required').length;
  const managedCount = results.filter((r) => r.status === 'managed-by-flashmob').length;
  return {
    platform: plan.platform,
    dryRun,
    checkOnly,
    managers: plan.managers,
    graphOwner: plan.graphOwner || { owner: null, ownedByFlashmob: false },
    summary: {
      total: plan.totalSelected,
      alreadyInstalled: plan.alreadyInstalled,
      managedByFlashmob: managedCount,
      installed: installedCount,
      upgraded: upgradedCount,
      wouldInstall: results.filter((r) => r.status === 'would-install').length,
      wouldUpgrade: wouldUpgradeCount,
      blockedEnclave: blockedEnclaveCount,
      failed: failedCount,
      manualRequired: manualCount,
    },
    results,
  };
}

function readFlagValue(argv, index, flagName) {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw createCliError(`Missing value for ${flagName}`, 2);
  }
  return next;
}

function splitCsvValues(rawValue, flagName) {
  const items = String(rawValue || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (items.length === 0) {
    throw createCliError(`Empty value for ${flagName}`, 2);
  }
  return items;
}

function parseCliArgs(argv = []) {
  const opts = {
    dryRun: false,
    checkOnly: false,
    upgrade: false,
    enclave: false,
    json: false,
    noSudo: false,
    failFast: false,
    help: false,
    platform: null,
    categories: [],
    tools: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--check' || a === '--list') {
      opts.checkOnly = true;
      opts.dryRun = true;
    } else if (a === '--upgrade') {
      opts.upgrade = true;
    } else if (a === '--enclave') {
      opts.enclave = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--no-sudo') {
      opts.noSudo = true;
    } else if (a === '--fail-fast') {
      opts.failFast = true;
    } else if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if (a === '--platform') {
      opts.platform = readFlagValue(argv, i, '--platform');
      i += 1;
    } else if (a.startsWith('--platform=')) {
      const val = a.slice('--platform='.length).trim();
      if (!val) throw createCliError('Empty value for --platform', 2);
      opts.platform = val;
    } else if (a === '--category' || a === '--categories') {
      const val = readFlagValue(argv, i, a);
      i += 1;
      opts.categories.push(...splitCsvValues(val, a));
    } else if (a.startsWith('--category=') || a.startsWith('--categories=')) {
      const flagName = a.slice(0, a.indexOf('='));
      const val = a.slice(a.indexOf('=') + 1);
      opts.categories.push(...splitCsvValues(val, flagName));
    } else if (a === '--tool' || a === '--tools') {
      const val = readFlagValue(argv, i, a);
      i += 1;
      opts.tools.push(...splitCsvValues(val, a));
    } else if (a.startsWith('--tool=') || a.startsWith('--tools=')) {
      const flagName = a.slice(0, a.indexOf('='));
      const val = a.slice(a.indexOf('=') + 1);
      opts.tools.push(...splitCsvValues(val, flagName));
    } else {
      throw createCliError(`Unknown option: ${a}`, 2);
    }
  }
  return opts;
}

function printUsage() {
  console.log([
    'RainMaker Cross-Platform Local CLI Tool Installer (macOS / Linux / Windows)',
    '',
    'Usage: node scripts/install-tools.js [options]',
    '',
    'Options:',
    '  --dry-run                       Preview exact install plan without installing anything',
    '  --check, --list                 Show installed vs. missing status for optional CLI tools',
    '  --upgrade                       Upgrade already-installed tools (e.g., crew-graph via release / cargo --force)',
    '  --enclave                       Hard-block remote downloads/installs (offline check only)',
    '  --category <list>               Filter by category: graph,data,backlog,all',
    '  --tools <id[,id...]>            Select specific tool IDs only (comma-separated)',
    '  --platform <darwin|linux|win32> Override OS target for --dry-run inspection',
    '  --no-sudo                       Skip Linux root package managers (use user-space managers only)',
    '  --fail-fast                     Stop on first install failure (default: continue remaining tools)',
    '  --json                          Output machine-readable JSON summary',
    '  -h, --help                      Show this help text',
    '',
    'Supported optional CLI tools (4):',
    '  graph:   crew-graph',
    '  data:    jq, duckdb',
    '  backlog: gh',
    '',
    'Note: RainMaker NEVER auto-installs tools during agent turns; this script is strictly user-invoked.',
  ].join('\n'));
}

function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    console.error(`[rainmaker-install-tools] ${err.message}`);
    process.exit(err.exitCode || 2);
  }

  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  let plan;
  try {
    plan = buildInstallPlan({
      platform: opts.platform || process.platform,
      categories: opts.categories,
      tools: opts.tools,
      noSudo: opts.noSudo,
      upgrade: opts.upgrade,
      enclave: opts.enclave,
    });
  } catch (err) {
    console.error(`[rainmaker-install-tools] ${err.message}`);
    process.exit(err.exitCode || 2);
  }

  if (!opts.json) {
    console.log(`RainMaker CLI Tool Installer (${plan.platform}) — detected package managers: ${plan.managers.join(', ') || 'none'}`);
  }

  const report = executeInstallPlan(plan, {
    dryRun: opts.dryRun,
    checkOnly: opts.checkOnly,
    failFast: opts.failFast,
    inheritStdio: !opts.json && !opts.dryRun,
    onProgress: (rec) => {
      if (opts.json) return;
      if (rec.status === 'managed-by-flashmob') {
        const verSuffix = rec.installedVersion
          ? ` (v${rec.installedVersion}${rec.outdated ? `, OUTDATED < v${rec.minVersion}; run crew-flashmob graph upgrade` : ''})`
          : '';
        console.log(`  [owner]   ${rec.id.padEnd(10)} (${rec.category.padEnd(7)}) managed by crew-flashmob ($CREW_CONFIG_DIR/graph-owner.json)${verSuffix}`);
      } else if (rec.status === 'skipped-installed') {
        const verSuffix = rec.installedVersion
          ? ` (v${rec.installedVersion}${rec.outdated ? `, OUTDATED < v${rec.minVersion}; run crew-flashmob graph upgrade or --upgrade` : ''})`
          : '';
        console.log(`  [ok]      ${rec.id.padEnd(10)} (${rec.category.padEnd(7)}) already installed at ${rec.installedPath}${verSuffix}`);
      } else if (rec.status === 'would-install' || rec.status === 'would-upgrade') {
        console.log(`  [plan]    ${rec.id.padEnd(10)} (${rec.category.padEnd(7)}) -> ${rec.command}`);
      } else if (rec.status === 'blocked-enclave') {
        console.log(`  [enclave] ${rec.id.padEnd(10)} (${rec.category.padEnd(7)}) ${rec.note}`);
      } else if (rec.status === 'installed') {
        console.log(`  [added]   ${rec.id.padEnd(10)} (${rec.category.padEnd(7)}) installed via ${rec.manager}`);
      } else if (rec.status === 'upgraded') {
        console.log(`  [upgrade] ${rec.id.padEnd(10)} (${rec.category.padEnd(7)}) upgraded via ${rec.manager}`);
      } else if (rec.status === 'manual-required') {
        console.log(`  [manual]  ${rec.id.padEnd(10)} (${rec.category.padEnd(7)}) ${rec.note}`);
      } else {
        console.log(`  [failed]  ${rec.id.padEnd(10)} (${rec.category.padEnd(7)}) ${rec.command} -> ${rec.error || `exit ${rec.exitCode}`}`);
      }
    },
  });

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const s = report.summary;
    console.log('');
    console.log(
      `Summary: total=${s.total} installed=${s.alreadyInstalled + s.installed} `
      + (s.managedByFlashmob ? `managedByFlashmob=${s.managedByFlashmob} ` : '')
      + (opts.dryRun ? `wouldInstall=${s.wouldInstall} ` : `newlyInstalled=${s.installed} failed=${s.failed} `)
      + `manualRequired=${s.manualRequired}`
    );
  }

  if (!opts.dryRun && (report.summary.failed > 0 || report.summary.blockedEnclave > 0)) {
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  TOOL_CATALOG,
  TOOL_INSTALL_RECIPES,
  PACKAGE_MANAGER_BINARIES,
  VALID_CATEGORIES,
  SCRUBBED_ENV_KEYS,
  ALLOWED_WIN_PATHEXT,
  CREW_GRAPH_REPO_URL,
  CREW_GRAPH_RELEASE_BASE,
  MIN_CREW_GRAPH_VERSION,
  CREW_GRAPH_RELEASE_TARGETS,
  ALLOWED_RELEASE_HOSTS,
  getHomeDir,
  filterWindowsPathext,
  scrubChildEnv,
  isEnclaveBlocked,
  parseCrewGraphVersion,
  compareSemver,
  getCrewGraphVersion,
  findExecutable,
  normalizeArch,
  getCrewGraphReleaseAsset,
  validateReleaseUrl,
  parseSha256Sums,
  verifyBufferSha256,
  extractBinaryFromTarGz,
  extractBinaryFromZip,
  fetchReleaseBufferAsync,
  fetchReleaseBufferSync,
  installCrewGraphFromRelease,
  detectPackageManagers,
  detectToolBinary,
  normalizePlatform,
  selectTargetTools,
  resolveInstallCommand,
  resolveWindowsSafeInvocation,
  buildInstallPlan,
  executeInstallPlan,
  parseCliArgs,
  printUsage,
  main,
};
