#!/usr/bin/env node
'use strict';

const { migrateCodexConfig } = require('./codex-config');
// Cross-platform (Windows, macOS, Linux) auto-discovery installer & updater for RainMaker (Value Val).
// Finds all installed local AI coding agent harnesses compatible with RainMaker (Claude Code,
// Codex, GitHub Copilot CLI, Grok CLI, Antigravity CLI, Gemini CLI, Pi, Oh My Pi, OpenCode,
// Kilo Code) and updates their plugins/caches with multi-plugin coexistence safety.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { syncCursorHarness, mergeCursorHooksJson } = require('./cursor-sync');
const {
  normalizeAntigravityMode,
  resolveAntigravityMode,
  assertAntigravityPluginPathsSafe,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
} = require('./antigravity-mode');

const ROOT = path.resolve(__dirname, '..');
const REPO_SLUG = 'openasocket/RainMaker';
const REPO_URL = 'https://github.com/openasocket/RainMaker';
const REPO_GIT_URL = 'https://github.com/openasocket/RainMaker.git';

const SYNC_ITEMS = [
  'AGENTS.md',
  'README.md',
  'SPEC.md',
  'CREW_PROTOCOL.md',
  'crew-persona.json',
  'LICENSE',
  'package.json',
  'plugin.json',
  'gemini-extension.json',
  '.claude-plugin',
  '.cursor-plugin',
  'rules',
  '.codex-plugin',
  '.github',
  '.grok-plugin',
  '.opencode',
  'pi-extension',
  'agents',
  'skills',
  'hooks',
  'templates',
  'assets',
  'favicon.ico',
];

const PERSONA_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const GROK_PLUGIN_ID_RE = /^[a-z0-9-]+$/;
const SAFE_VERSION_RE = /^[A-Za-z0-9._+-]+$/;
const SHIM_META_RE = /[;&|`$<>^!%*?{}\r\n\0]/;
const MAX_SHIM_BYTES = 32768;
const MAX_PERSONA_MANIFEST_BYTES = 32768;
const MAX_PRESENCE_LINE_BYTES = 4095;
const VALID_TOOLING_MODES = new Set(['auto', 'enabled', 'disabled']);
const MAX_CONFIG_BYTES = 32768;
const MAX_REGISTRY_BYTES = 524288;

function readCurrentVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.1.1';
  } catch {
    return '0.1.1';
  }
}

function getHomeDir(env = process.env) {
  return (env && (env.HOME || env.USERPROFILE)) || os.homedir();
}

function resolveCrewConfigDir(env = process.env) {
  const safeEnv = env || process.env;
  if (safeEnv.CREW_CONFIG_DIR) return path.resolve(safeEnv.CREW_CONFIG_DIR);
  return path.join(getHomeDir(safeEnv), '.config', 'crew');
}

function normalizeToolingMode(raw, flagName = 'tooling mode', { allowEmpty = true } = {}) {
  if (raw === undefined || raw === null) return 'auto';
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) {
    if (allowEmpty) return 'auto';
    throw new Error(`Invalid ${flagName}: expected auto, enabled, or disabled`);
  }
  if (normalized === 'true' || normalized === 'on' || normalized === '1' || normalized === 'yes') {
    return 'enabled';
  }
  if (normalized === 'false' || normalized === 'off' || normalized === '0' || normalized === 'no') {
    return 'disabled';
  }
  if (!VALID_TOOLING_MODES.has(normalized)) {
    throw new Error(`Invalid ${flagName}: expected auto, enabled, or disabled`);
  }
  return normalized;
}

function resolveConfigBase(env = process.env) {
  const safeEnv = env || process.env;
  if (safeEnv.XDG_CONFIG_HOME) return path.resolve(safeEnv.XDG_CONFIG_HOME);
  return path.join(getHomeDir(safeEnv), '.config');
}

function rainmakerConfigPath(env = process.env) {
  return path.join(resolveConfigBase(env), 'rainmaker', 'config.json');
}

function readRegularJsonSafe(filePath, maxBytes = MAX_CONFIG_BYTES) {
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

function sanitizePromptPath(rawPath) {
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

function readCrewRegistryTooling(env = process.env) {
  const reg = readRegularJsonSafe(path.join(resolveCrewConfigDir(env), 'registry.json'), MAX_REGISTRY_BYTES);
  const exec = reg && reg.executiveModel && typeof reg.executiveModel === 'object' ? reg.executiveModel : null;
  const integration = exec && exec.toolingIntegration && typeof exec.toolingIntegration === 'object'
    ? exec.toolingIntegration
    : null;
  return {
    sloptimize: integration ? integration.sloptimize : undefined,
    graphNavigation: integration ? integration.graphNavigation : undefined,
    sloptimizePromptPath: (integration && integration.sloptimizePromptPath) || (exec && exec.sloptimizePromptPath) || null,
    graphNavigationPromptPath: (integration && integration.graphNavigationPromptPath) || (exec && exec.graphNavigationPromptPath) || null,
  };
}

function readPersistedToolingConfig(env = process.env) {
  const cfg = readRegularJsonSafe(rainmakerConfigPath(env), MAX_CONFIG_BYTES);
  const tooling = cfg && cfg.tooling && typeof cfg.tooling === 'object' ? cfg.tooling : null;
  return {
    sloptimize: tooling ? tooling.sloptimize : undefined,
    graphNavigation: tooling ? tooling.graphNavigation : undefined,
    sloptimizePromptPath: tooling ? tooling.sloptimizePromptPath : null,
    graphNavigationPromptPath: tooling ? tooling.graphNavigationPromptPath : null,
  };
}

function pickValidToolingMode(raw) {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  return VALID_TOOLING_MODES.has(normalized) ? normalized : null;
}

function resolveToolingOptions(options = {}) {
  const env = options.env || process.env;
  const persisted = readPersistedToolingConfig(env);
  const crewReg = readCrewRegistryTooling(env);

  let sloptimize = 'auto';
  if (options.sloptimizeMode !== undefined) {
    sloptimize = normalizeToolingMode(options.sloptimizeMode, '--sloptimize', { allowEmpty: false });
  } else if (typeof env.CREW_SLOPTIMIZE_MODE === 'string' && env.CREW_SLOPTIMIZE_MODE.trim()) {
    sloptimize = normalizeToolingMode(env.CREW_SLOPTIMIZE_MODE, 'CREW_SLOPTIMIZE_MODE');
  } else if (String(env.ST_DISABLED || '').trim() === '1') {
    sloptimize = 'disabled';
  } else {
    sloptimize = pickValidToolingMode(persisted.sloptimize) || pickValidToolingMode(crewReg.sloptimize) || 'auto';
  }

  let graphNavigation = 'auto';
  if (options.graphNavigationMode !== undefined) {
    graphNavigation = normalizeToolingMode(options.graphNavigationMode, '--graph-nav', { allowEmpty: false });
  } else if (typeof env.CREW_GRAPH_NAVIGATION_MODE === 'string' && env.CREW_GRAPH_NAVIGATION_MODE.trim()) {
    graphNavigation = normalizeToolingMode(env.CREW_GRAPH_NAVIGATION_MODE, 'CREW_GRAPH_NAVIGATION_MODE');
  } else {
    graphNavigation = pickValidToolingMode(persisted.graphNavigation) || pickValidToolingMode(crewReg.graphNavigation) || 'auto';
  }

  const sloptimizePromptPath = [env.CREW_SLOPTIMIZE_PROMPT, persisted.sloptimizePromptPath, crewReg.sloptimizePromptPath]
    .map(sanitizePromptPath)
    .find(Boolean) || null;
  const graphNavigationPromptPath = [env.CREW_GRAPH_NAVIGATION_PROMPT, persisted.graphNavigationPromptPath, crewReg.graphNavigationPromptPath]
    .map(sanitizePromptPath)
    .find(Boolean) || null;

  return {
    sloptimize,
    graphNavigation,
    sloptimizePromptPath,
    graphNavigationPromptPath,
  };
}

function persistToolingConfig(options = {}) {
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const resolved = resolveToolingOptions({ ...options, env });
  const configPath = rainmakerConfigPath(env);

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
  if (fs.existsSync(configPath)) {
    const st = fs.lstatSync(configPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Refusing to write non-regular RainMaker config file: ${configPath}`);
    }
    const parsed = readRegularJsonSafe(configPath, MAX_CONFIG_BYTES);
    if (parsed) existing = parsed;
  }

  existing.tooling = {
    sloptimize: resolved.sloptimize,
    graphNavigation: resolved.graphNavigation,
    sloptimizePromptPath: resolved.sloptimizePromptPath,
    graphNavigationPromptPath: resolved.graphNavigationPromptPath,
  };
  writeFileAtomic(configPath, JSON.stringify(existing, null, 2) + '\n', { mode: 0o600, dirMode: 0o700 });

  return {
    ...resolved,
    configPath,
    persisted: true,
    dryRun: false,
    action: `persisted sloptimize=${resolved.sloptimize}, graph-nav=${resolved.graphNavigation} -> ${configPath}`,
  };
}

