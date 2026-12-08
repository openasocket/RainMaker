'use strict';
// RainMaker configurable tri-state (auto | enabled | disabled) tooling policy
// for SlopTimize (st) and CrewGraph (crew-graph) graph navigation,
// with Option A ownership handoff to CrewFlashMob and read-only legacy fallback
// to propeller-graph (.propellerhead-graph/graph.json) and rustygraphify (rustygraphify-out/graph.json).
// Zero external npm deps, < 1 ms pure filesystem/PATH checks via lib/fs-safe.js,
// zero shell execution, zero network calls, and 0 bytes emitted on standby.

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  assertNotSymlinkIfExists,
  assertNoAncestorSymlinks,
  readPlainJsonObjectBounded,
  writeAtomicNoFollow,
  isPlainObject,
} = require('../lib/fs-safe');

const SAFE_PATHEXT = new Set(['.exe', '.cmd', '.bat', '.com']);
const VALID_TOOLING_MODES = ['auto', 'enabled', 'disabled'];
const VALID_TOOLING_MODE_SET = new Set(VALID_TOOLING_MODES);
const MAX_CONFIG_BYTES = 32768;
const MAX_REGISTRY_BYTES = 524288;
const MAX_TOOLING_JSON_BYTES = 524288;

const FLASHMOB_OWNER = 'crew-flashmob';
const RAINMAKER_OWNER = 'rainmaker';
const CREW_GRAPH_BINARY = 'crew-graph';
const CREW_GRAPH_REPO_URL = 'https://github.com/openasocket/crew-graph';
const CREW_GRAPH_STORE_REL = '.crew/graph.json';
const MAX_GRAPH_OWNER_BYTES = 16384;
const MAX_GRAPH_META_BYTES = 8 * 1024 * 1024;
const OWNER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const LOCAL_GRAPH_CANDIDATES = Object.freeze([
  Object.freeze({
    relPath: '.crew/graph.json',
    parts: Object.freeze(['.crew', 'graph.json']),
    source: 'crew-graph',
    legacy: false,
  }),
  Object.freeze({
    relPath: '.propellerhead-graph/graph.json',
    parts: Object.freeze(['.propellerhead-graph', 'graph.json']),
    source: 'propeller-graph',
    legacy: true,
  }),
  Object.freeze({
    relPath: 'rustygraphify-out/graph.json',
    parts: Object.freeze(['rustygraphify-out', 'graph.json']),
    source: 'rustygraphify',
    legacy: true,
  }),
]);

function configBase(env = process.env) {
  const safeEnv = env || process.env;
  const home = safeEnv.HOME || safeEnv.USERPROFILE || os.homedir();
  return safeEnv.XDG_CONFIG_HOME || path.join(home, '.config');
}

function crewConfigDir(env = process.env) {
  const safeEnv = env || process.env;
  return safeEnv.CREW_CONFIG_DIR || path.join(configBase(safeEnv), 'crew');
}

function rainmakerConfigPath(env = process.env) {
  return path.join(configBase(env), 'rainmaker', 'config.json');
}

function normalizeToolingMode(raw, { allowEmpty = true } = {}) {
  if (raw === undefined || raw === null) return allowEmpty ? 'auto' : null;
  const v = String(raw).trim().toLowerCase();
  if (!v) return allowEmpty ? 'auto' : null;
  if (v === 'true' || v === 'on' || v === '1' || v === 'yes') return 'enabled';
  if (v === 'false' || v === 'off' || v === '0' || v === 'no') return 'disabled';
  return VALID_TOOLING_MODE_SET.has(v) ? v : null;
}

function parseToolingModeStrict(raw, flagName = 'tooling mode', { allowEmpty = true } = {}) {
  if (raw === undefined || raw === null) return 'auto';
  const normalized = normalizeToolingMode(raw, { allowEmpty });
  if (!normalized) {
    throw new Error(`Invalid ${flagName}: expected auto, enabled, or disabled`);
  }
  return normalized;
}

function readRegularJsonBounded(filePath, maxBytes = MAX_TOOLING_JSON_BYTES) {
  try {
    return readPlainJsonObjectBounded(filePath, maxBytes, 'config JSON');
  } catch {
    return null;
  }
}

function sanitizeRegularPromptFile(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null;
  try {
    const resolved = assertNoAncestorSymlinks(trimmed, 'prompt file');
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    return resolved;
  } catch {
    return null;
  }
}

