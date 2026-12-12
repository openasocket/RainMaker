#!/usr/bin/env node
'use strict';
/**
 * Zero-dependency, zero-token daily (24-hour) solo-mode auto-update checker &
 * CLI-harness updater for RainMaker.
 *
 * - Defers cleanly to CrewFlashMob (`status: "deferred_to_flashmob"`) whenever
 *   `$CREW_CONFIG_DIR/registry/personas/flashmob.json` exists and CrewFlashMob
 *   auto-update + persona updates are enabled (`$CREW_CONFIG_DIR/auto-update.json`).
 * - Persists state atomically (0o600, symlink fail-closed via lstatSync) in
 *   `$CREW_CONFIG_DIR/auto-update/rainmaker.json` with an exclusive `wx` lockfile
 *   (`rainmaker.lock`, 5-minute stale guard).
 * - Default schedule: checks every 24 hours (`DEFAULT_INTERVAL_HOURS = 24`,
 *   configurable 1..168h; disableable via `CREW_AUTO_UPDATE=0` or config).
 * - Applies updates automatically ONLY inside supported CLI harnesses (`claude`,
 *   `codex`, `antigravity`, `grok`, `gemini`, `copilot`, `pi`, `opencode`) —
 *   never inside Crew Desktop (`CREW_APP=1`) or `NODE_TEST_CONTEXT`.
 * - Hard-blocks all outbound network traffic under `CREW_ENCLAVE=1` or
 *   `CREW_NO_NETWORK=1`.
 * - Never overwrites a dirty local git worktree (reports `update_available`).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const {
  assertNoAncestorSymlinks,
  assertNotSymlinkIfExists,
  readRegularFileBounded,
  writeAtomicNoFollow,
  isPlainObject,
} = require('./fs-safe');

const ROOT = path.resolve(__dirname, '..');
const AUTO_UPDATE_CLI_PATH = __filename;

const AUTO_UPDATE_SCHEMA_VERSION = 1;
const DEFAULT_INTERVAL_HOURS = 24;
const MIN_INTERVAL_HOURS = 1;
const MAX_INTERVAL_HOURS = 168;
const MAX_STATE_FILE_BYTES = 16 * 1024;
const MAX_GITHUB_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_HTTP_TIMEOUT_MS = 5000;
const DEFAULT_GIT_TIMEOUT_MS = 20000;
const DEFAULT_INSTALL_TIMEOUT_MS = 45000;
const LOCK_STALE_MS = 5 * 60 * 1000;
const MAX_AUTO_UPDATE_CLI_BYTES = 8192;

const REPO_SLUG = 'openasocket/RainMaker';
const REPO_GIT_URL = `https://github.com/${REPO_SLUG}.git`;
const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;

const CLI_HARNESS_IDS = Object.freeze(
  new Set([
    'claude',
    'codex',
    'antigravity',
    'grok',
    'gemini',
    'copilot',
    'pi',
    'opencode',
  ])
);

const HARDENED_GIT_FLAGS = Object.freeze([
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.symlinks=false',
  '-c', 'protocol.file.allow=never',
]);

const VALID_SEMVER_RE = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-([0-9A-Za-z.-]{1,32}))?$/;

const ENV_HARNESS_PROBES = Object.freeze([
  {
    host: 'antigravity',
    vars: [
      'ANTIGRAVITY_CLI',
      'AGY_SESSION_ID',
      'ANTIGRAVITY_SESSION_ID',
      'ANTIGRAVITY_CONVERSATION_ID',
      'ANTIGRAVITY_AGENT',
      'AGY_CONFIG_DIR',
    ],
  },
  { host: 'claude', vars: ['CLAUDE_PLUGIN_ROOT', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'] },
  { host: 'codex', vars: ['CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_CI'] },
  { host: 'grok', vars: ['GROK_SESSION_ID', 'GROK_HOOK_EVENT', 'GROK_WORKSPACE_ROOT', 'GROK_LEADER_SOCKET'] },
  { host: 'cursor', vars: ['CURSOR_PLUGIN_ROOT', 'CURSOR_AGENT', 'CURSOR_TRACE_ID'] },
  { host: 'gemini', vars: ['GEMINI_CLI', 'GEMINI_EXTENSION_DIR', 'GEMINI_EXTENSION_ROOT'] },
  { host: 'copilot', vars: ['COPILOT_CLI', 'GITHUB_COPILOT_CLI'] },
  { host: 'opencode', vars: ['OPENCODE', 'OPENCODE_SESSION_ID', 'KILO_SESSION_ID'] },
  { host: 'pi', vars: ['PI_CODING_AGENT', 'PI_CODING_AGENT_DIR', 'OMP_SESSION_ID'] },
]);

function hasNonEmptyEnv(env, name) {
  return Boolean(env && env[name] !== undefined && String(env[name]).trim() !== '');
}

function getHomeDir(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  return (
    (hasNonEmptyEnv(safeEnv, 'HOME') && String(safeEnv.HOME).trim()) ||
    (hasNonEmptyEnv(safeEnv, 'USERPROFILE') && String(safeEnv.USERPROFILE).trim()) ||
    os.homedir()
  );
}

function resolveCrewConfigDir(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  if (hasNonEmptyEnv(safeEnv, 'CREW_CONFIG_DIR')) {
    return path.resolve(String(safeEnv.CREW_CONFIG_DIR).trim());
  }
  const home = getHomeDir(safeEnv);
  const configBase = hasNonEmptyEnv(safeEnv, 'XDG_CONFIG_HOME')
    ? path.resolve(String(safeEnv.XDG_CONFIG_HOME).trim())
    : path.join(home, '.config');
  return path.join(configBase, 'crew');
}

function normalizeSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = VALID_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const pre = match[4] ? `-${match[4]}` : '';
  return `${major}.${minor}.${patch}${pre}`;
}

function parseSemverParts(raw) {
  const norm = normalizeSemver(raw);
  if (!norm) return null;
  const match = VALID_SEMVER_RE.exec(norm);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
  };
}

/**
 * Compare two semver strings (`a` vs `b`).
 * Returns 1 if a > b, -1 if a < b, 0 if equal, or null if either is invalid.
 */
