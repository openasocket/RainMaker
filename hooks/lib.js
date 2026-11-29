'use strict';
// Shared by every rainmaker hook: levels, persona (valentino|valentina), per-session state,
// guard telemetry counters, and hook I/O. Zero dependencies, no network calls.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');

const LEVELS = ['lite', 'full', 'paranoid'];
const DEFAULT_LEVEL = 'full';
const PERSONAS = ['valentina', 'valentino'];
const DEFAULT_PERSONA = 'valentina';
const VALID_TOOLING_MODES = ['auto', 'enabled', 'disabled'];
const MAX_TOOLING_JSON_BYTES = 524288;

function normalizeLevel(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'ultra') return 'paranoid';
  return v === 'off' || LEVELS.includes(v) ? v : null;
}

function normalizePersona(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'valentino' || v === 'val') return 'valentino';
  if (v === 'valentina') return 'valentina';
  return null;
}

function normalizeToolingMode(raw, { allowEmpty = true } = {}) {
  if (raw === undefined || raw === null) return allowEmpty ? 'auto' : null;
  const v = String(raw).trim().toLowerCase();
  if (!v) return allowEmpty ? 'auto' : null;
  if (v === 'true' || v === 'on' || v === '1' || v === 'yes') return 'enabled';
  if (v === 'false' || v === 'off' || v === '0' || v === 'no') return 'disabled';
  return VALID_TOOLING_MODES.includes(v) ? v : null;
}

function personaLabel(persona) {
  return normalizePersona(persona) === 'valentina'
    ? 'Value-Based Valentina (Value Val)'
    : 'Value-Based Valentino (Value Val)';
}

function configBase(env = process.env) {
  const safeEnv = env || process.env;
  const home = safeEnv.HOME || safeEnv.USERPROFILE || os.homedir();
  return safeEnv.XDG_CONFIG_HOME || path.join(home, '.config');
}

function crewConfigDir(env = process.env) {
  const safeEnv = env || process.env;
  return safeEnv.CREW_CONFIG_DIR || path.join(configBase(safeEnv), 'crew');
}

function claudeDir(env = process.env) {
  const safeEnv = env || process.env;
  const home = safeEnv.HOME || safeEnv.USERPROFILE || os.homedir();
  return safeEnv.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
}

function telemetryDir(env = process.env) {
  return path.join(configBase(env), 'rainmaker', 'telemetry');
}

function rainmakerConfigPath(env = process.env) {
  return path.join(configBase(env), 'rainmaker', 'config.json');
}

