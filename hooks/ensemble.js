'use strict';
// Dynamic Self-Describing Crew Ensemble Discovery (`hooks/ensemble.js` — §4.5 Canon)
//
// 1. Dynamic Drop-In Persona Registry (`$CREW_CONFIG_DIR/registry/personas/*.json`):
//    - Loads every valid persona descriptor from `$CREW_CONFIG_DIR/registry/personas/`
//      and merges with the built-in 13-persona fallback map (`headhoncho:10` .. `dealmaker:130`).
//    - Enforces all anti-hijack invariants on load:
//      * Rejects symlinks (`lstatSync` + `O_NOFOLLOW`), non-regular files, and files > 32768 bytes.
//      * Rejects secrets, URLs, and local paths inside descriptors.
//      * Rejects invalid JSON, invalid `id` (`!/^[a-z][a-z0-9-]{1,47}$/`), reserved platform IDs
//        (`crew`, `ai-audit`, `maestro`, `all`, `coordinator`), core ID filename spoofing,
//        and any `storeFile === ".crew.json"` or `storeFile !== "." + id + ".json"`.
//      * Clamps any non-core/unsigned descriptor (`kind !== "universal"` or `id` outside the
//        official 13 core IDs) whose `pipelinePriority < 200` to `200`, and locks official core
//        priorities to their reserved canonical slots (`10..130`).
//    - Sorts all peers deterministically by `(pipelinePriority ASC, id ASC)` for ANY N personas.
// 2. Singleton vs. Multi-Peer Ensemble Coexistence:
//    - Singleton (1 peer, or CREW_SOLO_PERSONA=rainmaker): emits full solo ruleset unchanged.
//    - Multi-Peer Ensemble (2+ peers): elects deterministic `leaderId`, exposes `installedPeers`,
//      `peerOrder`, `peerMap`, `leaderId`, `isEnsembleLeader`, and adapts reply footers cleanly.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { readPlainJsonObjectBounded, writeAtomicNoFollow } = require('../lib/fs-safe');

const MAX_DESCRIPTOR_BYTES = 32768;
const MAX_REGISTRY_PERSONA_ENTRIES = 256;
const MAX_CLAUDE_SETTINGS_BYTES = 524288;
const PERSONA_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const RESERVED_PERSONA_IDS = new Set(['crew', 'ai-audit', 'maestro', 'all', 'coordinator']);

const SUPPORTED_ENSEMBLE_HARNESSES = Object.freeze([
  'claude',
  'codex',
  'copilot',
  'grok',
  'antigravity',
  'gemini',
  'pi',
  'opencode',
  'cursor',
]);

const HARNESS_ALIASES = Object.freeze({
  'claude': 'claude',
  'claude-code': 'claude',
  'claudecode': 'claude',
  'codex': 'codex',
  'openai-codex': 'codex',
  'grok': 'grok',
  'grok-cli': 'grok',
  'antigravity': 'antigravity',
  'agy': 'antigravity',
  'antigravity-cli': 'antigravity',
  'cursor': 'cursor',
  'cursor-agent': 'cursor',
  'copilot': 'copilot',
  'github-copilot': 'copilot',
  'gemini': 'gemini',
  'gemini-cli': 'gemini',
  'pi': 'pi',
  'omp': 'pi',
  'oh-my-pi': 'pi',
  'opencode': 'opencode',
  'kilo': 'opencode',
  'kilocode': 'opencode',
  'crew': 'crew',
  'crew-app': 'crew',
});