function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease === pb.prerelease) return 0;
  return pa.prerelease > pb.prerelease ? 1 : -1;
}

function parseIntervalHours(raw, fallback = DEFAULT_INTERVAL_HOURS) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < MIN_INTERVAL_HOURS || n > MAX_INTERVAL_HOURS) {
    throw new Error(
      `Invalid auto-update interval "${raw}": expected integer hours between ${MIN_INTERVAL_HOURS} and ${MAX_INTERVAL_HOURS}`
    );
  }
  return n;
}

function parseEnvBool(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return null;
}

function sanitizeShortText(raw, maxLen = 160) {
  if (raw === undefined || raw === null) return null;
  const cleaned = String(raw).replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`;
}

function readManifestVersionSafe(filePath, stopDir) {
  try {
    assertNoAncestorSymlinks(filePath, 'manifest', stopDir);
    const raw = readRegularFileBounded(filePath, 65536, 'manifest', stopDir);
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    return normalizeSemver(parsed.version);
  } catch {
    return null;
  }
}

function readInstalledVersion(rootDir = ROOT) {
  const resolvedRoot = path.resolve(rootDir);
  return (
    readManifestVersionSafe(path.join(resolvedRoot, 'package.json'), resolvedRoot) ||
    readManifestVersionSafe(path.join(resolvedRoot, 'crew-persona.json'), resolvedRoot) ||
    '0.0.0'
  );
}

function isEnclaveOrNoNetwork(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  return (
    parseEnvBool(safeEnv.CREW_ENCLAVE) === true ||
    parseEnvBool(safeEnv.CREW_NO_NETWORK) === true
  );
}

function isRunningInCliHarness(env = process.env, explicitHarness = null) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  const explicit =
    explicitHarness !== null && explicitHarness !== undefined && String(explicitHarness).trim() !== ''
      ? String(explicitHarness).trim().toLowerCase()
      : null;

  // Crew Desktop sets CREW_APP (never auto-update as a CLI harness there unless explicitly overridden).
  const crewAppBool = parseEnvBool(safeEnv.CREW_APP);
  if ((hasNonEmptyEnv(safeEnv, 'CREW_APP') && crewAppBool !== false) && !explicit) {
    return { isCliHarness: false, harness: 'crew', source: 'env:CREW_APP' };
  }
  if (hasNonEmptyEnv(safeEnv, 'CREW_RUN_ID') && !explicit) {
    return { isCliHarness: false, harness: 'crew', source: 'env:CREW_RUN_ID' };
  }

  if (explicit && explicit !== 'auto') {
    return {
      isCliHarness: CLI_HARNESS_IDS.has(explicit),
      harness: explicit,
      source: 'explicit',
    };
  }

  if (hasNonEmptyEnv(safeEnv, 'CREW_HARNESS')) {
    const h = String(safeEnv.CREW_HARNESS).trim().toLowerCase();
    if (h && h !== 'auto') {
      return {
        isCliHarness: CLI_HARNESS_IDS.has(h),
        harness: h,
        source: 'env:CREW_HARNESS',
      };
    }
  }

  for (const probe of ENV_HARNESS_PROBES) {
    for (const varName of probe.vars) {
      if (hasNonEmptyEnv(safeEnv, varName)) {
        return {
          isCliHarness: CLI_HARNESS_IDS.has(probe.host),
          harness: probe.host,
          source: `env:${varName}`,
        };
      }
    }
  }

  return { isCliHarness: false, harness: 'unknown', source: 'undetected' };
}

function resolveAutoUpdatePaths(env = process.env) {
  const cfgDir = resolveCrewConfigDir(env);
  const autoUpdateDir = path.join(cfgDir, 'auto-update');
  return {
    cfgDir,
    autoUpdateDir,
    statePath: path.join(autoUpdateDir, 'rainmaker.json'),
    lockPath: path.join(autoUpdateDir, 'rainmaker.lock'),
    flashmobRegistryPath: path.join(cfgDir, 'registry', 'personas', 'flashmob.json'),
    flashmobAutoUpdatePath: path.join(cfgDir, 'auto-update.json'),
  };
}

/**
 * Defer to CrewFlashMob's 8-hour persona auto-updater whenever CrewFlashMob is
 * installed (`$CREW_CONFIG_DIR/registry/personas/flashmob.json`) AND neither
 * CrewFlashMob auto-update (`enabled`) nor persona updates (`updatePersonas`)
 * are disabled. Fail closed on symlinks in the registry path.
 */
function shouldDeferToFlashmob(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  const { cfgDir, flashmobRegistryPath, flashmobAutoUpdatePath } = resolveAutoUpdatePaths(safeEnv);

  let regStat;
  try {
    assertNoAncestorSymlinks(flashmobRegistryPath, 'flashmob registry', cfgDir);
    regStat = assertNotSymlinkIfExists(flashmobRegistryPath, 'flashmob registry');
  } catch {
    return { defer: false, reason: 'flashmob_registry_invalid', flashmobInstalled: false };
  }

  if (!regStat || !regStat.isFile()) {
    return { defer: false, reason: 'flashmob_not_installed', flashmobInstalled: false };
  }

  if (parseEnvBool(safeEnv.CREW_AUTO_UPDATE) === false) {
    return { defer: false, reason: 'flashmob_disabled_env', flashmobInstalled: true };
  }
  const envPersonas = parseEnvBool(safeEnv.CREW_AUTO_UPDATE_PERSONAS);
  if (envPersonas === false) {
    return { defer: false, reason: 'flashmob_personas_disabled_env', flashmobInstalled: true };
  }

  try {
    assertNoAncestorSymlinks(flashmobAutoUpdatePath, 'flashmob auto-update config', cfgDir);
    const cfgStat = assertNotSymlinkIfExists(flashmobAutoUpdatePath, 'flashmob auto-update config');
    if (cfgStat && cfgStat.isFile() && cfgStat.size > 0 && cfgStat.size <= MAX_STATE_FILE_BYTES) {
      const raw = readRegularFileBounded(
        flashmobAutoUpdatePath,
        MAX_STATE_FILE_BYTES,
        'flashmob auto-update config',
        cfgDir
      );
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        if (parsed.enabled === false) {
          return { defer: false, reason: 'flashmob_disabled', flashmobInstalled: true };
        }
        if (parsed.updatePersonas === false && envPersonas !== true) {
          return { defer: false, reason: 'flashmob_personas_disabled', flashmobInstalled: true };
        }
      }
    }
  } catch {
    // CrewFlashMob itself fails open to enabled defaults when auto-update.json is absent/unreadable.
  }

  return { defer: true, reason: 'deferred_to_flashmob', flashmobInstalled: true };
}

function defaultAutoUpdateState(rootDir = ROOT) {
  return {
    schemaVersion: AUTO_UPDATE_SCHEMA_VERSION,
    enabled: true,
    intervalHours: DEFAULT_INTERVAL_HOURS,
    installedVersion: readInstalledVersion(rootDir),
    latestVersion: null,
    lastCheckedAt: null,
    lastCheckStatus: 'idle',
    lastUpdatedAt: null,
    lastUpdatedFrom: null,
    lastHarness: null,
    lastError: null,
    sourceRepo: REPO_SLUG,
  };
}

function readAutoUpdateState(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const rootDir = opts.rootDir || ROOT;
  const defaults = defaultAutoUpdateState(rootDir);
  const { cfgDir, statePath } = resolveAutoUpdatePaths(env);

  let merged = { ...defaults };
  try {
    assertNoAncestorSymlinks(statePath, 'rainmaker auto-update config', cfgDir);
    const st = assertNotSymlinkIfExists(statePath, 'rainmaker auto-update config');
    if (st && st.isFile() && st.size > 0 && st.size <= MAX_STATE_FILE_BYTES) {
      const raw = readRegularFileBounded(
        statePath,
        MAX_STATE_FILE_BYTES,
        'rainmaker auto-update config',
        cfgDir
      );
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        const intervalHours = Number.isInteger(parsed.intervalHours) &&
          parsed.intervalHours >= MIN_INTERVAL_HOURS &&
          parsed.intervalHours <= MAX_INTERVAL_HOURS
          ? parsed.intervalHours
          : DEFAULT_INTERVAL_HOURS;
        merged = {
          ...defaults,
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : defaults.enabled,
          intervalHours,
          installedVersion: defaults.installedVersion,
          latestVersion: normalizeSemver(parsed.latestVersion),
          lastCheckedAt: typeof parsed.lastCheckedAt === 'string' && parsed.lastCheckedAt.trim()
            ? parsed.lastCheckedAt.trim()
            : null,
          lastCheckStatus: typeof parsed.lastCheckStatus === 'string' && parsed.lastCheckStatus.trim()
            ? sanitizeShortText(parsed.lastCheckStatus, 40)
            : 'idle',
          lastUpdatedAt: typeof parsed.lastUpdatedAt === 'string' && parsed.lastUpdatedAt.trim()
            ? parsed.lastUpdatedAt.trim()
            : null,
          lastUpdatedFrom: normalizeSemver(parsed.lastUpdatedFrom),
          lastHarness: typeof parsed.lastHarness === 'string' && parsed.lastHarness.trim()
            ? sanitizeShortText(parsed.lastHarness, 32)
            : null,
          lastError: sanitizeShortText(parsed.lastError, 160),
        };
      }
    }
  } catch {
    // Fail open to safe defaults when state file is absent or unreadable;
    // writeAutoUpdateState/lock paths still fail closed on symlinks.
  }

  if (!opts.ignoreEnvKillSwitch) {
    const crewOverride = parseEnvBool(env.CREW_AUTO_UPDATE);
    const rmOverride = parseEnvBool(env.RAINMAKER_AUTO_UPDATE);
    if (crewOverride === false || rmOverride === false) {
      merged.enabled = false;
    }
  }

  return merged;
}

function writeAutoUpdateState(nextState, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const rootDir = opts.rootDir || ROOT;
  const { cfgDir, autoUpdateDir, statePath } = resolveAutoUpdatePaths(env);

  assertNoAncestorSymlinks(statePath, 'rainmaker auto-update config', cfgDir);
  assertNotSymlinkIfExists(statePath, 'rainmaker auto-update config');
  fs.mkdirSync(autoUpdateDir, { recursive: true, mode: 0o700 });

  const defaults = defaultAutoUpdateState(rootDir);
  const payload = {
    schemaVersion: AUTO_UPDATE_SCHEMA_VERSION,
    enabled: typeof nextState.enabled === 'boolean' ? nextState.enabled : defaults.enabled,
    intervalHours: parseIntervalHours(nextState.intervalHours, defaults.intervalHours),
    installedVersion: normalizeSemver(nextState.installedVersion) || defaults.installedVersion,
    latestVersion: normalizeSemver(nextState.latestVersion),
    lastCheckedAt: typeof nextState.lastCheckedAt === 'string' && nextState.lastCheckedAt.trim()
      ? nextState.lastCheckedAt.trim()
      : null,
    lastCheckStatus: sanitizeShortText(nextState.lastCheckStatus, 40) || 'idle',
    lastUpdatedAt: typeof nextState.lastUpdatedAt === 'string' && nextState.lastUpdatedAt.trim()
      ? nextState.lastUpdatedAt.trim()
      : null,
    lastUpdatedFrom: normalizeSemver(nextState.lastUpdatedFrom),
    lastHarness: sanitizeShortText(nextState.lastHarness, 32),
    lastError: sanitizeShortText(nextState.lastError, 160),
    sourceRepo: REPO_SLUG,
  };

  writeAtomicNoFollow(statePath, `${JSON.stringify(payload, null, 2)}\n`, {
    label: 'rainmaker auto-update config',
    mode: 0o600,
    dirMode: 0o700,
    stopDir: cfgDir,
  });
  return payload;
}

function updateAutoUpdateConfig(patch = {}, options = {}) {
  const current = readAutoUpdateState({ ...options, ignoreEnvKillSwitch: true });
  const next = { ...current };
  if (patch.toggle === true) {
    next.enabled = !current.enabled;
  } else if (typeof patch.enabled === 'boolean') {
    next.enabled = patch.enabled;
  }
  if (patch.intervalHours !== undefined) {
    next.intervalHours = parseIntervalHours(patch.intervalHours, current.intervalHours);
  }
  return writeAutoUpdateState(next, options);
}

function isUpdateCheckDue(state, nowMs = Date.now()) {
  const s = state && typeof state === 'object' ? state : defaultAutoUpdateState();
  const intervalHours = Number.isInteger(s.intervalHours) &&
    s.intervalHours >= MIN_INTERVAL_HOURS &&
    s.intervalHours <= MAX_INTERVAL_HOURS
    ? s.intervalHours
    : DEFAULT_INTERVAL_HOURS;
  const intervalMs = intervalHours * 60 * 60 * 1000;

  if (!s.enabled) {
    return { due: false, reason: 'disabled', intervalMs, nextCheckAt: null };
  }
  if (!s.lastCheckedAt) {
    return { due: true, reason: 'never_checked', intervalMs, nextCheckAt: new Date(nowMs).toISOString() };
  }
  const lastMs = Date.parse(s.lastCheckedAt);
  if (!Number.isFinite(lastMs)) {
    return { due: true, reason: 'invalid_timestamp', intervalMs, nextCheckAt: new Date(nowMs).toISOString() };
  }
  const nextMs = lastMs + intervalMs;
  if (nowMs >= nextMs) {
    return { due: true, reason: 'interval_elapsed', intervalMs, nextCheckAt: new Date(nextMs).toISOString() };
  }
  return { due: false, reason: 'not_due', intervalMs, nextCheckAt: new Date(nextMs).toISOString() };
}

function tryAcquireUpdateLock(lockPath, autoUpdateDir, cfgDir, nowMs = Date.now()) {
  try {
    assertNoAncestorSymlinks(lockPath, 'rainmaker auto-update lock', cfgDir);
    fs.mkdirSync(autoUpdateDir, { recursive: true, mode: 0o700 });
    const existing = assertNotSymlinkIfExists(lockPath, 'rainmaker auto-update lock');
    if (existing) {
      if (!existing.isFile()) {
        return null;
      }
      const ageMs = nowMs - existing.mtimeMs;
      if (ageMs < LOCK_STALE_MS) {
        return null;
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        return null;
      }
    }
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(lockPath, flags, 0o600);
    try {
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date(nowMs).toISOString() }));
    } finally {
      fs.closeSync(fd);
    }
    return () => {
      try {
        const st = fs.lstatSync(lockPath);
        if (!st.isSymbolicLink() && st.isFile()) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // ignore cleanup races
      }
    };
  } catch {
    return null;
  }
}

function fetchJsonHttps(urlString, { timeoutMs = DEFAULT_HTTP_TIMEOUT_MS, userAgent = 'rainmaker' } = {}, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlString);
    } catch (err) {
      reject(new Error(`Invalid URL: ${err.message}`));
      return;
    }
    if (parsedUrl.protocol !== 'https:') {
      reject(new Error('Refusing non-HTTPS update check URL'));
      return;
    }

    const req = https.get(
      parsedUrl,
      {
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/vnd.github+json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ((status === 301 || status === 302 || status === 307 || status === 308) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, parsedUrl).toString();
          } catch (err) {
            reject(new Error(`Invalid redirect URL: ${err.message}`));
            return;
          }
          fetchJsonHttps(nextUrl, { timeoutMs, userAgent }, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status} from release check`));
          return;
        }
        const chunks = [];
        let total = 0;
        let oversized = false;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > MAX_GITHUB_RESPONSE_BYTES) {
            oversized = true;
            req.destroy(new Error('Release metadata exceeded 256 KiB cap'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (oversized) return;
          try {
            const text = Buffer.concat(chunks, total).toString('utf8');
            resolve(JSON.parse(text));
          } catch (err) {
            reject(new Error(`Invalid release JSON: ${err.message}`));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Release check timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
  });
}

function fetchLatestVersionViaGitTags({ env = process.env, timeoutMs = DEFAULT_GIT_TIMEOUT_MS, repoGitUrl = REPO_GIT_URL } = {}) {
  const childEnv = { ...(env && typeof env === 'object' ? env : process.env), GIT_TERMINAL_PROMPT: '0' };
  const res = spawnSync(
    'git',
    [...HARDENED_GIT_FLAGS, 'ls-remote', '--tags', '--refs', repoGitUrl, 'v*'],
    {
      env: childEnv,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  if (!res || res.status !== 0 || typeof res.stdout !== 'string') {
    return null;
  }
  let best = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    const idx = line.indexOf('refs/tags/');
    if (idx < 0) continue;
    const tag = line.slice(idx + 'refs/tags/'.length).trim();
    const ver = normalizeSemver(tag);
    if (!ver || ver.includes('-')) continue;
    if (!best || compareSemver(ver, best) > 0) {
      best = ver;
    }
  }
  return best;
}

async function fetchLatestReleaseVersion(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const installedVersion = opts.installedVersion || readInstalledVersion(opts.rootDir || ROOT);
  const timeoutMs = Number.isInteger(opts.timeoutMs) && opts.timeoutMs > 0
    ? opts.timeoutMs
    : DEFAULT_HTTP_TIMEOUT_MS;
  const fetchJson = typeof opts.fetchJson === 'function' ? opts.fetchJson : fetchJsonHttps;

  try {
    const body = await fetchJson(opts.releaseUrl || GITHUB_LATEST_RELEASE_URL, {
      timeoutMs,
      userAgent: `rainmaker/${installedVersion}`,
    });
    const ver = normalizeSemver(body && (body.tag_name || body.name));
    if (ver) {
      return { ok: true, version: ver, source: 'github-releases' };
    }
  } catch (httpErr) {
    if (!opts.noGitFallback) {
      const gitVer = fetchLatestVersionViaGitTags({
        env: opts.env || process.env,
        timeoutMs: Math.max(timeoutMs, 10000),
      });
      if (gitVer) {
        return { ok: true, version: gitVer, source: 'git-tags' };
      }
    }
    return {
      ok: false,
      version: null,
      error: sanitizeShortText(httpErr && httpErr.message ? httpErr.message : String(httpErr), 140),
    };
  }
  return { ok: false, version: null, error: 'Latest release did not contain a valid semver tag' };
}

function runGitSync(args, { cwd, env, timeoutMs = DEFAULT_GIT_TIMEOUT_MS } = {}) {
  const childEnv = { ...(env && typeof env === 'object' ? env : process.env), GIT_TERMINAL_PROMPT: '0' };
  const res = spawnSync('git', [...HARDENED_GIT_FLAGS, ...args], {
    cwd,
    env: childEnv,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 512 * 1024,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    ok: Boolean(res && !res.error && res.status === 0),
    status: res && typeof res.status === 'number' ? res.status : 1,
    stdout: res && typeof res.stdout === 'string' ? res.stdout : '',
    stderr: res && typeof res.stderr === 'string' ? res.stderr : (res && res.error ? res.error.message : ''),
  };
}

function runInstallAllScript(installScriptPath, { cwd, env, timeoutMs = DEFAULT_INSTALL_TIMEOUT_MS } = {}) {
  const res = spawnSync(process.execPath, [installScriptPath, '--no-pull'], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    ok: Boolean(res && !res.error && res.status === 0),
    status: res && typeof res.status === 'number' ? res.status : 1,
    stdout: res && typeof res.stdout === 'string' ? res.stdout : '',
    stderr: res && typeof res.stderr === 'string' ? res.stderr : (res && res.error ? res.error.message : ''),
  };
}

function verifyInstallScriptSafe(installScriptPath, stopDir) {
  assertNoAncestorSymlinks(installScriptPath, 'scripts/install-all.js', stopDir);
  const st = assertNotSymlinkIfExists(installScriptPath, 'scripts/install-all.js');
  return Boolean(st && st.isFile());
}

function applyRainmakerUpdate({
  latestVersion,
  rootDir = ROOT,
  env = process.env,
  runGit = runGitSync,
  runInstallAll = runInstallAllScript,
  repoGitUrl = REPO_GIT_URL,
} = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const hasGitDir = fs.existsSync(path.join(resolvedRoot, '.git'));

  // Strategy 1: Local git checkout — refuse overwriting dirty worktrees; fast-forward clean `main`.
  if (hasGitDir) {
    const statusRes = runGit(['status', '--porcelain'], { cwd: resolvedRoot, env, timeoutMs: 3000 });
    if (!statusRes.ok || statusRes.stdout.trim() !== '') {
      return {
        ok: false,
        skippedDirtyWorktree: true,
        error: 'Local git checkout has uncommitted changes; skipping automatic git pull',
      };
    }

    const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: resolvedRoot, env, timeoutMs: 3000 });
    const remotesRes = runGit(['remote'], { cwd: resolvedRoot, env, timeoutMs: 3000 });
    const remotes = remotesRes.ok ? remotesRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];

    if (branchRes.ok && branchRes.stdout.trim() === 'main' && remotes.includes('origin')) {
      const pullRes = runGit(['pull', '--ff-only', 'origin', 'main', '--tags'], {
        cwd: resolvedRoot,
        env,
        timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
      });
      if (!pullRes.ok) {
        return {
          ok: false,
          error: sanitizeShortText(pullRes.stderr || 'git pull --ff-only failed', 140),
        };
      }
      const installScript = path.join(resolvedRoot, 'scripts', 'install-all.js');
      if (!verifyInstallScriptSafe(installScript, resolvedRoot)) {
        return { ok: false, error: 'scripts/install-all.js missing after git pull' };
      }
      const syncRes = runInstallAll(installScript, { cwd: resolvedRoot, env });
      if (!syncRes.ok) {
        return {
          ok: false,
          error: sanitizeShortText(syncRes.stderr || 'install-all sync failed', 140),
        };
      }
      return {
        ok: true,
        method: 'git-ff-install',
        installedVersion: readInstalledVersion(resolvedRoot),
      };
    }
  }

  // Strategy 2: Standalone/installed copy — shallow-clone release tag into a private temp dir and sync harnesses.
  const safeVer = normalizeSemver(latestVersion);
  if (!safeVer) {
    return { ok: false, error: 'Invalid target version for standalone update' };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `rm-auto-update-${crypto.randomBytes(4).toString('hex')}-`));
  if (process.platform !== 'win32') {
    try { fs.chmodSync(tmpDir, 0o700); } catch { /* ignore */ }
  }
  try {
    const cloneDir = path.join(tmpDir, 'repo');
    const cloneRes = runGit(
      ['clone', '--depth', '1', '--branch', `v${safeVer}`, repoGitUrl, cloneDir],
      { cwd: tmpDir, env, timeoutMs: DEFAULT_GIT_TIMEOUT_MS }
    );
    if (!cloneRes.ok) {
      return {
        ok: false,
        error: sanitizeShortText(cloneRes.stderr || `git clone v${safeVer} failed`, 140),
      };
    }
    const pkgVer = readManifestVersionSafe(path.join(cloneDir, 'package.json'), cloneDir);
    const personaManifestPath = path.join(cloneDir, 'crew-persona.json');
    const hasPersonaManifest = fs.existsSync(personaManifestPath);
    const personaVer = hasPersonaManifest ? readManifestVersionSafe(personaManifestPath, cloneDir) : pkgVer;
    if (pkgVer !== safeVer || (hasPersonaManifest && personaVer !== safeVer)) {
      return {
        ok: false,
        error: `Cloned tag v${safeVer} version mismatch (pkg=${pkgVer || 'invalid'}, persona=${personaVer || 'invalid'})`,
      };
    }
    const installScript = path.join(cloneDir, 'scripts', 'install-all.js');
    if (!verifyInstallScriptSafe(installScript, cloneDir)) {
      return { ok: false, error: 'scripts/install-all.js missing or unsafe in cloned release' };
    }
    const syncRes = runInstallAll(installScript, { cwd: cloneDir, env });
    if (!syncRes.ok) {
      return {
        ok: false,
        error: sanitizeShortText(syncRes.stderr || 'install-all sync failed', 140),
      };
    }
    return {
      ok: true,
      method: 'release-clone-install',
      installedVersion: pkgVer,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Check for RainMaker updates (every `intervalHours`, default 24h) and apply
 * automatically when running standalone in a CLI harness, deferring cleanly to
 * CrewFlashMob when CrewFlashMob's 8h persona updater owns it.
 */
async function checkAndMaybeAutoUpdate(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const rootDir = opts.rootDir || ROOT;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const force = Boolean(opts.force);
  const checkOnly = Boolean(opts.checkOnly);
  const fetchLatest = typeof opts.fetchLatest === 'function' ? opts.fetchLatest : fetchLatestReleaseVersion;
  const applyUpdate = typeof opts.applyUpdate === 'function' ? opts.applyUpdate : applyRainmakerUpdate;

  const state = readAutoUpdateState({ env, rootDir });
  const installedVersion = readInstalledVersion(rootDir);
  const harnessInfo = isRunningInCliHarness(env, opts.harness || null);

  if (!force && !state.enabled) {
    return {
      ok: true,
      checked: false,
      updated: false,
      status: 'skipped_disabled',
      installedVersion,
      latestVersion: state.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state,
    };
  }

  if (isEnclaveOrNoNetwork(env)) {
    const nextState = writeAutoUpdateState(
      {
        ...state,
        installedVersion,
        lastCheckStatus: 'skipped_enclave',
        lastHarness: harnessInfo.harness,
        lastError: null,
      },
      { env, rootDir }
    );
    return {
      ok: true,
      checked: false,
      updated: false,
      status: 'skipped_enclave',
      installedVersion,
      latestVersion: nextState.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state: nextState,
    };
  }

  if (!opts.ignoreFlashmob) {
    const deferral = shouldDeferToFlashmob(env);
    if (deferral.defer) {
      return {
        ok: true,
        checked: false,
        updated: false,
        deferredToFlashmob: true,
        status: 'deferred_to_flashmob',
        reason: deferral.reason,
        installedVersion,
        latestVersion: state.latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: harnessInfo.isCliHarness,
        state,
      };
    }
  }

  const dueInfo = isUpdateCheckDue(state, nowMs);
  if (!force && !dueInfo.due) {
    return {
      ok: true,
      checked: false,
      updated: false,
      status: state.lastCheckStatus || 'not_due',
      reason: dueInfo.reason,
      nextCheckAt: dueInfo.nextCheckAt,
      installedVersion,
      latestVersion: state.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state,
    };
  }

  const { cfgDir, autoUpdateDir, lockPath } = resolveAutoUpdatePaths(env);
  const releaseLock = tryAcquireUpdateLock(lockPath, autoUpdateDir, cfgDir, nowMs);
  if (!releaseLock) {
    return {
      ok: true,
      checked: false,
      updated: false,
      status: 'locked',
      installedVersion,
      latestVersion: state.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state,
    };
  }

  try {
    const latestRes = await fetchLatest({ installedVersion, env, rootDir, timeoutMs: opts.timeoutMs });
    if (!latestRes || !latestRes.ok || !normalizeSemver(latestRes.version)) {
      const errMsg = sanitizeShortText(
        (latestRes && latestRes.error) || 'Failed to resolve latest release version',
        160
      );
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'error',
          lastHarness: harnessInfo.harness,
          lastError: errMsg,
        },
        { env, rootDir }
      );
      return {
        ok: false,
        checked: true,
        updated: false,
        status: 'error',
        error: errMsg,
        installedVersion,
        latestVersion: nextState.latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: harnessInfo.isCliHarness,
        state: nextState,
      };
    }

    const latestVersion = normalizeSemver(latestRes.version);
    const cmp = compareSemver(latestVersion, installedVersion);

    if (cmp === null || cmp <= 0) {
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion,
          latestVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'up_to_date',
          lastHarness: harnessInfo.harness,
          lastError: null,
        },
        { env, rootDir }
      );
      return {
        ok: true,
        checked: true,
        updated: false,
        status: 'up_to_date',
        installedVersion,
        latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: harnessInfo.isCliHarness,
        state: nextState,
      };
    }

    // Newer version is available!
    if (checkOnly) {
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion,
          latestVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'update_available',
          lastHarness: harnessInfo.harness,
          lastError: null,
        },
        { env, rootDir }
      );
      return {
        ok: true,
        checked: true,
        updated: false,
        updateAvailable: true,
        status: 'update_available',
        installedVersion,
        latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: harnessInfo.isCliHarness,
        state: nextState,
      };
    }

    if (!harnessInfo.isCliHarness && !opts.allowNonCli) {
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion,
          latestVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'skipped_non_cli',
          lastHarness: harnessInfo.harness,
          lastError: null,
        },
        { env, rootDir }
      );
      return {
        ok: true,
        checked: true,
        updated: false,
        updateAvailable: true,
        status: 'skipped_non_cli',
        installedVersion,
        latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: false,
        state: nextState,
      };
    }

    // Running in a CLI harness -> apply update automatically!
    const applyRes = await applyUpdate({
      installedVersion,
      latestVersion,
      rootDir,
      env,
      harness: harnessInfo.harness,
    });

    if (applyRes && applyRes.ok) {
      const updatedVersion = normalizeSemver(applyRes.installedVersion) || latestVersion;
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion: updatedVersion,
          latestVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'updated',
          lastUpdatedAt: nowIso,
          lastUpdatedFrom: installedVersion,
          lastHarness: harnessInfo.harness,
          lastError: null,
        },
        { env, rootDir }
      );
      return {
        ok: true,
        checked: true,
        updated: true,
        status: 'updated',
        method: applyRes.method || 'auto',
        previousVersion: installedVersion,
        installedVersion: updatedVersion,
        latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: true,
        state: nextState,
      };
    }

    const applyErr = sanitizeShortText(
      (applyRes && applyRes.error) || 'Failed to apply RainMaker update',
      160
    );
    const nextStatus = applyRes && applyRes.skippedDirtyWorktree ? 'update_available' : 'error';
    const nextState = writeAutoUpdateState(
      {
        ...state,
        installedVersion,
        latestVersion,
        lastCheckedAt: nowIso,
        lastCheckStatus: nextStatus,
        lastHarness: harnessInfo.harness,
        lastError: applyErr,
      },
      { env, rootDir }
    );
    return {
      ok: nextStatus === 'update_available',
      checked: true,
      updated: false,
      updateAvailable: true,
      status: nextStatus,
      error: applyErr,
      installedVersion,
      latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: true,
      state: nextState,
    };
  } finally {
    releaseLock();
  }
}

