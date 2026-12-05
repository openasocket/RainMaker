'use strict';
// RainMaker configurable tri-state (auto | enabled | disabled) tooling policy
// for SlopTimize (st) and RustyGraphify graph navigation.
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
  const rgfBin = findExecutableOnPath('rustygraphify', safeEnv);

  let hasLocalGraph = false;
  try {
    const resolvedCwd = path.resolve(targetCwd);
    const graphPath = path.join(resolvedCwd, 'rustygraphify-out', 'graph.json');
    assertNoAncestorSymlinks(graphPath, 'graph file', resolvedCwd);
    const graphSt = fs.lstatSync(graphPath);
    hasLocalGraph = !graphSt.isSymbolicLink() && graphSt.isFile();
  } catch {
    hasLocalGraph = false;
  }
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

  let graphNavigation;
  if (String(safeEnv.CREW_GRAPH_NAVIGATION_ENABLED || '').trim() === '0' || cfg.graphNavigation === 'disabled') {
    graphNavigation = {
      mode: 'disabled',
      active: false,
      disabled: true,
      hasSt: Boolean(stBin),
      hasRustyGraphify: Boolean(rgfBin),
      hasLocalGraph,
      hasSlopServer,
      promptPath: null,
      reason: 'disabled',
    };
  } else if (String(safeEnv.CREW_GRAPH_NAVIGATION_ENABLED || '').trim() === '1') {
    graphNavigation = {
      mode: cfg.graphNavigation,
      active: true,
      disabled: false,
      hasSt: Boolean(stBin),
      hasRustyGraphify: Boolean(rgfBin),
      hasLocalGraph,
      hasSlopServer,
      promptPath: sanitizeRegularPromptFile(cfg.graphNavigationPromptPath),
      reason: 'crew-enabled',
    };
  } else {
    const active = (Boolean(stBin) || Boolean(rgfBin)) && (hasLocalGraph || hasSlopServer);
    graphNavigation = {
      mode: cfg.graphNavigation,
      active,
      disabled: false,
      hasSt: Boolean(stBin),
      hasRustyGraphify: Boolean(rgfBin),
      hasLocalGraph,
      hasSlopServer,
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
    clauses.push('Graph Nav active (lazy-load `$CREW_GRAPH_NAVIGATION_PROMPT` / `prompts/graph-navigation.md`)');
  }

  return clauses.length ? `Tooling: ${clauses.join('; ')}.` : '';
}

module.exports = {
  SAFE_PATHEXT,
  VALID_TOOLING_MODES,
  MAX_CONFIG_BYTES,
  MAX_REGISTRY_BYTES,
  MAX_TOOLING_JSON_BYTES,
  configBase,
  crewConfigDir,
  rainmakerConfigPath,
  normalizeToolingMode,
  parseToolingModeStrict,
  readRegularJsonBounded,
  sanitizeRegularPromptFile,
  findExecutableOnPath,
  readPersistedToolingConfig,
  readCrewRegistryTooling,
  readToolingConfig,
  resolveToolingOptions,
  persistToolingConfig,
  resolveToolingRuntime,
  formatToolingContext,
};