function parseCliArgs(argv = []) {
  const opts = {
    dryRun: false,
    noPull: false,
    json: false,
    help: false,
    sloptimizeMode: undefined,
    graphNavigationMode: undefined,
    antigravityMode: undefined,
  };

  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-pull') opts.noPull = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--sloptimize') opts.sloptimizeMode = 'enabled';
    else if (arg === '--no-sloptimize') opts.sloptimizeMode = 'disabled';
    else if (arg.startsWith('--sloptimize=')) {
      opts.sloptimizeMode = normalizeToolingMode(arg.slice('--sloptimize='.length), '--sloptimize', { allowEmpty: false });
    } else if (arg === '--graph-nav') opts.graphNavigationMode = 'enabled';
    else if (arg === '--no-graph-nav') opts.graphNavigationMode = 'disabled';
    else if (arg.startsWith('--graph-nav=')) {
      opts.graphNavigationMode = normalizeToolingMode(arg.slice('--graph-nav='.length), '--graph-nav', { allowEmpty: false });
    } else if (arg === '--antigravity-skills') opts.antigravityMode = 'skills';
    else if (arg === '--antigravity-agents') opts.antigravityMode = 'agents';
    else if (arg === '--antigravity-mode') {
      normalizeAntigravityMode('', '--antigravity-mode', { requireValue: true });
    } else if (arg.startsWith('--antigravity-mode=')) {
      opts.antigravityMode = normalizeAntigravityMode(arg.slice('--antigravity-mode='.length), '--antigravity-mode', { requireValue: true });
    } else {
      throw new Error(`Unknown installer option: ${String(arg).slice(0, 80)}`);
    }
  }
  return opts;
}