/**
 * Fast (< 1 ms) non-blocking trigger called by RainMaker's SessionStart hook.
 * Spawns a detached, unref'd background updater ONLY when:
 *   1. Not running inside a test runner (`NODE_TEST_CONTEXT`)
 *   2. Not in enclave / no-network mode (`CREW_ENCLAVE=1` / `CREW_NO_NETWORK=1`)
 *   3. Running inside a CLI harness (never Crew Desktop `CREW_APP=1`)
 *   4. CrewFlashMob is NOT owning updates (`shouldDeferToFlashmob` is false)
 *   5. Auto-update is enabled and >= `intervalHours` (default 24h) elapsed
 *   6. No active non-stale lockfile exists
 */
function maybeSpawnBackgroundUpdateCheck(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const spawnFn = typeof opts.spawn === 'function' ? opts.spawn : spawn;

  if (
    env.NODE_TEST_CONTEXT &&
    !opts.allowInTest &&
    parseEnvBool(env.CREW_AUTO_UPDATE_ALLOW_IN_TEST) !== true
  ) {
    return { spawned: false, reason: 'test_context' };
  }
  if (isEnclaveOrNoNetwork(env)) {
    return { spawned: false, reason: 'enclave' };
  }

  const harnessInfo = isRunningInCliHarness(env, opts.harness || null);
  if (!harnessInfo.isCliHarness) {
    return { spawned: false, reason: 'non_cli_harness', harness: harnessInfo.harness };
  }

  const deferral = shouldDeferToFlashmob(env);
  if (deferral.defer) {
    return { spawned: false, reason: 'deferred_to_flashmob', harness: harnessInfo.harness };
  }

  const state = readAutoUpdateState({ env, rootDir: opts.rootDir || ROOT });
  const due = isUpdateCheckDue(state, nowMs);
  if (!due.due) {
    return { spawned: false, reason: due.reason, nextCheckAt: due.nextCheckAt };
  }

  const { cfgDir, lockPath } = resolveAutoUpdatePaths(env);
  try {
    assertNoAncestorSymlinks(lockPath, 'rainmaker auto-update lock', cfgDir);
    const lockSt = assertNotSymlinkIfExists(lockPath, 'rainmaker auto-update lock');
    if (lockSt && lockSt.isFile() && nowMs - lockSt.mtimeMs < LOCK_STALE_MS) {
      return { spawned: false, reason: 'locked' };
    }
  } catch {
    return { spawned: false, reason: 'lock_error' };
  }

  const cliPath = opts.cliPath || AUTO_UPDATE_CLI_PATH;
  const child = spawnFn(
    process.execPath,
    [cliPath, 'check', '--background', '--harness', harnessInfo.harness],
    {
      detached: true,
      stdio: 'ignore',
      env,
      shell: false,
      windowsHide: true,
    }
  );
  if (child && typeof child.unref === 'function') {
    child.unref();
  }
  return { spawned: true, reason: due.reason, harness: harnessInfo.harness };
}

