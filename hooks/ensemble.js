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

const MAX_DESCRIPTOR_BYTES = 32768;
const PERSONA_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const RESERVED_PERSONA_IDS = new Set(['crew', 'ai-audit', 'maestro', 'all', 'coordinator']);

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
    entries = fs.readdirSync(personasDir).filter((e) => e.endsWith('.json')).sort();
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
  const claudeRoot = safeEnv.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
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

  let claudeEnabled = null;
  const claudeSettingsPath = path.join(claudeRoot, 'settings.json');
  if (safeExists(claudeSettingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'));
      if (parsed && parsed.enabledPlugins && typeof parsed.enabledPlugins === 'object') {
        claudeEnabled = parsed.enabledPlugins;
      }
    } catch {
      /* ignore malformed settings */
    }
  }

  const grokEntries = safeReadDirLower(grokInstalledDir);
  const copilotInstalledEntries = safeReadDirLower(path.join(copilotRoot, 'installed-plugins'));
  const copilotPluginsEntries = safeReadDirLower(path.join(copilotRoot, 'plugins'));

  for (const id of catalog.peerOrder) {
    if (detected.has(id)) continue;

    // 1. Claude Code (.claude)
    if (claudeEnabled && claudeEnabled[`${id}@${id}`] === true) {
      detected.add(id);
      continue;
    }
    const claudeExplicitlyDisabled = Boolean(
      claudeEnabled && claudeEnabled[`${id}@${id}`] === false
    );
    if (
      !claudeExplicitlyDisabled &&
      (safeExists(path.join(claudeRoot, 'plugins', 'marketplaces', id)) ||
        safeExists(path.join(claudeRoot, 'plugins', 'cache', id)))
    ) {
      detected.add(id);
      continue;
    }

    // 2. OpenAI Codex (.codex)
    if (
      safeExists(path.join(codexRoot, 'plugins', 'cache', id)) ||
      safeExists(path.join(codexRoot, 'plugins', id))
    ) {
      detected.add(id);
      continue;
    }

    // 3. GitHub Copilot CLI (.copilot)
    if (
      safeExists(path.join(copilotRoot, 'plugins', id)) ||
      safeExists(path.join(copilotRoot, 'installed-plugins', id)) ||
      safeExists(path.join(copilotRoot, 'plugins', 'cache', id)) ||
      safeExists(path.join(copilotRoot, 'marketplace-cache', id)) ||
      (copilotInstalledEntries &&
        copilotInstalledEntries.some((e) => e === id || e.startsWith(`${id}@`))) ||
      (copilotPluginsEntries &&
        copilotPluginsEntries.some((e) => e === id || e.startsWith(`${id}@`)))
    ) {
      detected.add(id);
      continue;
    }

    // 4. Grok CLI (.grok/installed-plugins)
    if (grokEntries && grokEntries.some((e) => e === id || e.startsWith(`${id}-`))) {
      detected.add(id);
      continue;
    }

    // 5. Antigravity CLI (.gemini/config/plugins)
    if (safeExists(path.join(agyPluginsDir, id))) {
      detected.add(id);
      continue;
    }

    // 6. Gemini CLI (.gemini/extensions)
    if (safeExists(path.join(geminiExtDir, id))) {
      detected.add(id);
      continue;
    }

    // 7. Pi / Oh My Pi (.pi/agent/extensions & .omp)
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

    // 8. OpenCode / Kilo Code ($XDG_CONFIG_HOME/opencode/plugins & ~/.config/opencode/plugins)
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
    const peers = Array.isArray(ensembleInfo.installedPeers)
      ? ensembleInfo.installedPeers.join(' -> ')
      : '';
    const header =
      `[Crew Universe Ensemble Active: ${peers}]\n` +
      'Multiple Crew Universe personas are active in unison on this harness. Route each task to its owning domain specialist and apply each active persona\'s 3 Gates without stacking competing footers (Governance: HeadHoncho; Build: RainMaker, PropellerHead, NeckBeard, Hipster, EdgeLord; Ship & Run: InfraSmith, UserChamp, RedLine; Growth: StoryTeller, CloutChaser, MeasureUp, DealMaker). Emit only the 3-line footer of the persona owning the primary task domain.\n\n';
    return header + adapted;
  }

  return adapted;
}

module.exports = {
  MAX_DESCRIPTOR_BYTES,
  PERSONA_ID_RE,
  RESERVED_PERSONA_IDS,
  BUILTIN_PERSONAS,
  OFFICIAL_CORE_IDS,
  CREW_PIPELINE_ORDER,
  CREW_STORE_FILES,
  getHomeDir,
  resolveCrewConfigDir,
  loadPersonaRegistry,
  getMergedPersonaCatalog,
  getSiblingStoreFiles,
  detectCrewEnsemble,
  formatEnsembleRules,
};