function readRegularJsonBounded(filePath, maxBytes = MAX_TOOLING_JSON_BYTES) {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > maxBytes) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function sanitizeRegularPromptFile(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null;
  try {
    const resolved = path.resolve(trimmed);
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
    ? (safeEnv.PATHEXT ? safeEnv.PATHEXT.split(';').filter(Boolean) : ['.exe', '.cmd', '.bat', '.com'])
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

function readToolingConfig(env = process.env) {
  const safeEnv = env || process.env;
  const cfg = readRegularJsonBounded(rainmakerConfigPath(safeEnv), 32768);
  const persisted = cfg && cfg.tooling && typeof cfg.tooling === 'object' ? cfg.tooling : {};
  const reg = readRegularJsonBounded(path.join(crewConfigDir(safeEnv), 'registry.json'), MAX_TOOLING_JSON_BYTES);
  const exec = reg && reg.executiveModel && typeof reg.executiveModel === 'object' ? reg.executiveModel : {};
  const integration = exec.toolingIntegration && typeof exec.toolingIntegration === 'object' ? exec.toolingIntegration : {};

  const sloptimize =
    normalizeToolingMode(safeEnv.CREW_SLOPTIMIZE_MODE, { allowEmpty: false }) ||
    normalizeToolingMode(persisted.sloptimize, { allowEmpty: false }) ||
    normalizeToolingMode(integration.sloptimize, { allowEmpty: false }) ||
    'auto';

  const graphNavigation =
    normalizeToolingMode(safeEnv.CREW_GRAPH_NAVIGATION_MODE, { allowEmpty: false }) ||
    normalizeToolingMode(persisted.graphNavigation, { allowEmpty: false }) ||
    normalizeToolingMode(integration.graphNavigation, { allowEmpty: false }) ||
    'auto';

  const sloptimizePromptPath = [
    safeEnv.CREW_SLOPTIMIZE_PROMPT,
    persisted.sloptimizePromptPath,
    integration.sloptimizePromptPath,
    exec.sloptimizePromptPath,
  ].map(sanitizeRegularPromptFile).find(Boolean) || null;

  const graphNavigationPromptPath = [
    safeEnv.CREW_GRAPH_NAVIGATION_PROMPT,
    persisted.graphNavigationPromptPath,
    integration.graphNavigationPromptPath,
    exec.graphNavigationPromptPath,
  ].map(sanitizeRegularPromptFile).find(Boolean) || null;

  return { sloptimize, graphNavigation, sloptimizePromptPath, graphNavigationPromptPath };
}

function resolveToolingRuntime(cwd = process.cwd(), env = process.env) {
  const safeEnv = env || process.env;
  const targetCwd = cwd || process.cwd();
  const cfg = readToolingConfig(safeEnv);
  const stBin = findExecutableOnPath('st', safeEnv);
  const rgfBin = findExecutableOnPath('rustygraphify', safeEnv);

  let hasLocalGraph = false;
  try {
    const graphSt = fs.lstatSync(path.join(targetCwd, 'rustygraphify-out', 'graph.json'));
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

function writeAtomic(filePath, content, options = {}) {
  const dir = path.dirname(filePath);
  const dirMode = options && options.dirMode !== undefined ? options.dirMode : 0o700;
  fs.mkdirSync(dir, { recursive: true, mode: dirMode });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const writeOpts = { encoding: 'utf8' };
  if (options && options.encoding !== undefined) writeOpts.encoding = options.encoding;
  if (options && options.mode !== undefined) writeOpts.mode = options.mode;
  try {
    fs.writeFileSync(tmp, content, writeOpts);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore cleanup error */ }
    throw err;
  }
}

// RAINMAKER_LEVEL beats the config file; anything unreadable falls back to full.
function defaultLevel(env = process.env) {
  const fromEnv = normalizeLevel(env.RAINMAKER_LEVEL);
  if (fromEnv) return fromEnv;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(configBase(env), 'rainmaker', 'config.json'), 'utf8'));
    return normalizeLevel(cfg.defaultLevel) || DEFAULT_LEVEL;
  } catch {
    return DEFAULT_LEVEL;
  }
}

function defaultPersona(env = process.env) {
  const fromEnv = normalizePersona(env.RAINMAKER_PERSONA);
  if (fromEnv) return fromEnv;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(configBase(env), 'rainmaker', 'config.json'), 'utf8'));
    return normalizePersona(cfg.persona) || DEFAULT_PERSONA;
  } catch {
    return DEFAULT_PERSONA;
  }
}

// One file per session, so parallel agents in the same project (Maestro, worktrees)
// never flip each other's level. Session ids are hashed: never used as a path.
function stateDir(env = process.env) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'u';
  return env.RAINMAKER_STATE_DIR || path.join(os.tmpdir(), `rainmaker-${uid}`);
}

function statePath(sessionId, env = process.env) {
  if (!sessionId) return null;
  const key = createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 32);
  return path.join(stateDir(env), key);
}

function readLevel(sessionId, env = process.env) {
  const file = statePath(sessionId, env);
  if (file) {
    try {
      const v = normalizeLevel(fs.readFileSync(file, 'utf8'));
      if (v) return v;
    } catch { /* no state yet */ }
  }
  return defaultLevel(env);
}

function writeLevel(sessionId, level, env = process.env) {
  const file = statePath(sessionId, env);
  if (file) {
    writeAtomic(file, level, { mode: 0o600 });
  }
  try {
    const dir = stateDir(env);
    writeAtomic(path.join(dir, '.rainmaker-active'), level, { mode: 0o600 });
  } catch { /* best-effort */ }
}