function getAutoUpdateStatusSummary(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const state = readAutoUpdateState({ env, rootDir: opts.rootDir || ROOT });
  const due = isUpdateCheckDue(state, nowMs);
  const harnessInfo = isRunningInCliHarness(env, opts.harness || null);
  const deferral = shouldDeferToFlashmob(env);
  return {
    schemaVersion: AUTO_UPDATE_SCHEMA_VERSION,
    enabled: state.enabled,
    intervalHours: state.intervalHours,
    installedVersion: state.installedVersion,
    latestVersion: state.latestVersion,
    lastCheckedAt: state.lastCheckedAt,
    nextCheckAt: due.nextCheckAt,
    checkDue: due.due,
    status: deferral.defer ? 'deferred_to_flashmob' : state.lastCheckStatus,
    deferredToFlashmob: deferral.defer,
    deferralReason: deferral.reason,
    lastUpdatedAt: state.lastUpdatedAt,
    lastUpdatedFrom: state.lastUpdatedFrom,
    lastError: state.lastError,
    harness: harnessInfo.harness,
    isCliHarness: harnessInfo.isCliHarness,
    enclaveBlocked: isEnclaveOrNoNetwork(env),
  };
}

function formatBoundedJson(payload) {
  const raw = `${JSON.stringify(payload)}\n`;
  if (Buffer.byteLength(raw, 'utf8') <= MAX_AUTO_UPDATE_CLI_BYTES) {
    return raw;
  }
  const compact = {
    ok: payload.ok !== false,
    status: payload.status || null,
    installedVersion: payload.installedVersion || null,
    latestVersion: payload.latestVersion || null,
    deferredToFlashmob: Boolean(payload.deferredToFlashmob),
    error: sanitizeShortText(payload.error, 120),
    truncated: true,
  };
  return `${JSON.stringify(compact)}\n`;
}

function parseAutoUpdateCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  let sub = 'status';
  let idx = 0;
  if (args[0] && !String(args[0]).startsWith('-')) {
    sub = String(args[0]).trim().toLowerCase();
    idx = 1;
  }

  const parsed = {
    subcommand: sub,
    json: false,
    help: false,
    background: false,
    checkOnly: false,
    force: false,
    allowNonCli: false,
    enable: false,
    disable: false,
    toggle: false,
    intervalHours: undefined,
    harness: null,
  };

  for (let i = idx; i < args.length; i += 1) {
    const a = String(args[i]);
    if (a === '--json') parsed.json = true;
    else if (a === '--help' || a === '-h') parsed.help = true;
    else if (a === '--background') parsed.background = true;
    else if (a === '--check-only') parsed.checkOnly = true;
    else if (a === '--force') parsed.force = true;
    else if (a === '--allow-non-cli') parsed.allowNonCli = true;
    else if (a === '--enable') parsed.enable = true;
    else if (a === '--disable') parsed.disable = true;
    else if (a === '--toggle') parsed.toggle = true;
    else if (a === '--interval-hours') {
      const next = args[i + 1];
      if (next === undefined) {
        throw new Error('Missing value for --interval-hours');
      }
      parsed.intervalHours = parseIntervalHours(next);
      i += 1;
    } else if (a.startsWith('--interval-hours=')) {
      parsed.intervalHours = parseIntervalHours(a.slice('--interval-hours='.length));
    } else if (a === '--harness') {
      const next = args[i + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw new Error('Missing value for --harness');
      }
      parsed.harness = String(next).trim().toLowerCase();
      i += 1;
    } else if (a.startsWith('--harness=')) {
      parsed.harness = a.slice('--harness='.length).trim().toLowerCase();
    } else {
      throw new Error(`Unknown auto-update option: ${a.slice(0, 64)}`);
    }
  }

  const modeCount = [parsed.enable, parsed.disable, parsed.toggle].filter(Boolean).length;
  if (modeCount > 1) {
    throw new Error('Pass at most one of --enable, --disable, or --toggle');
  }
  return parsed;
}