function findExecutableOnPath(binaryName, env = process.env) {
  if (typeof binaryName !== 'string' || !binaryName || /[/\\]/.test(binaryName)) return null;
  const safeEnv = env || process.env;
  const rawPath = typeof safeEnv.PATH === 'string' ? safeEnv.PATH : '';
  if (!rawPath) return null;
  const dirs = rawPath.split(path.delimiter).filter(Boolean);
  const isWin = process.platform === 'win32';
  const exts = isWin
    ? (safeEnv.PATHEXT
        ? safeEnv.PATHEXT.split(';').map((e) => e.trim().toLowerCase()).filter((e) => SAFE_PATHEXT.has(e))
        : ['.exe', '.cmd', '.bat', '.com'])
    : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, isWin ? `${binaryName}${ext}` : binaryName);
      try {
        const st = fs.statSync(candidate);
        if (!st.isFile()) continue;
        if (!isWin) fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function readGraphOwner(env = process.env, options = {}) {
  const safeEnv = env || process.env;
  const ownerPath = path.join(crewConfigDir(safeEnv), 'graph-owner.json');
  const defaultMissing = {
    exists: false,
    owner: null,
    ownedByFlashmob: false,
    version: null,
    binary: CREW_GRAPH_BINARY,
    storePath: CREW_GRAPH_STORE_REL,
    repoUrl: CREW_GRAPH_REPO_URL,
    symlinkRejected: false,
    ownerFile: '$CREW_CONFIG_DIR/graph-owner.json',
  };

  let st;
  try {
    assertNoAncestorSymlinks(ownerPath, 'graph-owner.json');
    st = assertNotSymlinkIfExists(ownerPath, 'graph-owner.json');
  } catch (err) {
    if (options.strict) throw err;
    return {
      ...defaultMissing,
      symlinkRejected: Boolean(err && /Refusing symlinked/.test(err.message)),
    };
  }

  if (!st || !st.isFile()) {
    return defaultMissing;
  }

  let parsed = null;
  try {
    parsed = readPlainJsonObjectBounded(ownerPath, MAX_GRAPH_OWNER_BYTES, 'graph-owner.json');
  } catch {
    return {
      ...defaultMissing,
      exists: true,
      invalid: true,
    };
  }

  const owner = typeof parsed.owner === 'string' && OWNER_ID_RE.test(parsed.owner.trim())
    ? parsed.owner.trim()
    : null;
  return {
    exists: true,
    owner,
    ownedByFlashmob: owner === FLASHMOB_OWNER,
    version: typeof parsed.version === 'string' ? parsed.version : null,
    binary: typeof parsed.binary === 'string' ? parsed.binary : CREW_GRAPH_BINARY,
    storePath: typeof parsed.storePath === 'string' ? parsed.storePath : CREW_GRAPH_STORE_REL,
    repoUrl: typeof parsed.repoUrl === 'string' ? parsed.repoUrl : CREW_GRAPH_REPO_URL,
    symlinkRejected: false,
    ownerFile: '$CREW_CONFIG_DIR/graph-owner.json',
  };
}

function isRegularExecutableNoSymlink(candidatePath) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim() || /[\r\n\0]/.test(candidatePath)) {
    return false;
  }
  try {
    const resolved = assertNoAncestorSymlinks(candidatePath, 'crew-graph binary');
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(resolved, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findCrewGraphExecutable(env = process.env, options = {}) {
  const safeEnv = env || process.env;
  const fromPath = findExecutableOnPath(CREW_GRAPH_BINARY, safeEnv);
  if (fromPath) return fromPath;
  if (options.includeDefaultDirs === false) return null;

  const home = safeEnv.HOME || safeEnv.USERPROFILE || os.homedir();
  const extraDirs = [path.join(crewConfigDir(safeEnv), 'bin')];
  if (home) {
    extraDirs.push(path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin'));
  }
  const names = process.platform === 'win32'
    ? [`${CREW_GRAPH_BINARY}.exe`, CREW_GRAPH_BINARY]
    : [CREW_GRAPH_BINARY];

  for (const dir of extraDirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isRegularExecutableNoSymlink(candidate)) {
        return path.resolve(candidate);
      }
    }
  }
  return null;
}

function probeLocalGraphFile(cwd = process.cwd()) {
  const resolvedCwd = path.resolve(cwd || process.cwd());
  const emptyResult = {
    exists: false,
    path: null,
    relPath: null,
    source: null,
    legacy: false,
    owner: null,
    schema: null,
    symlinkRejected: false,
  };

  for (const cand of LOCAL_GRAPH_CANDIDATES) {
    const candidatePath = path.join(resolvedCwd, ...cand.parts);
    let st;
    try {
      assertNoAncestorSymlinks(candidatePath, 'graph file', resolvedCwd);
      st = fs.lstatSync(candidatePath);
    } catch (err) {
      if (err && /Refusing symlinked/.test(err.message)) {
        return { ...emptyResult, symlinkRejected: true };
      }
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        continue;
      }
      continue;
    }

    if (st.isSymbolicLink()) {
      return { ...emptyResult, symlinkRejected: true };
    }
    if (!st.isFile()) {
      continue;
    }

    let owner = null;
    let schema = null;
    if (st.size > 0 && st.size <= MAX_GRAPH_META_BYTES) {
      try {
        const parsed = readPlainJsonObjectBounded(candidatePath, MAX_GRAPH_META_BYTES, 'graph file', resolvedCwd);
        if (cand.relPath === CREW_GRAPH_STORE_REL && typeof parsed.owner === 'string' && OWNER_ID_RE.test(parsed.owner.trim())) {
          owner = parsed.owner.trim();
        }
        if (typeof parsed.schema === 'string') {
          schema = parsed.schema;
        }
      } catch {
        // Ignore invalid/unreadable metadata; existence as a regular file still activates read-only fallback
      }
    }

    return {
      exists: true,
      path: candidatePath,
      relPath: cand.relPath,
      source: cand.source,
      legacy: cand.legacy,
      owner,
      schema,
      symlinkRejected: false,
    };
  }

  return emptyResult;
}