function writeFileAtomic(filePath, content, options = {}) {
  const dir = path.dirname(filePath);
  const dirMode = options && options.dirMode !== undefined ? options.dirMode : 0o700;
  fs.mkdirSync(dir, { recursive: true, mode: dirMode });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const writeOpts = { encoding: 'utf8' };
  if (options && options.mode !== undefined) writeOpts.mode = options.mode;
  try {
    fs.writeFileSync(tmp, content, writeOpts);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function readAndValidatePersonaManifest(rootDir = ROOT) {
  const manifestPath = path.join(rootDir, 'crew-persona.json');
  const st = fs.lstatSync(manifestPath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Invalid crew-persona.json: must be a regular file (${manifestPath})`);
  }
  if (st.size <= 0 || st.size > MAX_PERSONA_MANIFEST_BYTES) {
    throw new Error(`Invalid crew-persona.json: size ${st.size} exceeds 1..${MAX_PERSONA_MANIFEST_BYTES} bytes`);
  }
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Invalid crew-persona.json: root must be a JSON object');
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Invalid crew-persona.json: schemaVersion must be 1, got ${manifest.schemaVersion}`);
  }
  if (typeof manifest.id !== 'string' || !PERSONA_ID_RE.test(manifest.id)) {
    throw new Error(`Invalid crew-persona.json: id must match ${PERSONA_ID_RE}`);
  }
  if (typeof manifest.handle !== 'string' || !manifest.handle.trim()) {
    throw new Error('Invalid crew-persona.json: handle must be a non-empty string');
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error('Invalid crew-persona.json: version must be a non-empty string');
  }
  if (typeof manifest.kind !== 'string' || !manifest.kind.trim()) {
    throw new Error('Invalid crew-persona.json: kind must be a non-empty string');
  }
  if (typeof manifest.pipelinePriority !== 'number' || !Number.isInteger(manifest.pipelinePriority) || manifest.pipelinePriority < 0) {
    throw new Error('Invalid crew-persona.json: pipelinePriority must be a non-negative integer');
  }
  if (manifest.storeFile !== `.${manifest.id}.json`) {
    throw new Error(`Invalid crew-persona.json: storeFile must equal ".${manifest.id}.json"`);
  }
  if (typeof manifest.wireEnvelope !== 'string' || !manifest.wireEnvelope.trim()) {
    throw new Error('Invalid crew-persona.json: wireEnvelope must be a non-empty string');
  }
  if (!Array.isArray(manifest.alterEgos) || manifest.alterEgos.length === 0) {
    throw new Error('Invalid crew-persona.json: alterEgos must be a non-empty array');
  }
  if (!Array.isArray(manifest.gates) || manifest.gates.length === 0) {
    throw new Error('Invalid crew-persona.json: gates must be a non-empty array');
  }
  if (!Array.isArray(manifest.skills) || manifest.skills.length === 0) {
    throw new Error('Invalid crew-persona.json: skills must be a non-empty array');
  }
  if (typeof manifest.memoryNamespace !== 'string' || !manifest.memoryNamespace.trim()) {
    throw new Error('Invalid crew-persona.json: memoryNamespace must be a non-empty string');
  }
  if (typeof manifest.enclaveAware !== 'boolean') {
    throw new Error('Invalid crew-persona.json: enclaveAware must be a boolean');
  }
  if (typeof manifest.installerScript !== 'string' || !manifest.installerScript.trim()) {
    throw new Error('Invalid crew-persona.json: installerScript must be a non-empty string');
  }
  return manifest;
}

function registerPersonaPresence(options = {}) {
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const rootDir = options.rootDir || ROOT;
  const manifest = readAndValidatePersonaManifest(rootDir);
  const crewDir = resolveCrewConfigDir(env);
  const registryDir = path.join(crewDir, 'registry');
  const personasDir = path.join(registryDir, 'personas');
  const personaPath = path.join(personasDir, `${manifest.id}.json`);
  const presencePath = path.join(registryDir, 'presence.jsonl');

  if (dryRun) {
    return {
      registered: false,
      dryRun: true,
      id: manifest.id,
      personaPath,
      presencePath,
      action: `would register ${personaPath} (+ append presence to ${presencePath})`,
    };
  }

  writeFileAtomic(personaPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });

  const event = {
    tsIso: new Date().toISOString(),
    event: 'installed',
    id: manifest.id,
    handle: manifest.handle,
    version: manifest.version,
    pipelinePriority: manifest.pipelinePriority,
    storeFile: manifest.storeFile,
  };
  const line = JSON.stringify(event).replace(/[\r\n]+/g, '') + '\n';
  if (Buffer.byteLength(line, 'utf8') > MAX_PRESENCE_LINE_BYTES) {
    throw new Error(`Presence event line exceeds ${MAX_PRESENCE_LINE_BYTES} bytes`);
  }
  fs.mkdirSync(registryDir, { recursive: true, mode: 0o700 });
  fs.appendFileSync(presencePath, line, { encoding: 'utf8', mode: 0o600 });

  return {
    registered: true,
    dryRun: false,
    id: manifest.id,
    personaPath,
    presencePath,
    event,
    action: `registered ${personaPath}`,
  };
}

