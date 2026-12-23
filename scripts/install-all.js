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
const {
  assertNotSymlinkIfExists,
  assertNoAncestorSymlinks,
  assertNoSymlinksInTree,
  copyTreeNoFollow,
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  writeAtomicNoFollow,
  appendLineNoFollow,
  isPlainObject,
} = require('../lib/fs-safe');
const { syncCursorHarness, mergeCursorHooksJson } = require('./cursor-sync');
const {
  normalizeAntigravityMode,
  resolveAntigravityMode,
  assertAntigravityPluginPathsSafe,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
} = require('./antigravity-mode');
const {
  VALID_TOOLING_MODES: TOOLING_MODES_LIST,
  parseToolingModeStrict: normalizeToolingMode,
  rainmakerConfigPath,
  resolveToolingOptions,
  persistToolingConfig,
} = require('../hooks/tooling');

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
  'lib',
  'engine',
  'templates',
  'assets',
  'favicon.ico',
];

const PERSONA_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const GROK_PLUGIN_ID_RE = /^[a-z0-9-]+$/;
const SAFE_VERSION_RE = /^[A-Za-z0-9._+-]+$/;
const SHIM_META_RE = /[;&|`$<>^!%*?{}"'()\r\n\0]/;
const SAFE_PATHEXT = new Set(['.exe', '.cmd', '.bat', '.com']);
const MAX_SHIM_BYTES = 32768;
const MAX_PERSONA_MANIFEST_BYTES = 32768;
const MAX_PRESENCE_LINE_BYTES = 4095;
const VALID_TOOLING_MODES = new Set(TOOLING_MODES_LIST);
const VALID_HARNESSES = [
  'claude',
  'codex',
  'copilot',
  'grok',
  'antigravity',
  'gemini',
  'pi',
  'opencode',
  'cursor',
];
const VALID_HARNESS_SET = new Set(VALID_HARNESSES);
const HARNESS_LABELS = {
  claude: 'Claude Code',
  codex: 'OpenAI Codex',
  copilot: 'GitHub Copilot CLI',
  grok: 'Grok CLI',
  antigravity: 'Antigravity CLI',
  gemini: 'Gemini CLI',
  pi: 'Pi / Oh My Pi',
  opencode: 'OpenCode / Kilo',
  cursor: 'Cursor',
};
const MAX_REGISTRY_BYTES = 524288;
const MAX_CLAUDE_MD_BYTES = 262144;
const CLAUDE_DEFAULT_IMPORT_LINE = '@~/.claude/CLAUDE.md';
const CLAUDE_BRIDGE_START = '<!-- crew-claude-bridge:start -->';
const CLAUDE_BRIDGE_END = '<!-- crew-claude-bridge:end -->';
const LEGACY_GRAPH_NAV_START = '<!-- crew-graph-nav:start -->';
const LEGACY_GRAPH_NAV_END = '<!-- crew-graph-nav:end -->';

function readCurrentVersion() {
  try {
    const pkg = readPlainJsonObjectBounded(path.join(ROOT, 'package.json'), 65536, 'package.json');
    return (typeof pkg.version === 'string' && pkg.version) || '0.2.5';
  } catch {
    return '0.2.5';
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

function parseHarnessList(raw, flagName = '--harness') {
  if (raw === undefined || raw === null) {
    throw new Error(`Invalid ${flagName}: expected one or more of ${VALID_HARNESSES.join(', ')}`);
  }
  const rawItems = Array.isArray(raw) ? raw : [raw];
  if (rawItems.length === 0) {
    throw new Error(`Invalid ${flagName}: expected one or more of ${VALID_HARNESSES.join(', ')}`);
  }
  const out = [];
  const seen = new Set();
  for (const item of rawItems) {
    if (typeof item !== 'string') {
      throw new Error(`Invalid ${flagName}: expected string harness identifier`);
    }
    const trimmedItem = item.trim();
    if (!trimmedItem) {
      throw new Error(`Invalid ${flagName}: empty harness value (allowed: ${VALID_HARNESSES.join(', ')})`);
    }
    const parts = trimmedItem.split(',');
    for (const part of parts) {
      const id = part.trim().toLowerCase();
      if (!id) {
        throw new Error(`Invalid ${flagName}: empty harness segment in "${trimmedItem}"`);
      }
      if (!VALID_HARNESS_SET.has(id)) {
        throw new Error(`Unknown harness "${id}" for ${flagName} (allowed: ${VALID_HARNESSES.join(', ')})`);
      }
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  if (out.length === 0) {
    throw new Error(`Invalid ${flagName}: expected one or more of ${VALID_HARNESSES.join(', ')}`);
  }
  return out;
}

function parseCliArgs(argv = []) {
  const opts = {
    dryRun: false,
    pull: false,
    noPull: false,
    noHooks: false,
    json: false,
    help: false,
    sloptimizeMode: undefined,
    graphNavigationMode: undefined,
    antigravityMode: undefined,
    harnesses: undefined,
  };

  const appendHarnesses = (raw, flagName) => {
    const parsed = parseHarnessList(raw, flagName);
    const merged = [...(opts.harnesses || []), ...parsed];
    opts.harnesses = [...new Set(merged)];
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--pull') { opts.pull = true; opts.noPull = false; }
    else if (arg === '--no-pull') { opts.noPull = true; opts.pull = false; }
    else if (arg === '--no-hooks') opts.noHooks = true;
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
    } else if (arg === '--harness' || arg === '--harnesses') {
      const next = argv[i + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw new Error(`Missing value for ${arg}: expected one or more of ${VALID_HARNESSES.join(', ')}`);
      }
      appendHarnesses(next, arg);
      i += 1;
    } else if (arg.startsWith('--harness=')) {
      appendHarnesses(arg.slice('--harness='.length), '--harness');
    } else if (arg.startsWith('--harnesses=')) {
      appendHarnesses(arg.slice('--harnesses='.length), '--harnesses');
    } else {
      throw new Error(`Unknown installer option: ${String(arg).slice(0, 80)}`);
    }
  }
  return opts;
}

function readAndValidatePersonaManifest(rootDir = ROOT) {
  const manifestPath = path.join(rootDir, 'crew-persona.json');
  const manifest = readPlainJsonObjectBounded(manifestPath, MAX_PERSONA_MANIFEST_BYTES, 'crew-persona.json');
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

  const descriptor = { ...manifest };
  delete descriptor.installerTargets;
  writeAtomicNoFollow(personaPath, JSON.stringify(descriptor, null, 2) + '\n', {
    label: 'persona descriptor',
    mode: 0o600,
    dirMode: 0o700,
    stopDir: crewDir,
  });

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
  appendLineNoFollow(presencePath, line, {
    label: 'presence registry',
    mode: 0o600,
    dirMode: 0o700,
    stopDir: crewDir,
  });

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

function isWithinDir(baseDir, candidate) {
  const prefix = baseDir.endsWith(path.sep) ? baseDir : baseDir + path.sep;
  if (process.platform === 'win32') {
    return candidate.toLowerCase().startsWith(prefix.toLowerCase());
  }
  return candidate.startsWith(prefix);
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
    ? (env.PATHEXT
        ? env.PATHEXT.split(';').map((e) => e.trim().toLowerCase()).filter((e) => SAFE_PATHEXT.has(e))
        : ['.exe', '.cmd', '.bat'])
    : [''];

  for (const dir of searchDirs) {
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

function resolveSafeWindowsShim(binPath) {
  if (typeof binPath !== 'string' || !/\.(cmd|bat)$/i.test(binPath)) return null;
  let content;
  try {
    content = readRegularFileBounded(binPath, MAX_SHIM_BYTES, 'Windows shim');
  } catch {
    return null;
  }
  if (!content) return null;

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
    const rel = rawToken.replace(/^(?:%~dp0|%dp0%)[\\/]*/i, '');
    if (!rel) continue;
    if (/[\\/]$/.test(rel)) continue;
    if (SHIM_META_RE.test(rel)) continue;
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rel)) continue;
    if (/^(?:[\\/]|[A-Za-z]:)/.test(rel)) continue;

    const normalizedRel = rel.replace(/[\\/]+/g, path.sep);
    const resolved = path.resolve(shimDir, normalizedRel);
    if (!isWithinDir(shimDir, resolved)) continue;

    try {
      const targetStat = fs.lstatSync(resolved);
      const realTarget = fs.realpathSync(resolved);
      if (!isWithinDir(realShimDir, realTarget)) continue;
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

const INSTALLER_SCRUBBED_ENV_KEYS = new Set([
  'NODE_OPTIONS',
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

function scrubChildEnv(env = process.env) {
  const src = env && typeof env === 'object' ? env : {};
  const clean = {};
  for (const key of Object.keys(src)) {
    const upper = key.toUpperCase();
    if (INSTALLER_SCRUBBED_ENV_KEYS.has(upper) || upper.startsWith('LD_') || upper.startsWith('DYLD_')) continue;
    clean[key] = src[key];
  }
  return clean;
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
    env: scrubChildEnv(env),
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
  assertNoAncestorSymlinks(resolvedParent, 'cache parent');
  const parentStat = assertNotSymlinkIfExists(resolvedParent, 'cache parent');
  if (!parentStat || !parentStat.isDirectory()) return pruned;

  for (const ent of fs.readdirSync(resolvedParent, { withFileTypes: true })) {
    if (ent.name === activeVersion) continue;
    const subPath = path.resolve(resolvedParent, ent.name);
    if (!isWithinDir(resolvedParent, subPath)) continue;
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
  if (!opts.pull) {
    return { attempted: false, pulled: false, skipped: true, reason: 'pull-disabled-by-default' };
  }
  const gitPath = path.join(rootDir, '.git');
  const gitStat = assertNotSymlinkIfExists(gitPath, '.git');
  if (!gitStat) {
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
  const branchRes = runCliSafe(gitBin, ['-C', rootDir, 'rev-parse', '--abbrev-ref', 'HEAD'], env, 5000);
  if (!branchRes.ok || branchRes.stdout !== 'main') {
    return { attempted: false, pulled: false, skipped: true, reason: 'non-main-branch' };
  }
  const remoteRes = runCliSafe(gitBin, ['-C', rootDir, 'remote', 'get-url', 'origin'], env, 5000);
  if (!remoteRes.ok || !remoteRes.stdout) {
    return { attempted: false, pulled: false, skipped: true, reason: 'no-origin-remote' };
  }
  const statusRes = runCliSafe(gitBin, ['-C', rootDir, 'status', '--porcelain'], env, 5000);
  if (!statusRes.ok || statusRes.stdout.length > 0) {
    return { attempted: false, pulled: false, skipped: true, reason: 'dirty-worktree' };
  }
  const res = runCliSafe(gitBin, ['-C', rootDir, 'pull', '--ff-only', 'origin', 'main', '--tags'], env, 15000);
  return {
    attempted: true,
    pulled: res.ok,
    skipped: false,
    status: res.status,
    message: res.ok ? (res.stdout || 'up-to-date') : (res.stderr || 'git pull failed'),
  };
}

function copyTreeFiltered(srcDir, destDir) {
  assertNoAncestorSymlinks(destDir, 'plugin destination');
  assertNoSymlinksInTree(destDir, 'plugin destination');
  fs.mkdirSync(destDir, { recursive: true });
  for (const item of SYNC_ITEMS) {
    const srcPath = path.join(srcDir, item);
    if (!fs.existsSync(srcPath)) continue;
    const destPath = path.join(destDir, item);
    copyTreeNoFollow(srcPath, destPath, `plugin item (${item})`, destDir);
  }
}

function getLatestCommitSha() {
  const gitBin = findBinaryOnPath('git');
  if (!gitBin) return '';
  const res = runCliSafe(gitBin, ['rev-parse', 'HEAD'], process.env, 5000);
  return res.ok ? res.stdout.slice(0, 40) : '';
}

function scanTomlLineCode(line, multilineQuote) {
  let i = 0;
  let quote = multilineQuote;
  let codeEnd = line.length;
  while (i < line.length) {
    const ch = line[i];
    if (quote === '"""') {
      if (ch === '\\') { i += 2; continue; }
      if (line.startsWith('"""', i)) { quote = null; i += 3; continue; }
      i += 1;
      continue;
    }
    if (quote === "'''") {
      if (line.startsWith("'''", i)) { quote = null; i += 3; continue; }
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"') { quote = null; i += 1; continue; }
      i += 1;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") { quote = null; i += 1; continue; }
      i += 1;
      continue;
    }
    if (ch === '#') {
      codeEnd = i;
      break;
    }
    if (line.startsWith('"""', i)) { quote = '"""'; i += 3; continue; }
    if (line.startsWith("'''", i)) { quote = "'''"; i += 3; continue; }
    if (ch === '"') { quote = '"'; i += 1; continue; }
    if (ch === "'") { quote = "'"; i += 1; continue; }
    i += 1;
  }
  const nextMultiline = (quote === '"""' || quote === "'''") ? quote : null;
  return { codePart: line.slice(0, codeEnd), nextMultiline };
}

function parseTomlStringArrayAt(text, eqEndPos) {
  let pos = eqEndPos;
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) {
    pos += 1;
  }
  if (pos >= text.length || text[pos] !== '[') {
    throw new Error('Invalid [plugins].enabled in Grok config.toml: expected "["');
  }
  pos += 1;

  const values = [];
  const skipWsAndComments = () => {
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        pos += 1;
        continue;
      }
      if (ch === '#') {
        while (pos < text.length && text[pos] !== '\n') pos += 1;
        continue;
      }
      break;
    }
  };

  while (true) {
    skipWsAndComments();
    if (pos >= text.length) {
      throw new Error('Invalid [plugins].enabled in Grok config.toml: unclosed "["');
    }
    if (text[pos] === ']') {
      pos += 1;
      break;
    }
    const quoteChar = text[pos];
    if (quoteChar === '"') {
      pos += 1;
      let val = '';
      let closed = false;
      while (pos < text.length) {
        const ch = text[pos];
        if (ch === '\n' || ch === '\r') {
          throw new Error('Invalid [plugins].enabled in Grok config.toml: unclosed string quote');
        }
        if (ch === '\\') {
          pos += 1;
          if (pos >= text.length || text[pos] === '\n') {
            throw new Error('Invalid [plugins].enabled in Grok config.toml: unclosed escape in string');
          }
          const esc = text[pos];
          pos += 1;
          if (esc === '"' || esc === '\\') val += esc;
          else if (esc === 'n') val += '\n';
          else if (esc === 't') val += '\t';
          else if (esc === 'r') val += '\r';
          else val += esc;
          continue;
        }
        if (ch === '"') {
          pos += 1;
          closed = true;
          break;
        }
        val += ch;
        pos += 1;
      }
      if (!closed) {
        throw new Error('Invalid [plugins].enabled in Grok config.toml: unclosed string quote');
      }
      if (val.trim()) values.push(val.trim());
    } else if (quoteChar === "'") {
      pos += 1;
      let val = '';
      let closed = false;
      while (pos < text.length) {
        const ch = text[pos];
        if (ch === '\n' || ch === '\r') {
          throw new Error('Invalid [plugins].enabled in Grok config.toml: unclosed string quote');
        }
        if (ch === "'") {
          pos += 1;
          closed = true;
          break;
        }
        val += ch;
        pos += 1;
      }
      if (!closed) {
        throw new Error('Invalid [plugins].enabled in Grok config.toml: unclosed string quote');
      }
      if (val.trim()) values.push(val.trim());
    } else {
      throw new Error('Invalid [plugins].enabled in Grok config.toml: unexpected token in array');
    }

    skipWsAndComments();
    if (pos >= text.length) {
      throw new Error('Invalid [plugins].enabled in Grok config.toml: unclosed "["');
    }
    if (text[pos] === ',') {
      pos += 1;
      continue;
    }
    if (text[pos] === ']') {
      pos += 1;
      break;
    }
    throw new Error('Invalid [plugins].enabled in Grok config.toml: expected "," or "]"');
  }

  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t' || text[pos] === '\r')) {
    pos += 1;
  }
  if (pos < text.length && text[pos] === '#') {
    while (pos < text.length && text[pos] !== '\n') pos += 1;
  }
  if (pos < text.length && text[pos] !== '\n') {
    throw new Error('Invalid [plugins].enabled in Grok config.toml: unexpected trailing content after "]"');
  }

  return { values, endPos: pos };
}

function isTomlSectionHeader(trimmed) {
  if (!trimmed || trimmed[0] !== '[' || trimmed[trimmed.length - 1] !== ']') return false;
  const isArrayTable = trimmed.startsWith('[[') && trimmed.endsWith(']]');
  const delimLen = isArrayTable ? 2 : 1;
  if (trimmed.length <= delimLen * 2) return false;
  const inner = trimmed.slice(delimLen, -delimLen);
  if (inner.includes(']')) return false;
  return inner.trim().length > 0;
}

/**
 * Safely merges a plugin ID into the `[plugins]` section's `enabled = [...]` array in Grok's config.toml,
 * collapsing any duplicate or multiline `enabled = [...]` spans so sibling Crew plugins never overwrite each other.
 */
function mergeGrokEnabledPluginsToml(tomlContent, pluginId) {
  if (typeof pluginId !== 'string' || !GROK_PLUGIN_ID_RE.test(pluginId)) {
    throw new Error(`Invalid Grok pluginId "${String(pluginId)}": must match ${GROK_PLUGIN_ID_RE}`);
  }
  const text = String(tomlContent || '').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const lineStarts = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  let hasPluginsSection = false;
  let inPlugins = false;
  let multilineQuote = null;
  let pluginsHeaderLine = -1;
  let pluginsLastLine = -1;
  const collected = new Set();
  const spans = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const startedInMultiline = multilineQuote !== null;
    const { codePart, nextMultiline } = scanTomlLineCode(lines[idx], multilineQuote);
    multilineQuote = nextMultiline;
    if (startedInMultiline) continue;

    const trimmedCode = codePart.trim();
    if (!trimmedCode) continue;

    if (isTomlSectionHeader(trimmedCode)) {
      if (/^\[\s*plugins\s*\]$/.test(trimmedCode)) {
        hasPluginsSection = true;
        inPlugins = true;
        pluginsHeaderLine = idx;
        pluginsLastLine = idx;
      } else {
        inPlugins = false;
      }
      continue;
    }

    if (inPlugins) {
      pluginsLastLine = idx;
      if (/^\s*enabled\s*=/.test(codePart)) {
        const eqOffset = lines[idx].indexOf('=');
        const parsed = parseTomlStringArrayAt(text, lineStarts[idx] + eqOffset + 1);
        for (const v of parsed.values) collected.add(v);

        let endLine = idx;
        while (endLine + 1 < lineStarts.length && lineStarts[endLine + 1] <= parsed.endPos) {
          endLine += 1;
        }
        spans.push({ startLine: idx, endLine });
        multilineQuote = null;
        idx = endLine;
        pluginsLastLine = endLine;
      }
    }
  }

  collected.add(pluginId);
  const formattedLine = `enabled = [${[...collected].map((p) => JSON.stringify(p)).join(', ')}]`;

  if (!hasPluginsSection) {
    const prefix = text.trimEnd();
    return prefix ? `${prefix}\n\n[plugins]\n${formattedLine}\n` : `[plugins]\n${formattedLine}\n`;
  }

  const out = [];
  if (spans.length > 0) {
    let spanIdx = 0;
    let emitted = false;
    for (let idx = 0; idx < lines.length; idx += 1) {
      const span = spans[spanIdx];
      if (span && idx >= span.startLine && idx <= span.endLine) {
        if (!emitted) {
          out.push(formattedLine);
          emitted = true;
        }
        if (idx === span.endLine) spanIdx += 1;
        continue;
      }
      out.push(lines[idx]);
    }
  } else {
    const insertAfter = pluginsLastLine >= pluginsHeaderLine ? pluginsLastLine : pluginsHeaderLine;
    for (let idx = 0; idx < lines.length; idx += 1) {
      out.push(lines[idx]);
      if (idx === insertAfter) {
        out.push(formattedLine);
      }
    }
  }

  let result = out.join('\n');
  if (!result.endsWith('\n')) result += '\n';
  return result;
}

function lstatExists(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

function isClaudeProfileDirectory(dirPath) {
  try {
    const st = fs.lstatSync(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    for (const marker of ['settings.json', '.claude.json', 'plugins', 'projects']) {
      if (lstatExists(path.join(dirPath, marker))) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function discoverClaudeConfigRoots(home, env, binPath) {
  const safeEnv = env || process.env;
  const explicit = safeEnv && typeof safeEnv.CLAUDE_CONFIG_DIR === 'string' && safeEnv.CLAUDE_CONFIG_DIR.trim()
    ? safeEnv.CLAUDE_CONFIG_DIR.trim()
    : '';
  if (explicit) {
    const root = path.resolve(explicit);
    return lstatExists(root) || binPath ? [root] : [];
  }

  const roots = [];
  const defaultRoot = path.join(home, '.claude');
  if (lstatExists(defaultRoot) || binPath) {
    roots.push(defaultRoot);
  }

  try {
    const homeSt = fs.lstatSync(home);
    if (!homeSt.isSymbolicLink() && homeSt.isDirectory()) {
      const entries = fs.readdirSync(home).sort();
      for (const name of entries) {
        if (!/^\.claude-[A-Za-z0-9._-]+$/.test(name)) continue;
        const candidate = path.join(home, name);
        if (isClaudeProfileDirectory(candidate)) {
          roots.push(candidate);
        }
      }
    }
  } catch {
    // Ignore unreadable home directory
  }

  return roots;
}

function hasClaudeDefaultImport(text, defaultClaudeRoot = null) {
  const src = String(text || '');
  const resolvedDefaultMd =
    typeof defaultClaudeRoot === 'string' && defaultClaudeRoot.trim()
      ? path.join(path.resolve(defaultClaudeRoot.trim()), 'CLAUDE.md')
      : '';
  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('@')) continue;
    const ref = line.slice(1).trim();
    if (
      ref === '~/.claude/CLAUDE.md' ||
      ref === '$HOME/.claude/CLAUDE.md' ||
      (resolvedDefaultMd && ref === resolvedDefaultMd)
    ) {
      return true;
    }
  }
  return false;
}

function stripMarkedBridgeBlocksLinear(text, startMarker, endMarker) {
  const src = String(text || '');
  let out = '';
  let pos = 0;
  while (pos < src.length) {
    const startIdx = src.indexOf(startMarker, pos);
    if (startIdx === -1) {
      out += src.slice(pos);
      break;
    }
    const endIdx = src.indexOf(endMarker, startIdx + startMarker.length);
    if (endIdx === -1) {
      out += src.slice(pos);
      break;
    }
    const sliceEnd = startIdx > pos && src[startIdx - 1] === '\n' ? startIdx - 1 : startIdx;
    out += src.slice(pos, sliceEnd);
    out += '\n';
    let nextPos = endIdx + endMarker.length;
    if (nextPos < src.length && src[nextPos] === '\n') {
      nextPos += 1;
    }
    pos = nextPos;
  }
  return out;
}

function syncSecondaryClaudeMdHygiene(claudeRoot, defaultClaudeRoot, env = process.env) {
  const resolvedRoot = path.resolve(claudeRoot);
  const resolvedDefault = defaultClaudeRoot ? path.resolve(defaultClaudeRoot) : '';
  const claudeMdPath = path.join(resolvedRoot, 'CLAUDE.md');
  if (!resolvedDefault || resolvedRoot === resolvedDefault) {
    return { changed: false, inheritedDefaultClaudeMd: false, deduplicatedBridge: false, path: claudeMdPath };
  }

  assertNoAncestorSymlinks(claudeMdPath, 'Claude CLAUDE.md', resolvedRoot);
  const existingStat = assertNotSymlinkIfExists(claudeMdPath, 'Claude CLAUDE.md');
  if (existingStat && !existingStat.isFile()) {
    throw new Error(`Invalid Claude CLAUDE.md: must be a regular file (${claudeMdPath})`);
  }
  const existing = existingStat
    ? readRegularFileBounded(claudeMdPath, MAX_CLAUDE_MD_BYTES, 'Claude CLAUDE.md', resolvedRoot)
    : '';

  let defaultClaudeMdExists = false;
  let defaultHasCrewBridge = false;
  let defaultHasLegacyGraphNav = false;
  try {
    const defMdPath = path.join(resolvedDefault, 'CLAUDE.md');
    assertNoAncestorSymlinks(defMdPath, 'Default Claude CLAUDE.md', resolvedDefault);
    const defSt = assertNotSymlinkIfExists(defMdPath, 'Default Claude CLAUDE.md');
    if (defSt && defSt.isFile() && defSt.size > 0 && defSt.size <= MAX_CLAUDE_MD_BYTES) {
      const defText = readRegularFileBounded(defMdPath, MAX_CLAUDE_MD_BYTES, 'Default Claude CLAUDE.md', resolvedDefault);
      defaultClaudeMdExists = Boolean(defText.trim());
      defaultHasCrewBridge = defText.includes(CLAUDE_BRIDGE_START) && defText.includes(CLAUDE_BRIDGE_END);
      defaultHasLegacyGraphNav = defText.includes(LEGACY_GRAPH_NAV_START) && defText.includes(LEGACY_GRAPH_NAV_END);
    }
  } catch {
    defaultClaudeMdExists = false;
    defaultHasCrewBridge = false;
    defaultHasLegacyGraphNav = false;
  }

  const noDefaultImport = String((env && env.CREW_CLAUDE_NO_IMPORT) || '').trim() === '1';
  const alreadyImports = hasClaudeDefaultImport(existing, resolvedDefault);
  if (!defaultClaudeMdExists) {
    return { changed: false, inheritedDefaultClaudeMd: alreadyImports, deduplicatedBridge: false, path: claudeMdPath };
  }
  if (noDefaultImport && !alreadyImports) {
    return { changed: false, inheritedDefaultClaudeMd: false, deduplicatedBridge: false, path: claudeMdPath };
  }

  let body = existing;
  let deduplicatedBridge = false;
  if (defaultHasCrewBridge && body.includes(CLAUDE_BRIDGE_START) && body.includes(CLAUDE_BRIDGE_END)) {
    body = stripMarkedBridgeBlocksLinear(body, CLAUDE_BRIDGE_START, CLAUDE_BRIDGE_END);
    deduplicatedBridge = true;
  }
  if (defaultHasLegacyGraphNav && body.includes(LEGACY_GRAPH_NAV_START) && body.includes(LEGACY_GRAPH_NAV_END)) {
    body = stripMarkedBridgeBlocksLinear(body, LEGACY_GRAPH_NAV_START, LEGACY_GRAPH_NAV_END);
    deduplicatedBridge = true;
  }
  body = body.replace(/\n{3,}/g, '\n\n').trim();

  if (!noDefaultImport && !hasClaudeDefaultImport(body, resolvedDefault)) {
    body = body ? `${CLAUDE_DEFAULT_IMPORT_LINE}\n\n${body}` : CLAUDE_DEFAULT_IMPORT_LINE;
  }

  const next = body ? `${body}\n` : '';
  if (next === existing) {
    return {
      changed: false,
      inheritedDefaultClaudeMd: hasClaudeDefaultImport(next, resolvedDefault),
      deduplicatedBridge,
      path: claudeMdPath,
    };
  }

  writeAtomicNoFollow(claudeMdPath, next, {
    label: 'Claude CLAUDE.md',
    mode: 0o600,
    dirMode: 0o700,
    stopDir: resolvedRoot,
  });
  return {
    changed: true,
    inheritedDefaultClaudeMd: hasClaudeDefaultImport(next, resolvedDefault),
    deduplicatedBridge,
    path: claudeMdPath,
  };
}

function syncSingleClaudeConfigRoot(claudeRoot, binPath, home, version, commitSha, opts) {
  const pluginsRoot = path.join(claudeRoot, 'plugins');

  assertNoAncestorSymlinks(claudeRoot, 'Claude config dir');
  const rootSt = assertNotSymlinkIfExists(claudeRoot, 'Claude config dir');
  if (rootSt && !rootSt.isDirectory()) {
    throw new Error(`Invalid Claude config dir: must be a directory (${claudeRoot})`);
  }
  assertNoAncestorSymlinks(pluginsRoot, 'Claude plugins dir');
  const pluginsSt = assertNotSymlinkIfExists(pluginsRoot, 'Claude plugins dir');
  if (pluginsSt && !pluginsSt.isDirectory()) {
    throw new Error(`Invalid Claude plugins dir: must be a directory (${pluginsRoot})`);
  }

  const claudeMdFile = path.join(claudeRoot, 'CLAUDE.md');
  assertNoAncestorSymlinks(claudeMdFile, 'Claude CLAUDE.md', claudeRoot);
  const claudeMdSt = assertNotSymlinkIfExists(claudeMdFile, 'Claude CLAUDE.md');
  if (claudeMdSt && !claudeMdSt.isFile()) {
    throw new Error(`Invalid Claude CLAUDE.md: must be a regular file (${claudeMdFile})`);
  }

  const knownMpFile = path.join(pluginsRoot, 'known_marketplaces.json');
  const installedFile = path.join(pluginsRoot, 'installed_plugins.json');
  const settingsFile = path.join(claudeRoot, 'settings.json');
  if (assertNotSymlinkIfExists(settingsFile, 'Claude settings.json')) {
    const existingSettings = readPlainJsonObjectBounded(settingsFile, MAX_REGISTRY_BYTES, 'Claude settings.json', claudeRoot);
    if (existingSettings.enabledPlugins !== undefined && !isPlainObject(existingSettings.enabledPlugins)) {
      throw new Error('Invalid Claude settings.json: "enabledPlugins" must be a plain object');
    }
    if (existingSettings.extraKnownMarketplaces !== undefined && !isPlainObject(existingSettings.extraKnownMarketplaces)) {
      throw new Error('Invalid Claude settings.json: "extraKnownMarketplaces" must be a plain object');
    }
  }
  if (assertNotSymlinkIfExists(knownMpFile, 'Claude known_marketplaces.json')) {
    readPlainJsonObjectBounded(knownMpFile, MAX_REGISTRY_BYTES, 'Claude known_marketplaces.json', pluginsRoot);
  }
  if (assertNotSymlinkIfExists(installedFile, 'Claude installed_plugins.json')) {
    const existingInstalled = readPlainJsonObjectBounded(installedFile, MAX_REGISTRY_BYTES, 'Claude installed_plugins.json', pluginsRoot);
    if (existingInstalled.plugins !== undefined && !isPlainObject(existingInstalled.plugins)) {
      throw new Error('Invalid Claude installed_plugins.json: "plugins" must be a plain object');
    }
  }
  const mpDir = path.join(pluginsRoot, 'marketplaces', 'rainmaker');
  const cacheParent = path.join(pluginsRoot, 'cache', 'rainmaker', 'rainmaker');
  const targetCacheDir = path.join(cacheParent, version);
  if (assertNotSymlinkIfExists(mpDir, 'Claude marketplace dir')) {
    assertNoSymlinksInTree(mpDir, 'Claude marketplace dir');
  }
  if (assertNotSymlinkIfExists(targetCacheDir, 'Claude cache dir')) {
    assertNoSymlinksInTree(targetCacheDir, 'Claude cache dir');
  }

  fs.mkdirSync(claudeRoot, { recursive: true });
  fs.mkdirSync(pluginsRoot, { recursive: true });

  const actions = [];
  if (binPath) {
    const cliEnv = { ...opts.env, CLAUDE_CONFIG_DIR: claudeRoot };
    runCliSafe(binPath, ['plugin', 'marketplace', 'add', REPO_SLUG], cliEnv);
    runCliSafe(binPath, ['plugin', 'marketplace', 'update', 'rainmaker'], cliEnv);
    const up = runCliSafe(binPath, ['plugin', 'update', 'rainmaker@rainmaker'], cliEnv);
    if (!up.ok) {
      runCliSafe(binPath, ['plugin', 'install', 'rainmaker@rainmaker'], cliEnv);
    }
    actions.push('CLI updated');
  }

  const nowIso = new Date().toISOString();
  copyTreeFiltered(ROOT, mpDir);

  copyTreeFiltered(ROOT, targetCacheDir);
  const prunedClaude = pruneSupersededCacheDirs(cacheParent, version);

  const known = assertNotSymlinkIfExists(knownMpFile, 'Claude known_marketplaces.json')
    ? readPlainJsonObjectBounded(knownMpFile, MAX_REGISTRY_BYTES, 'Claude known_marketplaces.json', pluginsRoot)
    : {};
  known.rainmaker = {
    source: { source: 'github', repo: REPO_SLUG },
    installLocation: mpDir,
    lastUpdated: nowIso,
  };
  writeAtomicNoFollow(knownMpFile, JSON.stringify(known, null, 2) + '\n', {
    label: 'Claude known_marketplaces.json',
    mode: 0o600,
    dirMode: 0o700,
    stopDir: pluginsRoot,
  });

  const data = assertNotSymlinkIfExists(installedFile, 'Claude installed_plugins.json')
    ? readPlainJsonObjectBounded(installedFile, MAX_REGISTRY_BYTES, 'Claude installed_plugins.json', pluginsRoot)
    : { version: 2, plugins: {} };
  if (data.plugins === undefined) data.plugins = {};
  if (!isPlainObject(data.plugins)) {
    throw new Error('Invalid Claude installed_plugins.json: "plugins" must be a plain object');
  }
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
  writeAtomicNoFollow(installedFile, JSON.stringify(data, null, 2) + '\n', {
    label: 'Claude installed_plugins.json',
    mode: 0o600,
    dirMode: 0o700,
    stopDir: pluginsRoot,
  });

  const s = assertNotSymlinkIfExists(settingsFile, 'Claude settings.json')
    ? readPlainJsonObjectBounded(settingsFile, MAX_REGISTRY_BYTES, 'Claude settings.json', claudeRoot)
    : {};
  if (s.enabledPlugins === undefined) s.enabledPlugins = {};
  if (!isPlainObject(s.enabledPlugins)) {
    throw new Error('Invalid Claude settings.json: "enabledPlugins" must be a plain object');
  }
  s.enabledPlugins['rainmaker@rainmaker'] = opts.noHooks ? false : true;
  if (s.extraKnownMarketplaces === undefined) s.extraKnownMarketplaces = {};
  if (!isPlainObject(s.extraKnownMarketplaces)) {
    throw new Error('Invalid Claude settings.json: "extraKnownMarketplaces" must be a plain object');
  }
  s.extraKnownMarketplaces.rainmaker = {
    source: { source: 'github', repo: REPO_SLUG },
  };
  writeAtomicNoFollow(settingsFile, JSON.stringify(s, null, 2) + '\n', {
    label: 'Claude settings.json',
    mode: 0o600,
    dirMode: 0o700,
    stopDir: claudeRoot,
  });

  syncSecondaryClaudeMdHygiene(claudeRoot, path.join(home, '.claude'), opts.env);

  actions.push(
    `cache & marketplaces synced -> v${version}${opts.noHooks ? ' (managed/no-hooks)' : ''}${prunedClaude.length ? ` (pruned ${prunedClaude.length} old cache dir${prunedClaude.length === 1 ? '' : 's'})` : ''}`
  );

  return { claudeRoot, action: actions.join(' · ') };
}

function syncClaudeCode(binPath, home, version, commitSha, opts) {
  const roots = discoverClaudeConfigRoots(home, opts.env, binPath);
  if (roots.length === 0) {
    return { id: 'claude', harness: HARNESS_LABELS.claude, detected: false, action: 'skipped (not installed)' };
  }
  const profileNames = roots.map((r) => path.basename(r));
  const profileSuffix = roots.length > 1
    ? ` across ${roots.length} profiles (${profileNames.join(', ')})`
    : '';
  if (opts.dryRun) {
    return {
      id: 'claude',
      harness: HARNESS_LABELS.claude,
      detected: true,
      binary: binPath || roots[0],
      profiles: profileNames,
      action: `would update to v${version}${profileSuffix}`,
    };
  }

  let primaryAction = '';
  for (let i = 0; i < roots.length; i += 1) {
    const synced = syncSingleClaudeConfigRoot(roots[i], binPath, home, version, commitSha, opts);
    if (i === 0) primaryAction = synced.action;
  }

  return {
    id: 'claude',
    harness: HARNESS_LABELS.claude,
    detected: true,
    binary: binPath || roots[0],
    profiles: profileNames,
    action: `${primaryAction}${profileSuffix}`,
  };
}

function syncCodex(binPath, home, version, opts) {
  migrateCodexConfig({ home, env: opts.env, binary: binPath, dryRun: opts.dryRun });
  const codexRoot = opts.env.CODEX_HOME || path.join(home, '.codex');
  const hasDir = fs.existsSync(codexRoot);
  if (!binPath && !hasDir) return { id: 'codex', harness: HARNESS_LABELS.codex, detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { id: 'codex', harness: HARNESS_LABELS.codex, detected: true, binary: binPath || codexRoot, action: `would update to v${version}` };
  }

  assertNoAncestorSymlinks(codexRoot, 'Codex root');
  fs.mkdirSync(codexRoot, { recursive: true });

  const actions = [];
  if (binPath) {
    runCliSafe(binPath, ['plugin', 'marketplace', 'add', REPO_SLUG], opts.env);
    runCliSafe(binPath, ['plugin', 'add', 'rainmaker@rainmaker'], opts.env);
  }

  const cacheParent = path.join(codexRoot, 'plugins', 'cache', 'rainmaker', 'rainmaker');
  const targetCacheDir = path.join(cacheParent, version);
  copyTreeFiltered(ROOT, targetCacheDir);
  const prunedCodex = pruneSupersededCacheDirs(cacheParent, version);

  const codexConfig = path.join(codexRoot, 'config.toml');
  const hasCodexConfig = Boolean(assertNotSymlinkIfExists(codexConfig, 'Codex config.toml'));
  let toml = hasCodexConfig
    ? readRegularFileBounded(codexConfig, MAX_REGISTRY_BYTES, 'Codex config.toml', codexRoot)
    : '';
  let changed = !hasCodexConfig;
  if (!toml.includes('[marketplaces.rainmaker]')) {
    const prefix = toml.trimEnd();
    toml = (prefix ? `${prefix}\n\n` : '') + `[marketplaces.rainmaker]\nsource_type = "git"\nsource = "${REPO_GIT_URL}"\n`;
    changed = true;
  }
  if (!toml.includes('[plugins."rainmaker@rainmaker"]')) {
    const prefix = toml.trimEnd();
    toml = (prefix ? `${prefix}\n\n` : '') + '[plugins."rainmaker@rainmaker"]\nenabled = true\n';
    changed = true;
  } else {
    const updated = toml.replace(
      /(\[plugins\."rainmaker@rainmaker"\][ \t]*\r?\n[ \t]*enabled[ \t]*=[ \t]*)false/g,
      '$1true'
    );
    if (updated !== toml) {
      toml = updated;
      changed = true;
    }
  }
  if (changed) {
    writeAtomicNoFollow(codexConfig, toml, {
      label: 'Codex config.toml',
      mode: 0o600,
      dirMode: 0o700,
      stopDir: codexRoot,
    });
  }

  actions.push(
    `cache & config.toml synced -> v${version}${prunedCodex.length ? ` (pruned ${prunedCodex.length} old cache dir${prunedCodex.length === 1 ? '' : 's'})` : ''}`
  );

  return { id: 'codex', harness: HARNESS_LABELS.codex, detected: true, binary: binPath || codexRoot, action: actions.join(' · ') || `updated to v${version}` };
}

function syncGrok(binPath, home, version, commitSha, opts) {
  const grokRoot = path.join(home, '.grok');
  const hasDir = fs.existsSync(grokRoot);
  if (!binPath && !hasDir) return { id: 'grok', harness: HARNESS_LABELS.grok, detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { id: 'grok', harness: HARNESS_LABELS.grok, detected: true, binary: binPath || grokRoot, action: `would update to v${version}` };
  }

  assertNoAncestorSymlinks(grokRoot, 'Grok root');
  fs.mkdirSync(grokRoot, { recursive: true });

  const actions = [];
  if (binPath) {
    runCliSafe(binPath, ['plugin', 'install', REPO_SLUG, '--trust'], opts.env);
  }

  const nowIso = new Date().toISOString();
  const grokConfig = path.join(grokRoot, 'config.toml');
  const hasGrokConfig = Boolean(assertNotSymlinkIfExists(grokConfig, 'Grok config.toml'));
  const raw = hasGrokConfig
    ? readRegularFileBounded(grokConfig, MAX_REGISTRY_BYTES, 'Grok config.toml', grokRoot)
    : '';
  const normalized = mergeGrokEnabledPluginsToml(raw, 'rainmaker');
  if (!hasGrokConfig || normalized !== raw) {
    writeAtomicNoFollow(grokConfig, normalized, {
      label: 'Grok config.toml',
      mode: 0o600,
      dirMode: 0o700,
      stopDir: grokRoot,
    });
    actions.push('merged config.toml');
  }

  const installedDir = path.join(grokRoot, 'installed-plugins');
  assertNoAncestorSymlinks(installedDir, 'Grok installed-plugins dir', grokRoot);
  fs.mkdirSync(installedDir, { recursive: true });
  const entries = fs.readdirSync(installedDir).filter((e) => e.toLowerCase().startsWith('rainmaker'));
  const targetFolder = entries[0] || 'rainmaker-local';
  const targetPath = path.join(installedDir, targetFolder);
  copyTreeFiltered(ROOT, targetPath);

  const regFile = path.join(installedDir, 'registry.json');
  const reg = assertNotSymlinkIfExists(regFile, 'Grok registry.json')
    ? readPlainJsonObjectBounded(regFile, MAX_REGISTRY_BYTES, 'Grok registry.json', installedDir)
    : { version: 1, repos: {} };
  if (reg.repos === undefined) reg.repos = {};
  if (!isPlainObject(reg.repos)) {
    throw new Error('Invalid Grok registry.json: "repos" must be a plain object');
  }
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
  writeAtomicNoFollow(regFile, JSON.stringify(reg, null, 2) + '\n', {
    label: 'Grok registry.json',
    mode: 0o600,
    dirMode: 0o700,
    stopDir: installedDir,
  });
  actions.push(`synced ${targetFolder} -> v${version}`);

  return { id: 'grok', harness: HARNESS_LABELS.grok, detected: true, binary: binPath || grokRoot, action: actions.join(' · ') || `updated to v${version}` };
}

function syncAntigravity(binPath, home, version, opts) {
  const agyPluginDir = path.join(home, '.gemini', 'config', 'plugins', 'rainmaker');
  const hasDir = fs.existsSync(path.join(home, '.gemini', 'config', 'plugins'));
  const antigravityMode = resolveAntigravityMode(opts, opts && opts.env);
  if (!binPath && !hasDir) return { id: 'antigravity', harness: HARNESS_LABELS.antigravity, detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return {
      id: 'antigravity',
      harness: HARNESS_LABELS.antigravity,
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
    id: 'antigravity',
    harness: HARNESS_LABELS.antigravity,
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
  if (!binPath && !hasDir) return { id: 'gemini', harness: HARNESS_LABELS.gemini, detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { id: 'gemini', harness: HARNESS_LABELS.gemini, detected: true, binary: binPath || geminiExtRoot, action: `would update to v${version}` };
  }

  const extDir = path.join(geminiExtRoot, 'rainmaker');
  if (fs.existsSync(path.join(home, '.gemini'))) {
    assertNoAncestorSymlinks(geminiExtRoot, 'Gemini extensions dir');
    assertNoAncestorSymlinks(extDir, 'Gemini extension dir');
    copyTreeFiltered(ROOT, extDir);
  }
  return { id: 'gemini', harness: HARNESS_LABELS.gemini, detected: true, binary: binPath || extDir, action: `synced ~/.gemini/extensions/rainmaker -> v${version}` };
}

function syncCopilotCli(binPath, version, opts) {
  if (!binPath) return { id: 'copilot', harness: HARNESS_LABELS.copilot, detected: false, action: 'skipped (not installed)' };
  if (opts.dryRun) {
    return { id: 'copilot', harness: HARNESS_LABELS.copilot, detected: true, binary: binPath, action: `would update to v${version}` };
  }
  runCliSafe(binPath, ['plugin', 'marketplace', 'add', REPO_SLUG], opts.env);
  const up = runCliSafe(binPath, ['plugin', 'update', 'rainmaker@rainmaker'], opts.env);
  if (!up.ok) runCliSafe(binPath, ['plugin', 'install', 'rainmaker@rainmaker'], opts.env);
  return { id: 'copilot', harness: HARNESS_LABELS.copilot, detected: true, binary: binPath, action: `CLI updated -> v${version}` };
}

function syncPi(bins, home, version, opts) {
  const piBin = bins.pi || bins.omp;
  const piDir = path.join(home, '.pi', 'agent', 'extensions');
  if (piBin || fs.existsSync(piDir)) {
    if (opts.dryRun) {
      return { id: 'pi', harness: HARNESS_LABELS.pi, detected: true, binary: piBin || piDir, action: `would sync pi-extension -> v${version}` };
    }
    if (piBin) runCliSafe(piBin, ['install', ROOT], opts.env);
    return { id: 'pi', harness: HARNESS_LABELS.pi, detected: true, binary: piBin || piDir, action: `synced pi-extension -> v${version}` };
  }
  return { id: 'pi', harness: HARNESS_LABELS.pi, detected: false, action: 'skipped (not installed)' };
}

function syncOpenCode(bins, home, version, opts) {
  const ocBin = bins.opencode || bins.kilo;
  const ocDir = path.join(home, '.config', 'opencode', 'plugins');
  if (ocBin || fs.existsSync(path.join(home, '.config', 'opencode'))) {
    if (opts.dryRun) {
      return { id: 'opencode', harness: HARNESS_LABELS.opencode, detected: true, binary: ocBin || ocDir, action: `would sync rainmaker.mjs -> v${version}` };
    }
    assertNoAncestorSymlinks(ocDir, 'opencode plugins dir');
    const srcPlugin = path.join(ROOT, '.opencode', 'plugins', 'rainmaker.mjs');
    const destPlugin = path.join(ocDir, 'rainmaker.mjs');
    const content = readRegularFileBounded(srcPlugin, MAX_REGISTRY_BYTES, 'opencode plugin source');
    writeAtomicNoFollow(destPlugin, content, {
      label: 'opencode plugin',
      mode: 0o644,
      dirMode: 0o755,
    });
    return { id: 'opencode', harness: HARNESS_LABELS.opencode, detected: true, binary: ocBin || ocDir, action: `synced rainmaker.mjs -> v${version}` };
  }
  return { id: 'opencode', harness: HARNESS_LABELS.opencode, detected: false, action: 'skipped (not installed)' };
}

function makeSkippedUnselectedResult(id) {
  return {
    id,
    harness: HARNESS_LABELS[id] || id,
    detected: false,
    selected: false,
    action: 'skipped (not selected)',
  };
}

function runHarnessIsolated(id, fn) {
  try {
    return fn();
  } catch (err) {
    if (err && /Refusing symlink|Refused symlink/i.test(err.message)) {
      throw err;
    }
    const msg = err && err.message ? err.message : 'unknown error';
    return {
      id,
      harness: HARNESS_LABELS[id] || id,
      detected: true,
      status: 'error',
      error: msg,
      action: `error: ${msg}`,
    };
  }
}

function syncAllHarnesses(options = {}) {
  const env = options.env || process.env;
  const dryRun = Boolean(options.dryRun);
  const noPull = Boolean(options.noPull);
  const pull = Boolean(options.pull) && !noPull;
  const home = getHomeDir(env);

  const rawTargetHarnesses = options.harnesses !== undefined ? options.harnesses : options.harness;
  const selectedHarnesses = rawTargetHarnesses !== undefined && rawTargetHarnesses !== null
    ? parseHarnessList(rawTargetHarnesses, '--harness')
    : null;
  const selectedSet = selectedHarnesses ? new Set(selectedHarnesses) : null;
  const isSelected = (id) => !selectedSet || selectedSet.has(id);

  const repoPull = maybePullRepo(ROOT, { env, dryRun, pull, noPull });
  const version = readCurrentVersion();
  const commitSha = getLatestCommitSha();

  const bins = {
    claude: isSelected('claude') ? findBinaryOnPath('claude', env) : null,
    codex: isSelected('codex') ? findBinaryOnPath('codex', env) : null,
    copilot: isSelected('copilot') ? findBinaryOnPath('copilot', env) : null,
    grok: isSelected('grok') ? findBinaryOnPath('grok', env) : null,
    agy: isSelected('antigravity') ? findBinaryOnPath('agy', env) : null,
    gemini: isSelected('gemini') ? findBinaryOnPath('gemini', env) : null,
    pi: isSelected('pi') ? findBinaryOnPath('pi', env) : null,
    omp: isSelected('pi') ? findBinaryOnPath('omp', env) : null,
    opencode: isSelected('opencode') ? findBinaryOnPath('opencode', env) : null,
    kilo: isSelected('opencode') ? findBinaryOnPath('kilo', env) : null,
  };

  const antigravityMode = resolveAntigravityMode(options, env);
  const noHooks = Boolean(options.noHooks || String((env && env.CREW_MANAGED_INSTALL) || '').trim() === '1');
  const opts = { env, dryRun, pull, noPull, noHooks, antigravityMode };
  const results = [
    isSelected('claude')
      ? runHarnessIsolated('claude', () => syncClaudeCode(bins.claude, home, version, commitSha, opts))
      : makeSkippedUnselectedResult('claude'),
    isSelected('codex')
      ? runHarnessIsolated('codex', () => syncCodex(bins.codex, home, version, opts))
      : makeSkippedUnselectedResult('codex'),
    isSelected('grok')
      ? runHarnessIsolated('grok', () => syncGrok(bins.grok, home, version, commitSha, opts))
      : makeSkippedUnselectedResult('grok'),
    isSelected('antigravity')
      ? runHarnessIsolated('antigravity', () => syncAntigravity(bins.agy, home, version, opts))
      : makeSkippedUnselectedResult('antigravity'),
    isSelected('gemini')
      ? runHarnessIsolated('gemini', () => syncGeminiCli(bins.gemini, home, version, opts))
      : makeSkippedUnselectedResult('gemini'),
    isSelected('copilot')
      ? runHarnessIsolated('copilot', () => syncCopilotCli(bins.copilot, version, opts))
      : makeSkippedUnselectedResult('copilot'),
    isSelected('pi')
      ? runHarnessIsolated('pi', () => syncPi(bins, home, version, opts))
      : makeSkippedUnselectedResult('pi'),
    isSelected('opencode')
      ? runHarnessIsolated('opencode', () => syncOpenCode(bins, home, version, opts))
      : makeSkippedUnselectedResult('opencode'),
    isSelected('cursor')
      ? runHarnessIsolated('cursor', () => syncCursorHarness({ rootDir: ROOT, pluginId: 'rainmaker', version, env, home, dryRun, noHooks, syncItems: SYNC_ITEMS }))
      : makeSkippedUnselectedResult('cursor'),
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
    pull,
    noPull,
    noHooks,
    selectedHarnesses,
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
    const label = r.harness || HARNESS_LABELS[r.id] || r.id || 'Unknown';
    const name = label.padEnd(20, ' ');
    lines.push(`  ${icon} ${name} : ${r.action}`);
  }
  lines.push('─'.repeat(86));
  const updatedCount = report.results.filter((r) => r.detected).length;
  lines.push(`  Harnesses updated : ${updatedCount} / ${report.results.length} compatible agent harnesses detected`);
  if (Array.isArray(report.selectedHarnesses) && report.selectedHarnesses.length > 0) {
    lines.push(`  Target harnesses  : ${report.selectedHarnesses.join(', ')}`);
  }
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
        '  --pull                            Pull origin/main (--ff-only) before syncing (opt-in)',
        '  --no-pull                         Skip git pull before syncing (default)',
        '  --no-hooks                        Sync plugin files without enabling eager hooks (also CREW_MANAGED_INSTALL=1)',
        '  --json                            Emit machine-readable JSON report',
        `  --harness <id[,id...]>            Sync only selected harness(es) (${VALID_HARNESSES.join(', ')}; repeatable/CSV; alias: --harnesses)`,
        '  --sloptimize[=auto|enabled|disabled]  Configure SlopTimize (st) policy (default: auto)',
        '  --no-sloptimize                   Disable SlopTimize (st) integration',
        '  --graph-nav[=auto|enabled|disabled]   Configure crew-graph navigation policy (default: auto)',
        '  --no-graph-nav                    Disable crew-graph navigation integration',
        '  --antigravity-mode=<skills|agents>    Set Antigravity mode (default: skills)',
        '  --antigravity-skills              Shortcut for --antigravity-mode=skills (1x quota)',
        '  --antigravity-agents              Shortcut for --antigravity-mode=agents (4x custom agents)',
        '  -h, --help                        Show this help message',
      ].join('\n') + '\n'
    );
    process.exit(0);
  }

  let report;
  try {
    report = syncAllHarnesses({
      dryRun: opts.dryRun,
      pull: opts.pull,
      noPull: opts.noPull,
      noHooks: opts.noHooks,
      harnesses: opts.harnesses,
      sloptimizeMode: opts.sloptimizeMode,
      graphNavigationMode: opts.graphNavigationMode,
      antigravityMode: opts.antigravityMode,
    });
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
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
  VALID_HARNESSES,
  HARNESS_LABELS,
  CLAUDE_DEFAULT_IMPORT_LINE,
  CLAUDE_BRIDGE_START,
  CLAUDE_BRIDGE_END,
  LEGACY_GRAPH_NAV_START,
  LEGACY_GRAPH_NAV_END,
  parseHarnessList,
  normalizeToolingMode,
  rainmakerConfigPath,
  resolveToolingOptions,
  persistToolingConfig,
  parseCliArgs,
  findBinaryOnPath,
  resolveSafeWindowsShim,
  runCliSafe,
  lstatExists,
  isClaudeProfileDirectory,
  discoverClaudeConfigRoots,
  hasClaudeDefaultImport,
  stripMarkedBridgeBlocksLinear,
  syncSecondaryClaudeMdHygiene,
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