// Local-only security & gatekeeper telemetry counter for PreToolUse guard blocks.
function guardStatsPath(env = process.env) {
  return path.join(stateDir(env), 'guard-stats.json');
}

function recordGuardBlock(sessionId, kind, cwd = process.cwd(), env = process.env) {
  try {
    const file = guardStatsPath(env);
    let data = { total: 0, sessions: {}, projects: {} };
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* fresh */ }
    if (!data || typeof data !== 'object') data = { total: 0, sessions: {}, projects: {} };
    if (!data.sessions || typeof data.sessions !== 'object') data.sessions = {};
    if (!data.projects || typeof data.projects !== 'object') data.projects = {};
    data.total = (Number(data.total) || 0) + 1;
    const sid = String(sessionId || 'default');
    const proj = path.basename(path.resolve(cwd || process.cwd())) || 'default';
    data.sessions[sid] = (Number(data.sessions[sid]) || 0) + 1;
    if (!data.projects[proj]) data.projects[proj] = { blocks: 0, byKind: {} };
    data.projects[proj].blocks = (Number(data.projects[proj].blocks) || 0) + 1;
    data.projects[proj].byKind[kind] = (Number(data.projects[proj].byKind[kind]) || 0) + 1;
    writeAtomic(file, JSON.stringify(data), { mode: 0o600 });
  } catch { /* best-effort */ }
}

function readGuardStats(env = process.env) {
  try {
    return JSON.parse(fs.readFileSync(guardStatsPath(env), 'utf8'));
  } catch {
    return { total: 0, sessions: {}, projects: {} };
  }
}

// Hooks get one JSON object on stdin. Never hang the session on a stuck pipe or unbounded payload.
const MAX_INPUT = 4 * 1024 * 1024;

function readInput(timeoutMs = 1000) {
  return new Promise((resolve) => {
    let raw = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { resolve(JSON.parse(raw.replace(/^\uFEFF/, '') || '{}')); } catch { resolve({}); }
    };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => {
      if (raw.length < MAX_INPUT) raw += c.slice(0, MAX_INPUT - raw.length);
      if (raw.length >= MAX_INPUT) finish();
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    setTimeout(finish, timeoutMs).unref();
  });
}

function emitContext(event, text) {
  if (!text) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
}

function emitDeny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
}

const { detectCrewEnsemble, formatEnsembleRules } = require('./ensemble');
const SKILL = path.join(__dirname, '..', 'skills', 'rainmaker', 'SKILL.md');

// The ruleset is the rainmaker skill body, so /rainmaker and the hooks never drift apart.
function rules(level, persona = DEFAULT_PERSONA) {
  let body;
  try {
    body = fs.readFileSync(SKILL, 'utf8').replace(/^---[\s\S]*?---\s*/, '');
  } catch {
    body = 'The smallest scope that delivers measurable user and business value, cuts 80% of speculative ceremony, and holds engineering spend accountable to verified outcomes.';
  }
  return `RAINMAKER MODE ACTIVE (${personaLabel(persona)}), level: ${level}. Switch with /rainmaker, /val, $rainmaker, or @rainmaker, then lite, full, paranoid, or off.\n\n${body.trim()}`;
}

module.exports = {
  LEVELS,
  DEFAULT_LEVEL,
  PERSONAS,
  DEFAULT_PERSONA,
  VALID_TOOLING_MODES,
  normalizeLevel,
  normalizePersona,
  normalizeToolingMode,
  personaLabel,
  defaultLevel,
  defaultPersona,
  stateDir,
  statePath,
  readLevel,
  writeLevel,
  configBase,
  crewConfigDir,
  claudeDir,
  telemetryDir,
  rainmakerConfigPath,
  findExecutableOnPath,
  readToolingConfig,
  resolveToolingRuntime,
  formatToolingContext,
  writeAtomic,
  recordGuardBlock,
  readGuardStats,
  readInput,
  emitContext,
  emitDeny,
  rules,
  detectCrewEnsemble,
  formatEnsembleRules,
};