function findBinaryOnPath(binaryName, env = process.env) {
  const isWin = process.platform === 'win32';
  const home = getHomeDir(env);
  const pathSep = isWin ? ';' : ':';
  const rawDirs = (env.PATH || '').split(pathSep).filter(Boolean);
  const extraDirs = isWin
    ? [
        path.join(home, '.grok', 'bin'),
        path.join(home, 'AppData', 'Roaming', 'npm'),
        path.join(home, 'AppData', 'Local', 'Programs'),
      ]
    : [
        path.join(home, '.grok', 'bin'),
        path.join(home, '.local', 'bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
      ];
  const searchDirs = [...new Set([...rawDirs, ...extraDirs])];
  const exts = isWin
    ? (env.PATHEXT ? env.PATHEXT.split(';').filter(Boolean) : ['.exe', '.cmd', '.bat', '.ps1'])
    : [''];

  for (const dir of searchDirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, isWin ? `${binaryName}${ext}` : binaryName);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) return candidate;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function resolveSafeWindowsShim(binPath) {
  if (typeof binPath !== 'string' || !/\.(cmd|bat)$/i.test(binPath)) return null;
  let st;
  try {
    st = fs.lstatSync(binPath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > MAX_SHIM_BYTES) return null;

  let content;
  try {
    content = fs.readFileSync(binPath, 'utf8');
  } catch {
    return null;
  }

  const shimDir = path.resolve(path.dirname(binPath));
  let realShimDir;
  try {
    realShimDir = fs.realpathSync(shimDir);
  } catch {
    realShimDir = shimDir;
  }

  // Extract quoted or whitespace-delimited tokens referencing a .js Node entrypoint.
  const tokenRe = /"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'\r\n]+)/g;
  let match;
  while ((match = tokenRe.exec(content)) !== null) {
    const rawToken = (match[1] || match[2] || match[3] || '').trim();
    if (!rawToken || !/\.js$/i.test(rawToken)) continue;

    // Strip standard Windows npm shim directory prefix (%dp0% or %~dp0) before checking metacharacters.
    let rel = rawToken.replace(/^(?:%~dp0|%dp0%)[\\/]*/i, '');
    if (!rel) continue;
    if (SHIM_META_RE.test(rel)) continue;
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rel)) continue;
    if (/^(?:[\\/]|[A-Za-z]:)/.test(rel)) continue;

    const normalizedRel = rel.replace(/\\/g, path.sep).replace(/\//g, path.sep);
    const resolved = path.resolve(shimDir, normalizedRel);
    if (!resolved.startsWith(shimDir + path.sep)) continue;

    try {
      const targetStat = fs.lstatSync(resolved);
      const realTarget = fs.realpathSync(resolved);
      if (!realTarget.startsWith(realShimDir + path.sep)) continue;
      if (targetStat.isSymbolicLink()) {
        if (!fs.statSync(realTarget).isFile()) continue;
        return realTarget;
      }
      if (!targetStat.isFile()) continue;
      return resolved;
    } catch {
      continue;
    }
  }
  return null;
}

function runCliSafe(binPath, args, env = process.env, timeoutMs = 25000) {
  if (typeof binPath !== 'string' || !binPath || !Array.isArray(args)) {
    return { ok: false, status: -1, stdout: '', stderr: 'invalid command' };
  }

  let execBin = binPath;
  let execArgs = args;
  if (/\.(cmd|bat)$/i.test(binPath)) {
    const entryJs = resolveSafeWindowsShim(binPath);
    if (!entryJs) {
      return {
        ok: false,
        status: -1,
        stdout: '',
        stderr: 'refused unsafe or non-Node .cmd/.bat shim (shell: false enforced)',
      };
    }
    execBin = process.execPath;
    execArgs = [entryJs, ...args];
  }

  const res = spawnSync(execBin, execArgs, {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    ok: res.status === 0,
    status: res.status ?? -1,
    stdout: String(res.stdout || '').trim(),
    stderr: String(res.stderr || '').trim(),
  };
}

function pruneSupersededCacheDirs(cacheParent, activeVersion) {
  const pruned = [];
  if (typeof cacheParent !== 'string' || !cacheParent) return pruned;
  if (typeof activeVersion !== 'string' || !SAFE_VERSION_RE.test(activeVersion)) return pruned;

  const resolvedParent = path.resolve(cacheParent);
  // Strict safety guard: only prune inside a RainMaker-owned .../cache/rainmaker/rainmaker directory.
  if (
    path.basename(resolvedParent) !== 'rainmaker' ||
    path.basename(path.dirname(resolvedParent)) !== 'rainmaker' ||
    path.basename(path.dirname(path.dirname(resolvedParent))) !== 'cache'
  ) {
    return pruned;
  }
  if (!fs.existsSync(resolvedParent)) return pruned;

  for (const ent of fs.readdirSync(resolvedParent, { withFileTypes: true })) {
    if (ent.name === activeVersion) continue;
    const subPath = path.resolve(resolvedParent, ent.name);
    if (!subPath.startsWith(resolvedParent + path.sep)) continue;
    try {
      const st = fs.lstatSync(subPath);
      if (st.isSymbolicLink()) {
        fs.unlinkSync(subPath);
        pruned.push(ent.name);
      } else if (st.isDirectory()) {
        fs.rmSync(subPath, { recursive: true, force: true });
        pruned.push(ent.name);
      }
    } catch {
      /* best-effort prune */
    }
  }
  return pruned;
}

function maybePullRepo(rootDir = ROOT, opts = {}) {
  if (opts.dryRun) {
    return { attempted: false, pulled: false, skipped: true, reason: 'dry-run' };
  }
  if (opts.noPull) {
    return { attempted: false, pulled: false, skipped: true, reason: '--no-pull' };
  }
  if (!fs.existsSync(path.join(rootDir, '.git'))) {
    return { attempted: false, pulled: false, skipped: true, reason: 'not-a-git-repo' };
  }
  const env = opts.env || process.env;
  if (env && env.PATH === '') {
    return { attempted: false, pulled: false, skipped: true, reason: 'empty-path' };
  }
  const gitBin = findBinaryOnPath('git', env);
  if (!gitBin) {
    return { attempted: false, pulled: false, skipped: true, reason: 'git-not-found' };
  }
  const res = runCliSafe(gitBin, ['-C', rootDir, 'pull', '--ff-only'], env, 15000);
  return {
    attempted: true,
    pulled: res.ok,
    skipped: false,
    status: res.status,
    message: res.ok ? (res.stdout || 'up-to-date') : (res.stderr || 'git pull failed'),
  };
}

function copyTreeFiltered(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const item of SYNC_ITEMS) {
    const srcPath = path.join(srcDir, item);
    if (!fs.existsSync(srcPath)) continue;
    const destPath = path.join(destDir, item);
    fs.cpSync(srcPath, destPath, { recursive: true, force: true });
  }
}

function getLatestCommitSha() {
  const gitBin = findBinaryOnPath('git');
  if (!gitBin) return '';
  const res = runCliSafe(gitBin, ['rev-parse', 'HEAD'], process.env, 5000);
  return res.ok ? res.stdout.slice(0, 40) : '';
}

/**
 * Safely merges a plugin ID into the `[plugins]` section's `enabled = [...]` array in Grok's config.toml,
 * collapsing any duplicate `enabled = [...]` lines so sibling Crew plugins never overwrite each other.
 */
function mergeGrokEnabledPluginsToml(tomlContent, pluginId) {
  if (typeof pluginId !== 'string' || !GROK_PLUGIN_ID_RE.test(pluginId)) {
    throw new Error(`Invalid Grok pluginId "${String(pluginId)}": must match ${GROK_PLUGIN_ID_RE}`);
  }
  const text = String(tomlContent || '');
  if (!text.includes('[plugins]')) {
    return text.trimEnd() + `\n\n[plugins]\nenabled = ["${pluginId}"]\n`;
  }

  const lines = text.split('\n');
  const out = [];
  let inPlugins = false;
  const collected = new Set();
  let insertedEnabledLine = false;

  let scanInPlugins = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[.+\]$/.test(trimmed)) {
      scanInPlugins = trimmed === '[plugins]';
      continue;
    }
    if (scanInPlugins && /^enabled\s*=\s*\[/.test(trimmed)) {
      const matches = trimmed.match(/"([^"]+)"|'([^']+)'/g) || [];
      for (const m of matches) {
        const clean = m.slice(1, -1).trim();
        if (clean) collected.add(clean);
      }
    }
  }
  collected.add(pluginId);
  const formattedArray = `enabled = [${[...collected].map((p) => `"${p}"`).join(', ')}]`;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[.+\]$/.test(trimmed)) {
      if (inPlugins && !insertedEnabledLine) {
        out.push(formattedArray);
        insertedEnabledLine = true;
      }
      inPlugins = trimmed === '[plugins]';
      out.push(line);
      continue;
    }
    if (inPlugins && /^enabled\s*=\s*\[/.test(trimmed)) {
      if (!insertedEnabledLine) {
        out.push(formattedArray);
        insertedEnabledLine = true;
      }
      continue;
    }
    out.push(line);
  }
  if (inPlugins && !insertedEnabledLine) {
    out.push(formattedArray);
  }
  return out.join('\n');
}