function resolveGraphOwnership(cwd = process.cwd(), env = process.env) {
  const safeEnv = env || process.env;
  const targetCwd = cwd || process.cwd();
  const globalOwner = readGraphOwner(safeEnv);
  const localGraph = probeLocalGraphFile(targetCwd);
  const ownedByFlashmob = Boolean(globalOwner.ownedByFlashmob || localGraph.owner === FLASHMOB_OWNER);
  const effectiveOwner = ownedByFlashmob
    ? FLASHMOB_OWNER
    : (globalOwner.owner || localGraph.owner || RAINMAKER_OWNER);
  const canWrite = !ownedByFlashmob;
  const buildCommand = ownedByFlashmob
    ? 'crew-flashmob graph refresh'
    : 'crew-graph build --json --owner rainmaker --respect-owner';

  return {
    ownedByFlashmob,
    effectiveOwner,
    canWrite,
    buildCommand,
    globalOwner,
    localGraph,
  };
}

function readPersistedToolingConfig(env = process.env) {
  const safeEnv = env || process.env;
  const cfg = readRegularJsonBounded(rainmakerConfigPath(safeEnv), MAX_CONFIG_BYTES);
  const tooling = cfg && isPlainObject(cfg.tooling) ? cfg.tooling : null;
  return {
    sloptimize: tooling ? tooling.sloptimize : undefined,
    graphNavigation: tooling ? tooling.graphNavigation : undefined,
    sloptimizePromptPath: tooling ? tooling.sloptimizePromptPath : null,
    graphNavigationPromptPath: tooling ? tooling.graphNavigationPromptPath : null,
  };
}

function readCrewRegistryTooling(env = process.env) {
  const safeEnv = env || process.env;
  const reg = readRegularJsonBounded(path.join(crewConfigDir(safeEnv), 'registry.json'), MAX_REGISTRY_BYTES);
  const exec = reg && isPlainObject(reg.executiveModel) ? reg.executiveModel : null;
  const integration = exec && isPlainObject(exec.toolingIntegration) ? exec.toolingIntegration : null;
  const integrationSloptimizePromptPath = (integration && integration.sloptimizePromptPath) || null;
  const execSloptimizePromptPath = (exec && exec.sloptimizePromptPath) || null;
  const integrationGraphNavigationPromptPath = (integration && integration.graphNavigationPromptPath) || null;
  const execGraphNavigationPromptPath = (exec && exec.graphNavigationPromptPath) || null;
  return {
    sloptimize: integration ? integration.sloptimize : undefined,
    graphNavigation: integration ? integration.graphNavigation : undefined,
    integrationSloptimizePromptPath,
    execSloptimizePromptPath,
    integrationGraphNavigationPromptPath,
    execGraphNavigationPromptPath,
    sloptimizePromptPath: integrationSloptimizePromptPath || execSloptimizePromptPath || null,
    graphNavigationPromptPath: integrationGraphNavigationPromptPath || execGraphNavigationPromptPath || null,
  };
}