async function runAutoUpdateCli(argv = [], options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const rootDir = opts.rootDir || ROOT;
  const parsed = parseAutoUpdateCliArgs(argv);

  if (parsed.help) {
    return {
      ok: true,
      exitCode: 0,
      stdout:
        [
          'Usage: node lib/auto-update.js <status|config|check> [options]',
          '  status [--json] [--harness <id>]',
          '  config [--enable|--disable|--toggle] [--interval-hours <1..168>] [--json]',
          '  check  [--background] [--check-only] [--force] [--harness <id>] [--json]',
        ].join('\n') + '\n',
    };
  }

  if (parsed.subcommand === 'status') {
    const summary = getAutoUpdateStatusSummary({ env, rootDir, harness: parsed.harness });
    if (parsed.json) {
      return { ok: true, exitCode: 0, stdout: formatBoundedJson(summary) };
    }
    const lines = [
      `RainMaker Solo Auto-Update (v${summary.installedVersion})`,
      `  enabled      : ${summary.enabled ? 'ENABLED' : 'DISABLED'} (interval=${summary.intervalHours}h)`,
      `  status       : ${summary.status}${summary.deferredToFlashmob ? ' (CrewFlashMob owns updates)' : ''}`,
      `  latest       : ${summary.latestVersion || 'unknown'}`,
      `  last checked : ${summary.lastCheckedAt || 'never'}`,
      `  harness      : ${summary.harness} (${summary.isCliHarness ? 'CLI' : 'non-CLI'})`,
    ];
    return { ok: true, exitCode: 0, stdout: `${lines.join('\n')}\n` };
  }

  if (parsed.subcommand === 'config') {
    const patch = {};
    if (parsed.enable) patch.enabled = true;
    if (parsed.disable) patch.enabled = false;
    if (parsed.toggle) patch.toggle = true;
    if (parsed.intervalHours !== undefined) patch.intervalHours = parsed.intervalHours;
    const updated = updateAutoUpdateConfig(patch, { env, rootDir });
    const stdout = parsed.json
      ? formatBoundedJson(updated)
      : `RainMaker auto-update: ${updated.enabled ? 'enabled' : 'disabled'} (${updated.intervalHours}h)\n`;
    return { ok: true, exitCode: 0, stdout };
  }

  if (parsed.subcommand === 'check') {
    const res = await checkAndMaybeAutoUpdate({
      env,
      rootDir,
      force: parsed.force,
      checkOnly: parsed.checkOnly,
      allowNonCli: parsed.allowNonCli,
      harness: parsed.harness,
      ...(typeof opts.fetchLatest === 'function' ? { fetchLatest: opts.fetchLatest } : {}),
      ...(typeof opts.applyUpdate === 'function' ? { applyUpdate: opts.applyUpdate } : {}),
    });
    if (parsed.background) {
      return { ok: Boolean(res.ok), exitCode: 0, stdout: '' };
    }
    const stdout = parsed.json
      ? formatBoundedJson(res)
      : `RainMaker update check: ${res.status} (installed=${res.installedVersion}, latest=${res.latestVersion || 'unknown'})\n`;
    return { ok: Boolean(res.ok), exitCode: res.ok ? 0 : 1, stdout };
  }

  throw new Error(`Unknown auto-update subcommand: ${parsed.subcommand}`);
}