function syncClaudeCode(binPath, home, version, commitSha, opts) {
  const claudeRoot = opts.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const pluginsRoot = path.join(claudeRoot, 'plugins');
  const hasDir = fs.existsSync(claudeRoot);
  if (!binPath && !hasDir) return { harness: 'Claude Code', detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { harness: 'Claude Code', detected: true, binary: binPath || claudeRoot, action: `would update to v${version}` };
  }

  const actions = [];
  if (binPath) {
    runCliSafe(binPath, ['plugin', 'marketplace', 'add', REPO_SLUG], opts.env);
    runCliSafe(binPath, ['plugin', 'marketplace', 'update', 'rainmaker'], opts.env);
    const up = runCliSafe(binPath, ['plugin', 'update', 'rainmaker@rainmaker'], opts.env);
    if (!up.ok) {
      runCliSafe(binPath, ['plugin', 'install', 'rainmaker@rainmaker'], opts.env);
    }
    actions.push('CLI updated');
  }

  if (fs.existsSync(pluginsRoot)) {
    const nowIso = new Date().toISOString();
    const mpDir = path.join(pluginsRoot, 'marketplaces', 'rainmaker');
    copyTreeFiltered(ROOT, mpDir);

    const cacheParent = path.join(pluginsRoot, 'cache', 'rainmaker', 'rainmaker');
    const targetCacheDir = path.join(cacheParent, version);
    copyTreeFiltered(ROOT, targetCacheDir);
    const prunedClaude = pruneSupersededCacheDirs(cacheParent, version);

    const knownMpFile = path.join(pluginsRoot, 'known_marketplaces.json');
    try {
      const known = fs.existsSync(knownMpFile) ? JSON.parse(fs.readFileSync(knownMpFile, 'utf8')) : {};
      known.rainmaker = {
        source: { source: 'github', repo: REPO_SLUG },
        installLocation: mpDir,
        lastUpdated: nowIso,
      };
      fs.writeFileSync(knownMpFile, JSON.stringify(known, null, 2) + '\n');
    } catch {}

    const installedFile = path.join(pluginsRoot, 'installed_plugins.json');
    if (fs.existsSync(installedFile)) {
      try {
        const data = JSON.parse(fs.readFileSync(installedFile, 'utf8'));
        data.plugins = data.plugins || {};
        const prevEntry = Array.isArray(data.plugins['rainmaker@rainmaker']) && data.plugins['rainmaker@rainmaker'][0];
        data.plugins['rainmaker@rainmaker'] = [
          {
            scope: (prevEntry && prevEntry.scope) || 'user',
            installPath: targetCacheDir,
            version,
            installedAt: (prevEntry && prevEntry.installedAt) || nowIso,
            lastUpdated: nowIso,
            ...(commitSha ? { gitCommitSha: commitSha } : {}),
          },
        ];
        fs.writeFileSync(installedFile, JSON.stringify(data, null, 2) + '\n');
      } catch {}
    }

    const settingsFile = path.join(claudeRoot, 'settings.json');
    if (fs.existsSync(settingsFile)) {
      try {
        const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        s.enabledPlugins = s.enabledPlugins || {};
        s.enabledPlugins['rainmaker@rainmaker'] = true;
        s.extraKnownMarketplaces = s.extraKnownMarketplaces || {};
        s.extraKnownMarketplaces.rainmaker = {
          source: { source: 'github', repo: REPO_SLUG },
        };
        fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2) + '\n');
      } catch {}
    }
    actions.push(
      `cache & marketplaces synced -> v${version}${prunedClaude.length ? ` (pruned ${prunedClaude.length} old cache dir${prunedClaude.length === 1 ? '' : 's'})` : ''}`
    );
  }

  return { harness: 'Claude Code', detected: true, binary: binPath || claudeRoot, action: actions.join(' · ') };
}