function pickValidToolingMode(raw) {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  return VALID_TOOLING_MODE_SET.has(normalized) ? normalized : null;
}

function readToolingConfig(env = process.env) {
  const safeEnv = env || process.env;
  const persisted = readPersistedToolingConfig(safeEnv);
  const crewReg = readCrewRegistryTooling(safeEnv);

  const sloptimize =
    normalizeToolingMode(safeEnv.CREW_SLOPTIMIZE_MODE, { allowEmpty: false }) ||
    normalizeToolingMode(persisted.sloptimize, { allowEmpty: false }) ||
    normalizeToolingMode(crewReg.sloptimize, { allowEmpty: false }) ||
    'auto';

  const graphNavigation =
    normalizeToolingMode(safeEnv.CREW_GRAPH_NAVIGATION_MODE, { allowEmpty: false }) ||
    normalizeToolingMode(persisted.graphNavigation, { allowEmpty: false }) ||
    normalizeToolingMode(crewReg.graphNavigation, { allowEmpty: false }) ||
    'auto';

  const sloptimizePromptPath = [
    safeEnv.CREW_SLOPTIMIZE_PROMPT,
    persisted.sloptimizePromptPath,
    crewReg.integrationSloptimizePromptPath,
    crewReg.execSloptimizePromptPath,
  ].map(sanitizeRegularPromptFile).find(Boolean) || null;

  const graphNavigationPromptPath = [
    safeEnv.CREW_GRAPH_NAVIGATION_PROMPT,
    persisted.graphNavigationPromptPath,
    crewReg.integrationGraphNavigationPromptPath,
    crewReg.execGraphNavigationPromptPath,
  ].map(sanitizeRegularPromptFile).find(Boolean) || null;

  return { sloptimize, graphNavigation, sloptimizePromptPath, graphNavigationPromptPath };
}

function resolveToolingOptions(options = {}) {
  const safeEnv = options.env || process.env;
  const persisted = readPersistedToolingConfig(safeEnv);
  const crewReg = readCrewRegistryTooling(safeEnv);

  let sloptimize = 'auto';
  if (options.sloptimizeMode !== undefined) {
    sloptimize = parseToolingModeStrict(options.sloptimizeMode, '--sloptimize', { allowEmpty: false });
  } else if (typeof safeEnv.CREW_SLOPTIMIZE_MODE === 'string' && safeEnv.CREW_SLOPTIMIZE_MODE.trim()) {
    sloptimize = parseToolingModeStrict(safeEnv.CREW_SLOPTIMIZE_MODE, 'CREW_SLOPTIMIZE_MODE');
  } else if (String(safeEnv.ST_DISABLED || '').trim() === '1') {
    sloptimize = 'disabled';
  } else {
    sloptimize = pickValidToolingMode(persisted.sloptimize) || pickValidToolingMode(crewReg.sloptimize) || 'auto';
  }

  let graphNavigation = 'auto';
  if (options.graphNavigationMode !== undefined) {
    graphNavigation = parseToolingModeStrict(options.graphNavigationMode, '--graph-nav', { allowEmpty: false });
  } else if (typeof safeEnv.CREW_GRAPH_NAVIGATION_MODE === 'string' && safeEnv.CREW_GRAPH_NAVIGATION_MODE.trim()) {
    graphNavigation = parseToolingModeStrict(safeEnv.CREW_GRAPH_NAVIGATION_MODE, 'CREW_GRAPH_NAVIGATION_MODE');
  } else {
    graphNavigation = pickValidToolingMode(persisted.graphNavigation) || pickValidToolingMode(crewReg.graphNavigation) || 'auto';
  }

  const sloptimizePromptPath = [
    safeEnv.CREW_SLOPTIMIZE_PROMPT,
    persisted.sloptimizePromptPath,
    crewReg.integrationSloptimizePromptPath,
    crewReg.execSloptimizePromptPath,
  ].map(sanitizeRegularPromptFile).find(Boolean) || null;

  const graphNavigationPromptPath = [
    safeEnv.CREW_GRAPH_NAVIGATION_PROMPT,
    persisted.graphNavigationPromptPath,
    crewReg.integrationGraphNavigationPromptPath,
    crewReg.execGraphNavigationPromptPath,
  ].map(sanitizeRegularPromptFile).find(Boolean) || null;

  return {
    sloptimize,
    graphNavigation,
    sloptimizePromptPath,
    graphNavigationPromptPath,
  };
}