if (require.main === module) {
  (async () => {
    try {
      const res = await runAutoUpdateCli(process.argv.slice(2));
      if (res.stdout) process.stdout.write(res.stdout);
      process.exitCode = res.exitCode || 0;
    } catch (err) {
      if (!process.argv.includes('--background')) {
        process.stderr.write(`${sanitizeShortText(err && err.message ? err.message : String(err), 160)}\n`);
      }
      process.exitCode = process.argv.includes('--background') ? 0 : 1;
    }
  })();
}

module.exports = {
  AUTO_UPDATE_SCHEMA_VERSION,
  AUTO_UPDATE_CLI_PATH,
  DEFAULT_INTERVAL_HOURS,
  MIN_INTERVAL_HOURS,
  MAX_INTERVAL_HOURS,
  MAX_STATE_FILE_BYTES,
  MAX_GITHUB_RESPONSE_BYTES,
  LOCK_STALE_MS,
  MAX_AUTO_UPDATE_CLI_BYTES,
  CLI_HARNESS_IDS,
  HARDENED_GIT_FLAGS,
  REPO_SLUG,
  REPO_GIT_URL,
  GITHUB_LATEST_RELEASE_URL,
  resolveCrewConfigDir,
  readInstalledVersion,
  normalizeSemver,
  compareSemver,
  parseIntervalHours,
  parseEnvBool,
  isEnclaveOrNoNetwork,
  isRunningInCliHarness,
  resolveAutoUpdatePaths,
  shouldDeferToFlashmob,
  defaultAutoUpdateState,
  readAutoUpdateState,
  writeAutoUpdateState,
  updateAutoUpdateConfig,
  isUpdateCheckDue,
  tryAcquireUpdateLock,
  fetchJsonHttps,
  fetchLatestVersionViaGitTags,
  fetchLatestReleaseVersion,
  runGitSync,
  runInstallAllScript,
  applyRainmakerUpdate,
  checkAndMaybeAutoUpdate,
  maybeSpawnBackgroundUpdateCheck,
  getAutoUpdateStatusSummary,
  parseAutoUpdateCliArgs,
  runAutoUpdateCli,
};