function syncCodex(binPath, home, version, opts) {
  migrateCodexConfig({ home, env: opts.env, binary: binPath, dryRun: opts.dryRun });
  const codexRoot = opts.env.CODEX_HOME || path.join(home, '.codex');
  const hasDir = fs.existsSync(codexRoot);
  if (!binPath && !hasDir) return { harness: 'OpenAI Codex', detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { harness: 'OpenAI Codex', detected: true, binary: binPath || codexRoot, action: `would update to v${version}` };
  }

  const actions = [];
  if (binPath) {
    runCliSafe(binPath, ['plugin', 'marketplace', 'add', REPO_SLUG], opts.env);
    runCliSafe(binPath, ['plugin', 'add', 'rainmaker@rainmaker'], opts.env);
  }

  const cacheParent = path.join(codexRoot, 'plugins', 'cache', 'rainmaker', 'rainmaker');
  if (fs.existsSync(codexRoot)) {
    const targetCacheDir = path.join(cacheParent, version);
    copyTreeFiltered(ROOT, targetCacheDir);
    const prunedCodex = pruneSupersededCacheDirs(cacheParent, version);

    const codexConfig = path.join(codexRoot, 'config.toml');
    if (fs.existsSync(codexConfig)) {
      try {
        let toml = fs.readFileSync(codexConfig, 'utf8');
        let changed = false;
        if (!toml.includes('[marketplaces.rainmaker]')) {
          toml = toml.trimEnd() + `\n\n[marketplaces.rainmaker]\nsource_type = "git"\nsource = "${REPO_GIT_URL}"\n`;
          changed = true;
        }
        if (!toml.includes('[plugins."rainmaker@rainmaker"]')) {
          toml = toml.trimEnd() + '\n\n[plugins."rainmaker@rainmaker"]\nenabled = true\n';
          changed = true;
        } else {
          const updated = toml.replace(
            /(\[plugins\."rainmaker@rainmaker"\]\s*\n\s*enabled\s*=\s*)false/g,
            '$1true'
          );
          if (updated !== toml) {
            toml = updated;
            changed = true;
          }
        }
        if (changed) fs.writeFileSync(codexConfig, toml, 'utf8');
      } catch {}
    }

    actions.push(
      `cache & config.toml synced -> v${version}${prunedCodex.length ? ` (pruned ${prunedCodex.length} old cache dir${prunedCodex.length === 1 ? '' : 's'})` : ''}`
    );
  }

  return { harness: 'OpenAI Codex', detected: true, binary: binPath || codexRoot, action: actions.join(' · ') || `updated to v${version}` };
}

function syncGrok(binPath, home, version, commitSha, opts) {
  const grokRoot = path.join(home, '.grok');
  const hasDir = fs.existsSync(grokRoot);
  if (!binPath && !hasDir) return { harness: 'Grok CLI', detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { harness: 'Grok CLI', detected: true, binary: binPath || grokRoot, action: `would update to v${version}` };
  }

  const actions = [];
  if (binPath) {
    runCliSafe(binPath, ['plugin', 'install', REPO_SLUG, '--trust'], opts.env);
  }

  const nowIso = new Date().toISOString();
  const grokConfig = path.join(grokRoot, 'config.toml');
  if (fs.existsSync(grokConfig)) {
    try {
      const raw = fs.readFileSync(grokConfig, 'utf8');
      const normalized = mergeGrokEnabledPluginsToml(raw, 'rainmaker');
      if (normalized !== raw) {
        fs.writeFileSync(grokConfig, normalized, 'utf8');
        actions.push('merged config.toml');
      }
    } catch {}
  }

  const installedDir = path.join(grokRoot, 'installed-plugins');
  if (fs.existsSync(installedDir)) {
    const entries = fs.readdirSync(installedDir).filter((e) => e.toLowerCase().startsWith('rainmaker'));
    const targetFolder = entries[0] || 'rainmaker-local';
    const targetPath = path.join(installedDir, targetFolder);
    copyTreeFiltered(ROOT, targetPath);

    const regFile = path.join(installedDir, 'registry.json');
    try {
      const reg = fs.existsSync(regFile) ? JSON.parse(fs.readFileSync(regFile, 'utf8')) : { version: 1, repos: {} };
      reg.repos = reg.repos || {};
      const existing = reg.repos[targetFolder];
      reg.repos[targetFolder] = {
        kind: {
          type: 'Git',
          url: REPO_URL,
          commit: commitSha || (existing && existing.kind && existing.kind.commit) || 'HEAD',
        },
        installed_at: (existing && existing.installed_at) || nowIso,
        updated_at: nowIso,
        path: targetPath,
        plugins: { rainmaker: {} },
      };
      fs.writeFileSync(regFile, JSON.stringify(reg, null, 2) + '\n');
    } catch {}
    actions.push(`synced ${targetFolder} -> v${version}`);
  }

  return { harness: 'Grok CLI', detected: true, binary: binPath || grokRoot, action: actions.join(' · ') || `updated to v${version}` };
}