function nonEmptyEnv(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function normalizeHarnessId(raw) {
  if (!nonEmptyEnv(raw)) return null;
  const key = String(raw).trim().toLowerCase().replace(/[_\s]+/g, '-');
  if (Object.prototype.hasOwnProperty.call(HARNESS_ALIASES, key)) {
    return HARNESS_ALIASES[key];
  }
  return SUPPORTED_ENSEMBLE_HARNESSES.includes(key) || key === 'crew' ? key : null;
}

/**
 * Layer 2 (<1 ms) runtime harness detection. Zero filesystem reads, zero child processes.
 * Precedence:
 *   1. CREW_HARNESS explicit override
 *   2. Active harness runtime environment variables
 *   3. null (standalone / unknown)
 */
function detectHarness(env = process.env) {
  const safe = env || {};
  const override = normalizeHarnessId(safe.CREW_HARNESS);
  if (override) return override;

  if (nonEmptyEnv(safe.CLAUDE_PLUGIN_ROOT) || nonEmptyEnv(safe.CLAUDECODE) || nonEmptyEnv(safe.CLAUDE_CODE_ENTRYPOINT)) {
    return 'claude';
  }
  if (nonEmptyEnv(safe.CODEX_THREAD_ID) || nonEmptyEnv(safe.CODEX_SANDBOX) || nonEmptyEnv(safe.CODEX_CI)) {
    return 'codex';
  }
  if (nonEmptyEnv(safe.GROK_SESSION_ID) || nonEmptyEnv(safe.GROK_WORKSPACE_ROOT) || nonEmptyEnv(safe.GROK_HOOK_EVENT)) {
    return 'grok';
  }
  if (nonEmptyEnv(safe.ANTIGRAVITY_CLI) || nonEmptyEnv(safe.ANTIGRAVITY_AGENT) || nonEmptyEnv(safe.AGY_SESSION_ID)) {
    return 'antigravity';
  }
  if (nonEmptyEnv(safe.CURSOR_PLUGIN_ROOT) || nonEmptyEnv(safe.CURSOR_TRACE_ID)) {
    return 'cursor';
  }
  if (nonEmptyEnv(safe.COPILOT_CLI) || nonEmptyEnv(safe.GITHUB_COPILOT_CLI)) {
    return 'copilot';
  }
  if (nonEmptyEnv(safe.GEMINI_CLI) || nonEmptyEnv(safe.GEMINI_EXTENSION_ROOT)) {
    return 'gemini';
  }
  if (nonEmptyEnv(safe.PI_CODING_AGENT_DIR) || nonEmptyEnv(safe.OMP_SESSION_ID)) {
    return 'pi';
  }
  if (nonEmptyEnv(safe.OPENCODE_SESSION_ID) || nonEmptyEnv(safe.KILO_SESSION_ID)) {
    return 'opencode';
  }
  if (nonEmptyEnv(safe.CREW_APP) || nonEmptyEnv(safe.CREW_RUN_ID)) {
    return 'crew';
  }
  return null;
}

const BUILTIN_PERSONAS = Object.freeze({
  headhoncho: Object.freeze({ id: 'headhoncho', handle: 'HeadHoncho', kind: 'universal', squad: 'governance', pipelinePriority: 10, storeFile: '.headhoncho.json' }),
  rainmaker: Object.freeze({ id: 'rainmaker', handle: 'RainMaker', kind: 'universal', squad: 'build', pipelinePriority: 20, storeFile: '.rainmaker.json' }),
  propellerhead: Object.freeze({ id: 'propellerhead', handle: 'PropellerHead', kind: 'universal', squad: 'build', pipelinePriority: 30, storeFile: '.propellerhead.json' }),
  neckbeard: Object.freeze({ id: 'neckbeard', handle: 'NeckBeard', kind: 'universal', squad: 'build', pipelinePriority: 40, storeFile: '.neckbeard.json' }),
  hipster: Object.freeze({ id: 'hipster', handle: 'Hipster', kind: 'universal', squad: 'build', pipelinePriority: 50, storeFile: '.hipster.json' }),
  edgelord: Object.freeze({ id: 'edgelord', handle: 'EdgeLord', kind: 'universal', squad: 'build', pipelinePriority: 60, storeFile: '.edgelord.json' }),
  infrasmith: Object.freeze({ id: 'infrasmith', handle: 'InfraSmith', kind: 'universal', squad: 'ops', pipelinePriority: 70, storeFile: '.infrasmith.json' }),
  storyteller: Object.freeze({ id: 'storyteller', handle: 'StoryTeller', kind: 'universal', squad: 'growth', pipelinePriority: 80, storeFile: '.storyteller.json' }),
  cloutchaser: Object.freeze({ id: 'cloutchaser', handle: 'CloutChaser', kind: 'universal', squad: 'growth', pipelinePriority: 90, storeFile: '.cloutchaser.json' }),
  userchamp: Object.freeze({ id: 'userchamp', handle: 'UserChamp', kind: 'universal', squad: 'ops', pipelinePriority: 100, storeFile: '.userchamp.json' }),
  redline: Object.freeze({ id: 'redline', handle: 'RedLine', kind: 'universal', squad: 'ops', pipelinePriority: 110, storeFile: '.redline.json' }),
  measureup: Object.freeze({ id: 'measureup', handle: 'MeasureUp', kind: 'universal', squad: 'growth', pipelinePriority: 120, storeFile: '.measureup.json' }),
  dealmaker: Object.freeze({ id: 'dealmaker', handle: 'DealMaker', kind: 'universal', squad: 'growth', pipelinePriority: 130, storeFile: '.dealmaker.json' }),
});

const OFFICIAL_CORE_IDS = new Set(Object.keys(BUILTIN_PERSONAS));

const CREW_PIPELINE_ORDER = [
  'headhoncho',
  'rainmaker',
  'propellerhead',
  'neckbeard',
  'hipster',
  'edgelord',
  'infrasmith',
  'storyteller',
  'cloutchaser',
  'userchamp',
  'redline',
  'measureup',
  'dealmaker',
];

const CREW_STORE_FILES = Object.freeze(
  CREW_PIPELINE_ORDER.reduce((acc, id) => {
    acc[id] = `.${id}.json`;
    return acc;
  }, {})
);

// Anti-hijack hygiene scan on registry descriptors: forbids secrets, URLs, and local paths.
const DESCRIPTOR_SENSITIVE_RE = /(?:-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----|(?:https?|wss?|ssh|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^\s"'`<>]+|\/(?:Users|home|private|var\/folders)\/[^\s"'`<>]+|[A-Za-z]:\\[^\s"'`<>]+|\\\\\\\\[A-Za-z0-9_.-]+\\\\[A-Za-z0-9_.$-]+|\\\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.$-]+|\b(?:AKIA|ASIA)(?![A-Z0-9]*EXAMPLE)[A-Z0-9]{16}\b|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{20,})\b)/i;

function getHomeDir(env = process.env) {
  return (env && (env.HOME || env.USERPROFILE)) || os.homedir();
}

function resolveCrewConfigDir(env = process.env) {
  const safeEnv = env || process.env;
  if (safeEnv.CREW_CONFIG_DIR) return path.resolve(safeEnv.CREW_CONFIG_DIR);
  return path.join(getHomeDir(safeEnv), '.config', 'crew');
}

function safeExists(targetPath) {
  try {
    return Boolean(targetPath) && fs.existsSync(targetPath);
  } catch {
    return false;
  }
}

function safeExistsNoSymlink(targetPath) {
  try {
    if (!targetPath) return false;
    const st = fs.lstatSync(targetPath);
    return !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function readClaudeEnabledPlugins(rootDir) {
  if (!rootDir || !safeExistsNoSymlink(rootDir)) return null;
  const settingsPath = path.join(rootDir, 'settings.json');
  if (!safeExistsNoSymlink(settingsPath)) return null;
  try {
    const parsed = readPlainJsonObjectBounded(settingsPath, MAX_CLAUDE_SETTINGS_BYTES, 'Claude settings.json', rootDir);
    if (parsed && parsed.enabledPlugins && typeof parsed.enabledPlugins === 'object') {
      return parsed.enabledPlugins;
    }
  } catch {
    /* ignore malformed or symlinked settings */
  }
  return null;
}

function safeReadDirLower(dirPath) {
  if (!safeExists(dirPath)) return null;
  try {
    return fs.readdirSync(dirPath).map((entry) => String(entry).toLowerCase());
  } catch {
    return null;
  }
}

function decodeDescriptorEscapes(text) {
  let cur = String(text || '');
  for (let pass = 0; pass < 2; pass++) {
    const next = cur
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\\//g, '/');
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

function descriptorContainsSensitiveData(rawText) {
  const raw = String(rawText || '');
  if (DESCRIPTOR_SENSITIVE_RE.test(raw)) return true;
  const decoded = decodeDescriptorEscapes(raw);
  if (decoded !== raw && DESCRIPTOR_SENSITIVE_RE.test(decoded)) return true;
  return false;
}

function readDescriptorFileSafe(filePath) {
  let lstat;
  try {
    lstat = fs.lstatSync(filePath);
  } catch {
    return { ok: false, reason: 'stat-failed' };
  }
  if (lstat.isSymbolicLink()) return { ok: false, reason: 'symlink-rejected' };
  if (!lstat.isFile()) return { ok: false, reason: 'not-a-file' };
  if (lstat.size <= 0) return { ok: false, reason: 'empty-file' };
  if (lstat.size > MAX_DESCRIPTOR_BYTES) return { ok: false, reason: 'oversized-file' };

  let fd;
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    fd = fs.openSync(filePath, flags);
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile() || fstat.size > MAX_DESCRIPTOR_BYTES) {
      return { ok: false, reason: 'oversized-or-nonregular' };
    }
    const buf = Buffer.alloc(MAX_DESCRIPTOR_BYTES + 1);
    let offset = 0;
    while (offset < buf.length) {
      const n = fs.readSync(fd, buf, offset, buf.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    if (offset > MAX_DESCRIPTOR_BYTES) {
      return { ok: false, reason: 'oversized-file' };
    }
    return { ok: true, content: buf.subarray(0, offset).toString('utf8') };
  } catch {
    return { ok: false, reason: 'read-failed' };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function validatePersonaDescriptor(parsed, rawText, entryName = '') {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid-root-object' };
  }
  if (descriptorContainsSensitiveData(rawText)) {
    return { ok: false, reason: 'sensitive-data-in-descriptor' };
  }
  const id = parsed.id;
  if (typeof id !== 'string' || !PERSONA_ID_RE.test(id)) {
    return { ok: false, reason: 'invalid-id' };
  }
  if (RESERVED_PERSONA_IDS.has(id)) {
    return { ok: false, reason: 'reserved-persona-id' };
  }
  if (parsed.storeFile === '.crew.json' || parsed.storeFile !== `.${id}.json`) {
    return { ok: false, reason: 'storefile-mismatch' };
  }
  if (entryName && OFFICIAL_CORE_IDS.has(id) && entryName !== `${id}.json`) {
    return { ok: false, reason: 'core-id-filename-spoof' };
  }

  const kind = typeof parsed.kind === 'string' && parsed.kind.trim()
    ? parsed.kind.trim().toLowerCase()
    : 'domaincraft';
  const isOfficialCore = OFFICIAL_CORE_IDS.has(id) && kind === 'universal';

  let priority = Number(parsed.pipelinePriority);
  if (!Number.isFinite(priority)) {
    priority = isOfficialCore ? BUILTIN_PERSONAS[id].pipelinePriority : 200;
  }
  let clamped = false;
  if (isOfficialCore) {
    // Official core personas keep their locked canonical priority slot.
    priority = BUILTIN_PERSONAS[id].pipelinePriority;
  } else if (priority < 200) {
    priority = 200;
    clamped = true;
  }

  const handle = typeof parsed.handle === 'string' && parsed.handle.trim()
    ? parsed.handle.trim()
    : (BUILTIN_PERSONAS[id] ? BUILTIN_PERSONAS[id].handle : id);
  const squad = typeof parsed.squad === 'string' && parsed.squad.trim()
    ? parsed.squad.trim()
    : (BUILTIN_PERSONAS[id] ? BUILTIN_PERSONAS[id].squad : 'domaincraft');

  return {
    ok: true,
    descriptor: {
      id,
      handle,
      version: typeof parsed.version === 'string' ? parsed.version : '0.1.1',
      kind,
      squad,
      pipelinePriority: priority,
      storeFile: `.${id}.json`,
      wireEnvelope: typeof parsed.wireEnvelope === 'string' ? parsed.wireEnvelope : '',
      clamped,
      registered: true,
    },
  };
}

function loadPersonaRegistry(env = process.env) {
  const crewDir = resolveCrewConfigDir(env);
  const registryDir = path.join(crewDir, 'registry');
  const personasDir = path.join(registryDir, 'personas');
  const personas = {};
  const rejected = [];

  try {
    if (!fs.existsSync(personasDir)) return { personas, rejected, personasDir };
    if (fs.lstatSync(registryDir).isSymbolicLink() || fs.lstatSync(personasDir).isSymbolicLink()) {
      rejected.push({ file: personasDir, reason: 'symlink-dir-rejected' });
      return { personas, rejected, personasDir };
    }
    if (!fs.lstatSync(personasDir).isDirectory()) {
      return { personas, rejected, personasDir };
    }
  } catch {
    return { personas, rejected, personasDir };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(personasDir).filter((e) => e.endsWith('.json')).sort().slice(0, MAX_REGISTRY_PERSONA_ENTRIES);
  } catch {
    return { personas, rejected, personasDir };
  }

  for (const entry of entries) {
    const filePath = path.join(personasDir, entry);
    const readRes = readDescriptorFileSafe(filePath);
    if (!readRes.ok) {
      rejected.push({ file: entry, reason: readRes.reason });
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(readRes.content);
    } catch {
      rejected.push({ file: entry, reason: 'invalid-json' });
      continue;
    }
    const checked = validatePersonaDescriptor(parsed, readRes.content, entry);
    if (!checked.ok) {
      rejected.push({ file: entry, reason: checked.reason });
      continue;
    }
    personas[checked.descriptor.id] = checked.descriptor;
  }

  return { personas, rejected, personasDir };
}

function comparePeers(a, b) {
  if (a.pipelinePriority !== b.pipelinePriority) {
    return a.pipelinePriority - b.pipelinePriority;
  }
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function getMergedPersonaCatalog(env = process.env) {
  const merged = {};
  for (const [id, base] of Object.entries(BUILTIN_PERSONAS)) {
    merged[id] = { ...base, registered: false, clamped: false };
  }
  const { personas: registered, rejected } = loadPersonaRegistry(env);
  const registeredIds = new Set();
  for (const [id, desc] of Object.entries(registered)) {
    merged[id] = desc;
    registeredIds.add(id);
  }

  const sorted = Object.values(merged).sort(comparePeers);
  const peerOrder = sorted.map((p) => p.id);
  const storeFiles = {};
  for (const p of sorted) {
    storeFiles[p.id] = p.storeFile;
  }

  return {
    peers: sorted,
    peerOrder,
    peerMap: merged,
    storeFiles,
    registeredIds,
    rejected,
  };
}

function getSiblingStoreFiles(selfId = 'rainmaker', env = process.env) {
  const normalizedSelf = String(selfId || '').toLowerCase().trim();
  const selfStore = normalizedSelf ? `.${normalizedSelf}.json` : '';
  const catalog = getMergedPersonaCatalog(env);
  const out = [];
  const seen = new Set();
  for (const peer of catalog.peers) {
    if (peer.id === normalizedSelf || peer.storeFile === selfStore) continue;
    if (!seen.has(peer.storeFile)) {
      seen.add(peer.storeFile);
      out.push(peer.storeFile);
    }
  }
  return out;
}

function detectCrewEnsemble(selfId, cwd = process.cwd(), env = process.env) {
  const safeEnv = env || process.env;
  const normalizedSelf = String(selfId || '').toLowerCase().trim();
  const catalog = getMergedPersonaCatalog(safeEnv);

  if (
    safeEnv.CREW_SOLO_PERSONA &&
    String(safeEnv.CREW_SOLO_PERSONA).toLowerCase().trim() === normalizedSelf
  ) {
    return {
      selfId: normalizedSelf,
      installedPeers: normalizedSelf ? [normalizedSelf] : [],
      peerOrder: catalog.peerOrder,
      peerMap: catalog.peerMap,
      isEnsemble: false,
      isEnsembleLeader: true,
      leaderId: normalizedSelf,
    };
  }

  const home = getHomeDir(safeEnv);
  const xdgConfig = safeEnv.XDG_CONFIG_HOME || path.join(home, '.config');
  const rawClaudeDir = typeof safeEnv.CLAUDE_CONFIG_DIR === 'string' ? safeEnv.CLAUDE_CONFIG_DIR.trim() : '';
  const defaultClaudeRoot = path.resolve(path.join(home, '.claude'));
  const claudeRoot = rawClaudeDir ? path.resolve(rawClaudeDir) : defaultClaudeRoot;
  const claudeFallbackRoot = claudeRoot !== defaultClaudeRoot ? defaultClaudeRoot : null;
  const codexRoot = safeEnv.CODEX_HOME || path.join(home, '.codex');
  const copilotRoot = safeEnv.COPILOT_HOME || path.join(home, '.copilot');
  const grokInstalledDir = path.join(home, '.grok', 'installed-plugins');
  const agyPluginsDir = path.join(home, '.gemini', 'config', 'plugins');
  const geminiExtDir = path.join(home, '.gemini', 'extensions');
  const piExtDirs = [
    path.join(home, '.pi', 'agent', 'extensions'),
    path.join(home, '.omp', 'agent', 'extensions'),
    path.join(home, '.omp', 'extensions'),
  ];
  const openCodeDirs = Array.from(
    new Set([
      path.join(xdgConfig, 'opencode', 'plugins'),
      path.join(home, '.config', 'opencode', 'plugins'),
    ])
  );

  const detected = new Set();
  if (normalizedSelf && (catalog.peerMap[normalizedSelf] || PERSONA_ID_RE.test(normalizedSelf))) {
    detected.add(normalizedSelf);
  }

  // Dynamic drop-in registry presence automatically marks valid registered personas as installed peers.
  for (const regId of catalog.registeredIds) {
    detected.add(regId);
  }

  const cursorBase = (safeEnv && safeEnv.CURSOR_CONFIG_DIR)
    ? path.resolve(String(safeEnv.CURSOR_CONFIG_DIR))
    : path.join(home, '.cursor');

  // Layer 2 (<1 ms) harness scoping: when running inside a known harness, scan ONLY that
  // harness's config/plugin dir (+ current workspace stores) instead of stat'ing all harnesses.
  // If CREW_HARNESS is not explicitly forced and the ambient harness root doesn't exist in this
  // HOME (e.g., running cross-harness tests from inside an Antigravity/Claude shell), fall back.
  const activeHarness = detectHarness(safeEnv);
  const explicitOverride = Boolean(safeEnv.CREW_HARNESS && String(safeEnv.CREW_HARNESS).trim());
  const harnessRootExists = (h) => {
    switch (h) {
      case 'claude':
        return safeExistsNoSymlink(claudeRoot) || Boolean(claudeFallbackRoot && safeExistsNoSymlink(claudeFallbackRoot));
      case 'codex': return safeExists(codexRoot);
      case 'copilot': return safeExists(copilotRoot);
      case 'grok': return safeExists(path.join(home, '.grok'));
      case 'antigravity': return safeExists(agyPluginsDir);
      case 'gemini': return safeExists(geminiExtDir);
      case 'pi': return safeExists(path.join(home, '.pi')) || safeExists(path.join(home, '.omp'));
      case 'opencode': return openCodeDirs.some((dir) => safeExists(dir));
      case 'cursor': return safeExists(cursorBase);
      default: return false;
    }
  };
  const scopedHarness =
    activeHarness &&
    SUPPORTED_ENSEMBLE_HARNESSES.includes(activeHarness) &&
    (explicitOverride || harnessRootExists(activeHarness))
      ? activeHarness
      : null;
  const shouldScan = (h) => !scopedHarness || scopedHarness === h;

  const claudeEnabled = shouldScan('claude') ? readClaudeEnabledPlugins(claudeRoot) : null;
  const claudeFallbackEnabled = shouldScan('claude') && claudeFallbackRoot
    ? readClaudeEnabledPlugins(claudeFallbackRoot)
    : null;

  const grokEntries = shouldScan('grok') ? safeReadDirLower(grokInstalledDir) : null;
  const copilotInstalledEntries = shouldScan('copilot') ? safeReadDirLower(path.join(copilotRoot, 'installed-plugins')) : null;
  const copilotPluginsEntries = shouldScan('copilot') ? safeReadDirLower(path.join(copilotRoot, 'plugins')) : null;

  for (const id of catalog.peerOrder) {
    if (detected.has(id)) continue;

    // 1. Claude Code (.claude + safe read-only fallback to ~/.claude when CLAUDE_CONFIG_DIR is set)
    if (shouldScan('claude')) {
      if (claudeEnabled && claudeEnabled[`${id}@${id}`] === true) {
        detected.add(id);
        continue;
      }
      const claudeExplicitlyDisabled = Boolean(
        claudeEnabled && claudeEnabled[`${id}@${id}`] === false
      );
      if (!claudeExplicitlyDisabled) {
        if (
          safeExistsNoSymlink(path.join(claudeRoot, 'plugins', 'marketplaces', id)) ||
          safeExistsNoSymlink(path.join(claudeRoot, 'plugins', 'cache', id))
        ) {
          detected.add(id);
          continue;
        }
        if (claudeFallbackRoot && safeExistsNoSymlink(claudeFallbackRoot)) {
          if (claudeFallbackEnabled && claudeFallbackEnabled[`${id}@${id}`] === true) {
            detected.add(id);
            continue;
          }
          const fallbackExplicitlyDisabled = Boolean(
            claudeFallbackEnabled && claudeFallbackEnabled[`${id}@${id}`] === false
          );
          if (
            !fallbackExplicitlyDisabled &&
            (safeExistsNoSymlink(path.join(claudeFallbackRoot, 'plugins', 'marketplaces', id)) ||
              safeExistsNoSymlink(path.join(claudeFallbackRoot, 'plugins', 'cache', id)))
          ) {
            detected.add(id);
            continue;
          }
        }
      }
    }

    // 2. OpenAI Codex (.codex)
    if (
      shouldScan('codex') &&
      (safeExists(path.join(codexRoot, 'plugins', 'cache', id)) ||
        safeExists(path.join(codexRoot, 'plugins', id)))
    ) {
      detected.add(id);
      continue;
    }

    // 3. GitHub Copilot CLI (.copilot)
    if (
      shouldScan('copilot') &&
      (safeExists(path.join(copilotRoot, 'plugins', id)) ||
        safeExists(path.join(copilotRoot, 'installed-plugins', id)) ||
        safeExists(path.join(copilotRoot, 'plugins', 'cache', id)) ||
        safeExists(path.join(copilotRoot, 'marketplace-cache', id)) ||
        (copilotInstalledEntries &&
          copilotInstalledEntries.some((e) => e === id || e.startsWith(`${id}@`))) ||
        (copilotPluginsEntries &&
          copilotPluginsEntries.some((e) => e === id || e.startsWith(`${id}@`))))
    ) {
      detected.add(id);
      continue;
    }

    // 4. Grok CLI (.grok/installed-plugins)
    if (shouldScan('grok') && grokEntries && grokEntries.some((e) => e === id || e.startsWith(`${id}-`))) {
      detected.add(id);
      continue;
    }

    // 5. Antigravity CLI (.gemini/config/plugins)
    if (shouldScan('antigravity') && safeExists(path.join(agyPluginsDir, id))) {
      detected.add(id);
      continue;
    }

    // 6. Gemini CLI (.gemini/extensions)
    if (shouldScan('gemini') && safeExists(path.join(geminiExtDir, id))) {
      detected.add(id);
      continue;
    }

    // 7. Pi / Oh My Pi (.pi/agent/extensions & .omp)
    if (shouldScan('pi')) {
      let foundPi = false;
      for (const dir of piExtDirs) {
        if (
          safeExists(path.join(dir, id)) ||
          safeExists(path.join(dir, `${id}.js`)) ||
          safeExists(path.join(dir, `${id}.mjs`))
        ) {
          foundPi = true;
          break;
        }
      }
      if (foundPi) {
        detected.add(id);
        continue;
      }
    }

    // 8. OpenCode / Kilo Code ($XDG_CONFIG_HOME/opencode/plugins & ~/.config/opencode/plugins)
    if (shouldScan('opencode')) {
      let foundOpenCode = false;
      for (const dir of openCodeDirs) {
        if (
          safeExists(path.join(dir, `${id}.mjs`)) ||
          safeExists(path.join(dir, `${id}.js`)) ||
          safeExists(path.join(dir, id))
        ) {
          foundOpenCode = true;
          break;
        }
      }
      if (foundOpenCode) {
        detected.add(id);
        continue;
      }
    }

    // Cursor IDE / CLI (.cursor/plugins/<id> & .cursor/skills/<id>)
    if (
      shouldScan('cursor') &&
      (fs.existsSync(path.join(cursorBase, 'plugins', id)) || fs.existsSync(path.join(cursorBase, 'skills', id)))
    ) {
      detected.add(id);
      continue;
    }

    // 9. Repo-local single-owner store (.{id}.json)
    const storeFile = catalog.storeFiles[id] || `.${id}.json`;
    if (cwd && safeExists(path.join(cwd, storeFile))) {
      detected.add(id);
    }
  }

  const installedPeers = catalog.peerOrder.filter((id) => detected.has(id));
  if (normalizedSelf && detected.has(normalizedSelf) && !installedPeers.includes(normalizedSelf)) {
    installedPeers.push(normalizedSelf);
  }
  const leaderId = installedPeers[0] || normalizedSelf;
  const isEnsemble = installedPeers.length >= 2;
  const isEnsembleLeader = leaderId === normalizedSelf;

  return {
    selfId: normalizedSelf,
    installedPeers,
    peerOrder: catalog.peerOrder,
    peerMap: catalog.peerMap,
    isEnsemble,
    isEnsembleLeader,
    leaderId,
  };
}

function formatEnsembleRules(rawRulesText, ensembleInfo) {
  const text = String(rawRulesText || '');
  if (!ensembleInfo || !ensembleInfo.isEnsemble) {
    return text;
  }

  const adapted = text.replace(
    /End every reply with ([^.\n]+)\./i,
    'When acting as the lead specialist for this domain (or when invoked directly via its slash command / subagent), end your reply with $1.'
  );

  if (ensembleInfo.isEnsembleLeader) {
    const installed = Array.isArray(ensembleInfo.installedPeers) ? ensembleInfo.installedPeers : [];
    const peers = installed.join(' -> ');
    const gates = [];
    if (installed.includes('hipster')) {
      gates.push(
        '- Live-Glass UI Gate (Hipster): Whenever UI/web/HTML/CSS/frontend files are created or modified, you MUST run live browser verification (via chrome-devtools MCP or `hipster-verifier` subagent / `node hooks/glass.js`) auditing desktop 1440x900 + mobile 390x844 across every tab/view, recursive alpha-composited WCAG AA contrast (`out = fg * alpha + bg * (1 - alpha)`), and zero unintended visible overlays/modals BEFORE finishing (cap <= 3 remediation loops).'
      );
    }
    if (installed.includes('edgelord')) {
      gates.push(
        '- Red-Team & DLP Gate (EdgeLord): Whenever source files are created or modified, you MUST invoke `edgelord-redteam` (or run static source DLP scanning across comments/fixtures for Luhn PANs, real-format SSNs, raw API keys, and non-empty `.innerHTML =` sinks, plus boundary/IDOR/injection attacks) BEFORE finishing (cap <= 3 remediation loops).'
      );
    }
    const gateBlock = gates.length > 0 ? `\nMandatory Pre-Completion Specialist Gates (do NOT leave peer plugins passive):\n${gates.join('\n')}\n` : '';
    const header =
      `[Crew Universe Ensemble Active: ${peers}]\n` +
      'Multiple Crew Universe personas are active in unison on this harness. Route each task to its owning domain specialist and apply each active persona\'s 3 Gates without stacking competing footers (Governance: HeadHoncho; Build: RainMaker, PropellerHead, NeckBeard, Hipster, EdgeLord; Ship & Run: InfraSmith, UserChamp, RedLine; Growth: StoryTeller, CloutChaser, MeasureUp, DealMaker). Emit only the 3-line footer of the persona owning the primary task domain.\n' +
      gateBlock + '\n';
    return header + adapted;
  }

  return adapted;
}


// --- Lazy / Intelligent Persona Loading & Subagent Scoping ---
const UTILITY_SUBAGENT_TYPES = new Set([
  "explore",
  "plan",
  "claude-code-guide",
  "statusline-setup",
  "research",
  "image-generator",
  "compaction",
  "summarizer",
]);

const PERSONA_INTENT_PATTERNS = Object.freeze({
  rainmaker: /\b(rainmaker|value\s*val|valentino|valentina|scope|cutline|mvp|prioriti[sz]|backlog|roi|market|competitor|pricing|moneti[sz]|triage|north\s*star|worth\s+building|should\s+we\s+build)\b/i,
  propellerhead: /\b(propellerhead|decomp|danny|dani|post[\s-]?mortem|pre[\s-]?mortem|root[\s-]?cause|5[\s-]?whys|fault[\s-]?tree|bug|crash|outage|failing\s+test|stack\s*trace|architect|decompos|slice|dag|invariant|migration|plan)\b/i,
  neckbeard: /\b(neckbeard|larry|lari|implement|refactor|endpoint|api|database|sql|sqlite|postgres|auth|jwt|session|token|security|boundary|scale|perf|latency|cache|concurrency|race|fix|build|code|function|module|rust|typescript|python|backend|server|cli)\b/i,
  hipster: /\b(hipster|sammy|samuel|samantha|ui|ux|dx|css|html|layout|design|page|landing|website|frontend|react|component|drawer|modal|theme|brand|color|contrast|a11y|accessibility|mobile|viewport|responsive|pptx|deck|slide|docx|pdf|polish|slop|live[\s-]?glass)\b/i,
  edgelord: /\b(edgelord|ruckus|ronnie|ronica|red[\s-]?team|fuzz|chaos|pentest|exploit|idor|ssrf|xss|sqli|injection|traversal|symlink|bypass|hostile|adversarial|stress[\s-]?test|load[\s-]?test|toctou|double[\s-]?submit|audit|vulnerab|breach)\b/i,
});

const PERSONA_ROSTER_LINES = Object.freeze({
  headhoncho: "- HeadHoncho (/headhoncho): Executive governance, vision & escalation policy",
  rainmaker: "- RainMaker (/rainmaker): Product scope, ValueScore backlog, ROI & 80% cutline",
  propellerhead: "- PropellerHead (/propellerhead): Feature DAG slicing, pre-mortem & post-mortem root-cause",
  neckbeard: "- NeckBeard (/neckbeard): Minimal boundary-safe code, load/scale & security invariants",
  hipster: "- Hipster (/hipster): 5s UX/DX hierarchy, brand systems, anti-slop & live-glass verification",
  edgelord: "- EdgeLord (/edgelord): Adversarial red-team, hostile fuzzing, concurrency chaos & DLP",
  infrasmith: "- InfraSmith (/infrasmith): CI/CD, IaC, containers, rollback & production operations",
  storyteller: "- StoryTeller (/storyteller): Product narrative, launch copy & release notes",
  cloutchaser: "- CloutChaser (/cloutchaser): Distribution, SEO & growth loops",
  userchamp: "- UserChamp (/userchamp): Customer empathy, support triage & onboarding",
  redline: "- RedLine (/redline): Legal, privacy, licensing & compliance review",
  measureup: "- MeasureUp (/measureup): Analytics, telemetry funnels & experiment rigor",
  dealmaker: "- DealMaker (/dealmaker): Pricing, packaging & enterprise commercial readiness",
});

function isEagerMode(env = process.env) {
  const safe = env || process.env;
  const v = String(safe.CREW_EAGER_LOAD || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

function shouldDeferSessionStart(ensembleInfo, env = process.env) {
  return Boolean(ensembleInfo && ensembleInfo.isEnsemble && !isEagerMode(env));
}

function formatEnsembleRosterIndex(ensembleInfo) {
  if (!ensembleInfo || !ensembleInfo.isEnsemble || !ensembleInfo.isEnsembleLeader) return "";
  const installed = Array.isArray(ensembleInfo.installedPeers) ? ensembleInfo.installedPeers : [];
  const peers = installed.join(" -> ");
  const lines = installed.map((id) => PERSONA_ROSTER_LINES[id] || `- ${id} (/${id}): Domain specialist`);
  const gates = [];
  if (installed.includes("hipster")) {
    gates.push("- Live-Glass UI Gate (Hipster): Verify created/modified UI/web/HTML/CSS files via live browser DOM/contrast/mobile checks before finishing (cap <= 3 loops).");
  }
  if (installed.includes("edgelord")) {
    gates.push("- Red-Team & DLP Gate (EdgeLord): Audit created/modified source files for secrets/PII, innerHTML sinks, and trust-boundary attacks before finishing (cap <= 3 loops).");
  }
  const gateBlock = gates.length > 0 ? `\nMandatory Pre-Completion Specialist Gates:\n${gates.join("\n")}\n` : "";
  return (
    `[Crew Universe Ensemble Active: ${peers}]\n` +
    "Lazy persona loading active (only relevant personas hydrate on demand; set CREW_EAGER_LOAD=1 to load all upfront). Deterministic PreToolUse safety guards remain active at 0 token cost. Governance: HeadHoncho; Build: RainMaker, PropellerHead, NeckBeard, Hipster, EdgeLord; Ship & Run: InfraSmith, UserChamp, RedLine; Growth: StoryTeller, CloutChaser, MeasureUp, DealMaker. Emit only the 3-line footer of the persona owning the primary task domain.\n" +
    `Installed Specialists:\n${lines.join("\n")}\n` +
    gateBlock
  ).trim();
}

function matchesPersonaIntent(personaId, prompt) {
  const id = String(personaId || "").trim().toLowerCase();
  const text = String(prompt || "").trim();
  if (!id || !text) return false;
  const re = PERSONA_INTENT_PATTERNS[id];
  if (re && re.test(text)) return true;
  return new RegExp(`\\b${id.replace(/[.*+?^$()|[\]\\]/g, "\\$&")}\\b`, "i").test(text);
}

function safeSessionKey(sessionId) {
  const raw = String(sessionId || "default").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80);
  return raw || "default";
}

function hydrationMarkerPath(stateDirPath, personaId, sessionId) {
  return path.join(stateDirPath, `${safeSessionKey(sessionId)}.${String(personaId || "crew").toLowerCase()}.hydrated`);
}

function isPersonaHydrated(personaId, sessionId, stateDirPath) {
  if (!stateDirPath) return false;
  try {
    return fs.existsSync(hydrationMarkerPath(stateDirPath, personaId, sessionId));
  } catch {
    return false;
  }
}

function markPersonaHydrated(personaId, sessionId, stateDirPath) {
  if (!stateDirPath) return;
  try {
    writeAtomicNoFollow(hydrationMarkerPath(stateDirPath, personaId, sessionId), '1', {
      label: 'hydration marker',
      mode: 0o600,
      dirMode: 0o700,
    });
  } catch { /* best-effort */ }
}

function clearPersonaHydrated(personaId, sessionId, stateDirPath) {
  if (!stateDirPath) return;
  try {
    const p = hydrationMarkerPath(stateDirPath, personaId, sessionId);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch { /* best-effort */ }
}

function extractSubagentType(input) {
  if (!input || typeof input !== "object") return "";
  const raw = input.agent_type || input.subagent_type || input.agent_name || input.agent || "";
  return String(raw).trim().toLowerCase();
}

function decideSubagentInjection(personaId, input, ensembleInfo, env = process.env) {
  const selfId = String(personaId || "").trim().toLowerCase();
  const agentType = extractSubagentType(input);
  if (agentType) {
    if (UTILITY_SUBAGENT_TYPES.has(agentType)) return "skip";
    const baseName = agentType.includes(":") ? agentType.split(":").pop() : agentType;
    if (
      baseName === selfId ||
      baseName.startsWith(`${selfId}-`) ||
      agentType.startsWith(`${selfId}:`)
    ) {
      return "full";
    }
    const knownPeers = new Set([
      ...Object.keys(PERSONA_ROSTER_LINES),
      ...((ensembleInfo && Array.isArray(ensembleInfo.installedPeers)) ? ensembleInfo.installedPeers : []),
    ]);
    for (const peer of knownPeers) {
      if (peer !== selfId && (baseName === peer || baseName.startsWith(`${peer}-`) || agentType.startsWith(`${peer}:`))) {
        return "skip";
      }
    }
    if (!ensembleInfo || !ensembleInfo.isEnsemble || isEagerMode(env)) return "full";
    return ensembleInfo.isEnsembleLeader ? "roster" : "skip";
  }
  if (!ensembleInfo || !ensembleInfo.isEnsemble || isEagerMode(env)) return "full";
  return ensembleInfo.isEnsembleLeader ? "roster" : "skip";
}

module.exports = {
  MAX_DESCRIPTOR_BYTES,
  PERSONA_ID_RE,
  RESERVED_PERSONA_IDS,
  BUILTIN_PERSONAS,
  OFFICIAL_CORE_IDS,
  CREW_PIPELINE_ORDER,
  CREW_STORE_FILES,
  SUPPORTED_ENSEMBLE_HARNESSES,
  detectHarness,
  getHomeDir,
  resolveCrewConfigDir,
  loadPersonaRegistry,
  getMergedPersonaCatalog,
  getSiblingStoreFiles,
  detectCrewEnsemble,
  formatEnsembleRules,
  isEagerMode,
  shouldDeferSessionStart,
  formatEnsembleRosterIndex,
  matchesPersonaIntent,
  isPersonaHydrated,
  markPersonaHydrated,
  clearPersonaHydrated,
  extractSubagentType,
  decideSubagentInjection,
};