function persistToolingConfig(options = {}) {
  const safeEnv = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const resolved = resolveToolingOptions({ ...options, env: safeEnv });
  const configPath = rainmakerConfigPath(safeEnv);

  if (dryRun) {
    return {
      ...resolved,
      configPath,
      persisted: false,
      dryRun: true,
      action: `would persist sloptimize=${resolved.sloptimize}, graph-nav=${resolved.graphNavigation} -> ${configPath}`,
    };
  }

  let existing = {};
  assertNoAncestorSymlinks(configPath, 'RainMaker config');
  const existingStat = assertNotSymlinkIfExists(configPath, 'RainMaker config');
  if (existingStat) {
    if (!existingStat.isFile()) {
      throw new Error(`Refusing to write non-regular RainMaker config file: ${configPath}`);
    }
    const parsed = readRegularJsonBounded(configPath, MAX_CONFIG_BYTES);
    if (parsed) existing = parsed;
  }

  existing.tooling = {
    sloptimize: resolved.sloptimize,
    graphNavigation: resolved.graphNavigation,
    sloptimizePromptPath: resolved.sloptimizePromptPath,
    graphNavigationPromptPath: resolved.graphNavigationPromptPath,
  };
  writeAtomicNoFollow(configPath, JSON.stringify(existing, null, 2) + '\n', {
    label: 'RainMaker config',
    mode: 0o600,
    dirMode: 0o700,
  });

  return {
    ...resolved,
    configPath,
    persisted: true,
    dryRun: false,
    action: `persisted sloptimize=${resolved.sloptimize}, graph-nav=${resolved.graphNavigation} -> ${configPath}`,
  };
}

function resolveToolingRuntime(cwd = process.cwd(), env = process.env) {
  const safeEnv = env || process.env;
  const targetCwd = cwd || process.cwd();
  const cfg = readToolingConfig(safeEnv);
  const stBin = findExecutableOnPath('st', safeEnv);
  const cgBin = findCrewGraphExecutable(safeEnv);
  const pgBin = findExecutableOnPath('propeller-graph', safeEnv);
  const rgfBin = findExecutableOnPath('rustygraphify', safeEnv);

  const ownership = resolveGraphOwnership(targetCwd, safeEnv);
  const hasLocalGraph = ownership.localGraph.exists;
  const hasSlopServer = Boolean(String(safeEnv.SLOP_SERVER_URL || '').trim());

  let sloptimize;
  if (String(safeEnv.ST_DISABLED || '').trim() === '1') {
    sloptimize = {
      mode: cfg.sloptimize,
      active: false,
      disabled: true,
      binaryPath: null,
      promptPath: null,
      reason: 'st-disabled-env',
    };
  } else if (String(safeEnv.CREW_SLOPTIMIZE_ENABLED || '').trim() === '0' || cfg.sloptimize === 'disabled') {
    sloptimize = {
      mode: 'disabled',
      active: false,
      disabled: true,
      binaryPath: null,
      promptPath: null,
      reason: 'disabled',
    };
  } else if (String(safeEnv.CREW_SLOPTIMIZE_ENABLED || '').trim() === '1') {
    sloptimize = {
      mode: cfg.sloptimize,
      active: true,
      disabled: false,
      binaryPath: stBin,
      promptPath: sanitizeRegularPromptFile(cfg.sloptimizePromptPath),
      reason: 'crew-enabled',
    };
  } else if (stBin) {
    sloptimize = {
      mode: cfg.sloptimize,
      active: true,
      disabled: false,
      binaryPath: stBin,
      promptPath: sanitizeRegularPromptFile(cfg.sloptimizePromptPath),
      reason: 'verified-path',
    };
  } else {
    sloptimize = {
      mode: cfg.sloptimize,
      active: false,
      disabled: false,
      binaryPath: null,
      promptPath: null,
      reason: 'st-not-found',
    };
  }

  const commonGraphFields = {
    hasSt: Boolean(stBin),
    hasCrewGraph: Boolean(cgBin),
    hasPropellerGraph: Boolean(pgBin),
    hasRustyGraphify: Boolean(rgfBin),
    hasLocalGraph,
    localGraphPath: ownership.localGraph.relPath,
    localGraphSource: ownership.localGraph.source,
    graphOwner: ownership.effectiveOwner,
    ownedByFlashmob: ownership.ownedByFlashmob,
    canWriteGraph: ownership.canWrite,
    refreshCommand: ownership.buildCommand,
    hasSlopServer,
  };

  let graphNavigation;
  if (String(safeEnv.CREW_GRAPH_NAVIGATION_ENABLED || '').trim() === '0' || cfg.graphNavigation === 'disabled') {
    graphNavigation = {
      mode: 'disabled',
      active: false,
      disabled: true,
      ...commonGraphFields,
      promptPath: null,
      reason: 'disabled',
    };
  } else if (String(safeEnv.CREW_GRAPH_NAVIGATION_ENABLED || '').trim() === '1') {
    graphNavigation = {
      mode: cfg.graphNavigation,
      active: true,
      disabled: false,
      ...commonGraphFields,
      promptPath: sanitizeRegularPromptFile(cfg.graphNavigationPromptPath),
      reason: 'crew-enabled',
    };
  } else {
    const hasGraphBinary = Boolean(stBin) || Boolean(cgBin) || Boolean(pgBin) || Boolean(rgfBin);
    const active = hasGraphBinary && (hasLocalGraph || hasSlopServer);
    graphNavigation = {
      mode: cfg.graphNavigation,
      active,
      disabled: false,
      ...commonGraphFields,
      promptPath: active ? sanitizeRegularPromptFile(cfg.graphNavigationPromptPath) : null,
      reason: active ? 'verified-repo-graph' : 'unconfigured',
    };
  }

  return { sloptimize, graphNavigation };
}