function syncAntigravity(binPath, home, version, opts) {
  const agyPluginDir = path.join(home, '.gemini', 'config', 'plugins', 'rainmaker');
  const hasDir = fs.existsSync(path.join(home, '.gemini', 'config', 'plugins'));
  const antigravityMode = resolveAntigravityMode(opts, opts && opts.env);
  if (!binPath && !hasDir) return { harness: 'Antigravity CLI', detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return {
      harness: 'Antigravity CLI',
      detected: true,
      binary: binPath || agyPluginDir,
      action: `would update to v${version} (mode=${antigravityMode})`,
    };
  }

  if (binPath) {
    runCliSafe(binPath, ['plugin', 'install', REPO_URL], opts.env);
  }
  const shouldSyncPlugin = hasDir || fs.existsSync(agyPluginDir);
  if (shouldSyncPlugin) {
    assertAntigravityPluginPathsSafe(agyPluginDir);
    copyTreeFiltered(ROOT, agyPluginDir);
    applyAntigravityPluginMode(agyPluginDir, antigravityMode);
    syncAntigravityGlobalRule(home, antigravityMode);
  }
  return {
    harness: 'Antigravity CLI',
    detected: true,
    binary: binPath || agyPluginDir,
    action: shouldSyncPlugin
      ? `synced ~/.gemini/config/plugins/rainmaker -> v${version} (mode=${antigravityMode})`
      : `CLI updated -> v${version} (mode=${antigravityMode})`,
  };
}

function syncGeminiCli(binPath, home, version, opts) {
  const geminiExtRoot = path.join(home, '.gemini', 'extensions');
  const hasDir = fs.existsSync(geminiExtRoot);
  if (!binPath && !hasDir) return { harness: 'Gemini CLI', detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { harness: 'Gemini CLI', detected: true, binary: binPath || geminiExtRoot, action: `would update to v${version}` };
  }

  const extDir = path.join(geminiExtRoot, 'rainmaker');
  if (fs.existsSync(path.join(home, '.gemini'))) {
    copyTreeFiltered(ROOT, extDir);
  }
  return { harness: 'Gemini CLI', detected: true, binary: binPath || extDir, action: `synced ~/.gemini/extensions/rainmaker -> v${version}` };
}

function syncCopilotCli(binPath, version, opts) {
  if (!binPath) return { harness: 'GitHub Copilot CLI', detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { harness: 'GitHub Copilot CLI', detected: true, binary: binPath, action: `would update to v${version}` };
  }
  runCliSafe(binPath, ['plugin', 'marketplace', 'add', REPO_SLUG], opts.env);
  const up = runCliSafe(binPath, ['plugin', 'update', 'rainmaker@rainmaker'], opts.env);
  if (!up.ok) runCliSafe(binPath, ['plugin', 'install', 'rainmaker@rainmaker'], opts.env);
  return { harness: 'GitHub Copilot CLI', detected: true, binary: binPath, action: `CLI updated -> v${version}` };
}

function syncPiAndOpenCode(bins, home, version, opts) {
  const results = [];
  const piBin = bins.pi || bins.omp;
  const piDir = path.join(home, '.pi', 'agent', 'extensions');
  if (piBin || fs.existsSync(piDir)) {
    if (opts.dryRun) {
      results.push({ harness: 'Pi / Oh My Pi', detected: true, binary: piBin || piDir, action: `would sync pi-extension -> v${version}` });
    } else {
      if (piBin) runCliSafe(piBin, ['install', ROOT], opts.env);
      results.push({ harness: 'Pi / Oh My Pi', detected: true, binary: piBin || piDir, action: `synced pi-extension -> v${version}` });
    }
  } else {
    results.push({ harness: 'Pi / Oh My Pi', detected: false, action: 'skipped (not installed)' });
  }

  const ocBin = bins.opencode || bins.kilo;
  const ocDir = path.join(home, '.config', 'opencode', 'plugins');
  if (ocBin || fs.existsSync(path.join(home, '.config', 'opencode'))) {
    if (opts.dryRun) {
      results.push({ harness: 'OpenCode / Kilo', detected: true, binary: ocBin || ocDir, action: `would sync rainmaker.mjs -> v${version}` });
    } else {
      fs.mkdirSync(ocDir, { recursive: true });
      fs.copyFileSync(path.join(ROOT, '.opencode', 'plugins', 'rainmaker.mjs'), path.join(ocDir, 'rainmaker.mjs'));
      results.push({ harness: 'OpenCode / Kilo', detected: true, binary: ocBin || ocDir, action: `synced rainmaker.mjs -> v${version}` });
    }
  } else {
    results.push({ harness: 'OpenCode / Kilo', detected: false, action: 'skipped (not installed)' });
  }

  return results;
}

