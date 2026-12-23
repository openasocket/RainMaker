'use strict';
// Shared by every rainmaker hook: levels, persona (valentino|valentina), per-session state,
// guard telemetry counters, and hook I/O. Zero dependencies, no network calls.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');
const {
  readRegularFileBounded,
  writeAtomicNoFollow,
  isPlainObject,
} = require('../lib/fs-safe');
const {
  VALID_TOOLING_MODES,
  MAX_TOOLING_JSON_BYTES,
  FLASHMOB_OWNER,
  RAINMAKER_OWNER,
  LOCAL_GRAPH_CANDIDATES,
  configBase,
  crewConfigDir,
  rainmakerConfigPath,
  normalizeToolingMode,
  readRegularJsonBounded,
  sanitizeRegularPromptFile,
  findExecutableOnPath,
  findCrewGraphExecutable,
  readGraphOwner,
  probeLocalGraphFile,
  resolveGraphOwnership,
  readToolingConfig,
  resolveToolingRuntime,
  formatToolingContext,
  resolveToolingOptions,
  persistToolingConfig,
} = require('./tooling');

const LEVELS = ['lite', 'full', 'paranoid'];
const DEFAULT_LEVEL = 'full';
const PERSONAS = ['valentino', 'valentina'];
const DEFAULT_PERSONA = 'valentino';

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

function personaLabel(persona) {
  return normalizePersona(persona) === 'valentina'
    ? 'Value-Based Valentina (Value Val)'
    : 'Value-Based Valentino (Value Val)';
}

function claudeDir(env = process.env) {
  const safeEnv = env || process.env;
  const home = safeEnv.HOME || safeEnv.USERPROFILE || os.homedir();
  const raw = typeof safeEnv.CLAUDE_CONFIG_DIR === 'string' ? safeEnv.CLAUDE_CONFIG_DIR.trim() : '';
  return raw ? path.resolve(raw) : path.join(home, '.claude');
}

function claudeSearchDirs(env = process.env) {
  const safeEnv = env || process.env;
  const home = safeEnv.HOME || safeEnv.USERPROFILE || os.homedir();
  const active = claudeDir(safeEnv);
  const fallback = path.resolve(path.join(home, '.claude'));
  return active === fallback ? [active] : [active, fallback];
}

function telemetryDir(env = process.env) {
  return path.join(configBase(env), 'rainmaker', 'telemetry');
}

function writeAtomic(filePath, content, options = {}) {
  writeAtomicNoFollow(filePath, content, {
    label: (options && options.label) || 'file',
    mode: options && options.mode !== undefined ? options.mode : 0o600,
    dirMode: options && options.dirMode !== undefined ? options.dirMode : 0o700,
    stopDir: options && options.stopDir !== undefined ? options.stopDir : null,
  });
}

// RAINMAKER_LEVEL beats the config file; anything unreadable falls back to full.
function defaultLevel(env = process.env) {
  const fromEnv = normalizeLevel(env.RAINMAKER_LEVEL);
  if (fromEnv) return fromEnv;
  const cfg = readRegularJsonBounded(rainmakerConfigPath(env), MAX_TOOLING_JSON_BYTES);
  return (cfg && normalizeLevel(cfg.defaultLevel)) || DEFAULT_LEVEL;
}

function defaultPersona(env = process.env) {
  const fromEnv = normalizePersona(env.RAINMAKER_PERSONA);
  if (fromEnv) return fromEnv;
  const cfg = readRegularJsonBounded(rainmakerConfigPath(env), MAX_TOOLING_JSON_BYTES);
  return (cfg && normalizePersona(cfg.persona)) || DEFAULT_PERSONA;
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
      const v = normalizeLevel(readRegularFileBounded(file, 64, 'session level'));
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
    let data = readRegularJsonBounded(file, MAX_TOOLING_JSON_BYTES);
    if (!isPlainObject(data)) data = { total: 0, sessions: {}, projects: {} };
    if (!isPlainObject(data.sessions)) data.sessions = {};
    if (!isPlainObject(data.projects)) data.projects = {};
    data.total = (Number(data.total) || 0) + 1;
    const sid = String(sessionId || 'default');
    const proj = path.basename(path.resolve(cwd || process.cwd())) || 'default';
    data.sessions[sid] = (Number(data.sessions[sid]) || 0) + 1;
    if (!isPlainObject(data.projects[proj])) data.projects[proj] = { blocks: 0, byKind: {} };
    if (!isPlainObject(data.projects[proj].byKind)) data.projects[proj].byKind = {};
    data.projects[proj].blocks = (Number(data.projects[proj].blocks) || 0) + 1;
    data.projects[proj].byKind[kind] = (Number(data.projects[proj].byKind[kind]) || 0) + 1;
    writeAtomic(file, JSON.stringify(data), { mode: 0o600 });
  } catch { /* best-effort */ }
}

function readGuardStats(env = process.env) {
  const parsed = readRegularJsonBounded(guardStatsPath(env), MAX_TOOLING_JSON_BYTES);
  if (!isPlainObject(parsed)) {
    return { total: 0, sessions: {}, projects: {} };
  }
  return {
    total: Number(parsed.total) || 0,
    sessions: isPlainObject(parsed.sessions) ? parsed.sessions : {},
    projects: isPlainObject(parsed.projects) ? parsed.projects : {},
  };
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
      try {
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, '') || '{}');
        resolve(isPlainObject(parsed) ? parsed : {});
      } catch {
        resolve({});
      }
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
    body = readRegularFileBounded(SKILL, 65536, 'RainMaker SKILL.md')
      .replace(/\r\n/g, '\n')
      .replace(/^---[\s\S]*?---\s*/, '');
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
  FLASHMOB_OWNER,
  RAINMAKER_OWNER,
  LOCAL_GRAPH_CANDIDATES,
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
  claudeSearchDirs,
  telemetryDir,
  rainmakerConfigPath,
  sanitizeRegularPromptFile,
  findExecutableOnPath,
  findCrewGraphExecutable,
  readGraphOwner,
  probeLocalGraphFile,
  resolveGraphOwnership,
  readToolingConfig,
  resolveToolingRuntime,
  formatToolingContext,
  resolveToolingOptions,
  persistToolingConfig,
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