function formatToolingContext(cwd = process.cwd(), env = process.env) {
  const runtime = resolveToolingRuntime(cwd, env);
  const clauses = [];

  if (runtime.sloptimize.disabled) {
    clauses.push('SlopTimize disabled (ordinary cmds; zero `st` prefixing)');
  } else if (runtime.sloptimize.active) {
    clauses.push('SlopTimize active (`st` ok — prefix cmds with `st`; lazy-load `$CREW_SLOPTIMIZE_PROMPT` / `prompts/sloptimize.md`)');
  }

  if (runtime.graphNavigation.disabled) {
    clauses.push('Graph Nav disabled (ordinary reads/rg)');
  } else if (runtime.graphNavigation.active) {
    if (runtime.graphNavigation.ownedByFlashmob) {
      clauses.push('Graph Nav active (read-only; CrewFlashMob owns .crew/graph.json — refresh via `crew-flashmob graph refresh`; lazy-load `$CREW_GRAPH_NAVIGATION_PROMPT` / `prompts/graph-navigation.md`)');
    } else {
      clauses.push('Graph Nav active (lazy-load `$CREW_GRAPH_NAVIGATION_PROMPT` / `prompts/graph-navigation.md`)');
    }
  }

  return clauses.length ? `Tooling: ${clauses.join('; ')}.` : '';
}

module.exports = {
  SAFE_PATHEXT,
  VALID_TOOLING_MODES,
  MAX_CONFIG_BYTES,
  MAX_REGISTRY_BYTES,
  MAX_TOOLING_JSON_BYTES,
  FLASHMOB_OWNER,
  RAINMAKER_OWNER,
  CREW_GRAPH_BINARY,
  CREW_GRAPH_REPO_URL,
  CREW_GRAPH_STORE_REL,
  MAX_GRAPH_OWNER_BYTES,
  MAX_GRAPH_META_BYTES,
  OWNER_ID_RE,
  LOCAL_GRAPH_CANDIDATES,
  configBase,
  crewConfigDir,
  rainmakerConfigPath,
  normalizeToolingMode,
  parseToolingModeStrict,
  readRegularJsonBounded,
  sanitizeRegularPromptFile,
  findExecutableOnPath,
  findCrewGraphExecutable,
  readGraphOwner,
  probeLocalGraphFile,
  resolveGraphOwnership,
  readPersistedToolingConfig,
  readCrewRegistryTooling,
  readToolingConfig,
  resolveToolingOptions,
  persistToolingConfig,
  resolveToolingRuntime,
  formatToolingContext,
};