function syncAllHarnesses(options = {}) {
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const noPull = Boolean(options.noPull);
  const home = getHomeDir(env);

  const repoPull = maybePullRepo(ROOT, { env, dryRun, noPull });
  const version = readCurrentVersion();
  const commitSha = getLatestCommitSha();

  const bins = {
    claude: findBinaryOnPath('claude', env),
    codex: findBinaryOnPath('codex', env),
    copilot: findBinaryOnPath('copilot', env),
    grok: findBinaryOnPath('grok', env),
    agy: findBinaryOnPath('agy', env),
    gemini: findBinaryOnPath('gemini', env),
    pi: findBinaryOnPath('pi', env),
    omp: findBinaryOnPath('omp', env),
    opencode: findBinaryOnPath('opencode', env),
    kilo: findBinaryOnPath('kilo', env),
  };

  const antigravityMode = resolveAntigravityMode(options, env);
  const opts = { env, dryRun, noPull, antigravityMode };
  const results = [
    syncClaudeCode(bins.claude, home, version, commitSha, opts),
    syncCodex(bins.codex, home, version, opts),
    syncGrok(bins.grok, home, version, commitSha, opts),
    syncAntigravity(bins.agy, home, version, opts),
    syncGeminiCli(bins.gemini, home, version, opts),
    syncCopilotCli(bins.copilot, version, opts),
    ...syncPiAndOpenCode(bins, home, version, opts),
    syncCursorHarness({ rootDir: ROOT, pluginId: 'rainmaker', version, env, home, dryRun, syncItems: SYNC_ITEMS }),
  ];

  const tooling = persistToolingConfig({
    env,
    dryRun,
    sloptimizeMode: options.sloptimizeMode,
    graphNavigationMode: options.graphNavigationMode,
  });
  const registry = registerPersonaPresence({ env, dryRun, rootDir: ROOT });

  return {
    version,
    platform: `${process.platform} (${os.arch()})`,
    dryRun,
    noPull,
    antigravityMode,
    repoPull,
    results,
    tooling,
    registry,
  };
}

function formatSyncReport(report) {
  const flags = [];
  if (report.dryRun) flags.push('DRY RUN');
  if (report.noPull) flags.push('NO PULL');
  const flagSuffix = flags.length ? ` · ${flags.join(' · ')}` : '';
  const lines = [
    `RainMaker Multi-Harness Installer & Updater (v${report.version} · ${report.platform}${flagSuffix})`,
    '─'.repeat(86),
  ];
  for (const r of report.results) {
    const icon = r.detected ? '✓' : '○';
    const name = r.harness.padEnd(20, ' ');
    lines.push(`  ${icon} ${name} : ${r.action}`);
  }
  lines.push('─'.repeat(86));
  const updatedCount = report.results.filter((r) => r.detected).length;
  lines.push(`  Harnesses updated : ${updatedCount} / ${report.results.length} compatible agent harnesses detected`);
  if (report.repoPull) {
    const pullSummary = report.repoPull.skipped
      ? `skipped (${report.repoPull.reason})`
      : (report.repoPull.pulled ? `ok (${report.repoPull.message})` : `failed (${report.repoPull.message})`);
    lines.push(`  Local git pull    : ${pullSummary}`);
  }
  if (report.antigravityMode) {
    lines.push(`  Antigravity mode  : ${report.antigravityMode}`);
  }
  if (report.tooling) {
    lines.push(`  Tooling policy    : ${report.tooling.action}`);
  }
  if (report.registry) {
    lines.push(`  Presence registry : ${report.registry.action}`);
  }
  return lines.join('\n');
}

if (require.main === module) {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }

  if (opts.help) {
    process.stdout.write(
      [
        'Usage: node scripts/install-all.js [options]',
        '  --dry-run                         Plan actions without writing files',
        '  --no-pull                         Skip git pull before syncing',
        '  --json                            Emit machine-readable JSON report',
        '  --sloptimize[=auto|enabled|disabled]  Configure SlopTimize (st) policy (default: auto)',
        '  --no-sloptimize                   Disable SlopTimize (st) integration',
        '  --graph-nav[=auto|enabled|disabled]   Configure RustyGraphify policy (default: auto)',
        '  --no-graph-nav                    Disable RustyGraphify integration',
        '  --antigravity-mode=<skills|agents>    Set Antigravity mode (default: skills)',
        '  --antigravity-skills              Shortcut for --antigravity-mode=skills (1x quota)',
        '  --antigravity-agents              Shortcut for --antigravity-mode=agents (4x custom agents)',
        '  -h, --help                        Show this help message',
      ].join('\n') + '\n'
    );
    process.exit(0);
  }

  const report = syncAllHarnesses({
    dryRun: opts.dryRun,
    noPull: opts.noPull,
    sloptimizeMode: opts.sloptimizeMode,
    graphNavigationMode: opts.graphNavigationMode,
    antigravityMode: opts.antigravityMode,
  });
  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(formatSyncReport(report) + '\n');
  }
}

module.exports = {
  syncCursorHarness,
  mergeCursorHooksJson,
  SYNC_ITEMS,
  GROK_PLUGIN_ID_RE,
  VALID_TOOLING_MODES,
  normalizeToolingMode,
  rainmakerConfigPath,
  resolveToolingOptions,
  persistToolingConfig,
  parseCliArgs,
  findBinaryOnPath,
  resolveSafeWindowsShim,
  runCliSafe,
  pruneSupersededCacheDirs,
  maybePullRepo,
  resolveCrewConfigDir,
  readAndValidatePersonaManifest,
  registerPersonaPresence,
  mergeGrokEnabledPluginsToml,
  syncAllHarnesses,
  formatSyncReport,
  normalizeAntigravityMode,
  resolveAntigravityMode,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
};
