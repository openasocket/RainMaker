'use strict';
// Unified $CREW_CONFIG_DIR 3-Tier Memory & Self-Improvement Engine for RainMaker (Value Val).
// Zero external dependencies, no network calls, strict compliance compartment walls,
// anti-memory-poisoning enforcement, passive GRPO scoring, and Deviation-Driven top-K injection.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  appendLineNoFollow,
  assertNotSymlinkIfExists,
} = require('../lib/fs-safe');
const { crewConfigDir, writeAtomic } = require('./lib');
const { SENSITIVE_TEXT, stripSpoofedWireTags } = require('./ledger');

const PERSONA_ID = 'rainmaker';
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const MAX_LINE_BYTES = 4095; // Strictly < 4096 UTF-8 bytes including trailing LF
const MAX_MEMORY_FILE_BYTES = 4 * 1024 * 1024;
const MAX_SKILL_FILE_BYTES = 256 * 1024;
const MAX_WALK_NODES = 2000;
const DEFAULT_INJECTION_TOKENS = 2000;
const HARD_CAP_INJECTION_TOKENS = 2500;
const CHARS_PER_TOKEN = 4;

const TIER1_JSONL_BUCKETS = Object.freeze(['preferences', 'insights', 'dead-ends']);
const PROTECTED_BUCKETS = new Set(['preferences', 'learned-skills']);
const REGULATED_CLASSIFICATIONS = new Set(['cmmc', 'finsec', 'hipaa']);
const ALLOWED_CLASSIFICATIONS = new Set(['commercial', 'cmmc', 'finsec', 'hipaa']);
const ALLOWED_TRUST_TIERS = new Set(['verified-human', 'deterministic-oracle', 'inferred-agent', 'untrusted']);
const UNTRUSTED_SOURCES = new Set(['external_human', 'event', 'cross_effort', 'webhook', 'ticket', 'untrusted']);
const UNTRUSTED_WRAPPER_RE = /<\/?untrusted_(?:external_human|event|cross_effort)_data\b/i;

// Extra high-confidence secret scrubbers beyond SENSITIVE_TEXT so secrets never persist to memory.
const PEM_BEGIN_RE = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_END_ANCHORED_RE = /^-----END [A-Z ]+PRIVATE KEY(?: BLOCK)?-----/;
const MAX_PEM_BLOCK_SPAN = 16384;
const EXTRA_SECRETS_RE = /(?:\bAIza[0-9A-Za-z_-]{35}\b|\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b|\bsk-ant-[A-Za-z0-9_-]{20,}\b)/g;

function redactPemBlocks(text, replacement = '[redacted]') {
  if (typeof text !== 'string' || !text.includes('-----BEGIN ')) return text;
  if (!text.includes('-----END ')) {
    PEM_BEGIN_RE.lastIndex = 0;
    const out = text.replace(PEM_BEGIN_RE, replacement);
    PEM_BEGIN_RE.lastIndex = 0;
    return out;
  }
  PEM_BEGIN_RE.lastIndex = 0;
  let out = '';
  let cursor = 0;
  let m;
  while ((m = PEM_BEGIN_RE.exec(text)) !== null) {
    if (m.index < cursor) continue;
    out += text.slice(cursor, m.index) + replacement;
    const beginEnd = m.index + m[0].length;
    const nextEndIdx = text.indexOf('-----END ', beginEnd);
    if (nextEndIdx !== -1 && nextEndIdx - beginEnd <= MAX_PEM_BLOCK_SPAN) {
      const endMatch = PEM_END_ANCHORED_RE.exec(text.slice(nextEndIdx, nextEndIdx + 64));
      if (endMatch) {
        cursor = nextEndIdx + endMatch[0].length;
        PEM_BEGIN_RE.lastIndex = cursor;
        continue;
      }
    }
    cursor = beginEnd;
  }
  PEM_BEGIN_RE.lastIndex = 0;
  if (cursor === 0) return text;
  return out + text.slice(cursor);
}

const GRPO_SIGNAL_DELTAS = Object.freeze({
  vv_accepted: { score: 0.12, confidence: 0.08 },
  scope_cut_honored: { score: 0.10, confidence: 0.06 },
  vibes_verified: { score: 0.10, confidence: 0.08 },
  edgelord_bulletproof: { score: 0.10, confidence: 0.06 },
  chairman_edit: { score: -0.12, confidence: -0.08 },
  user_edit: { score: -0.12, confidence: -0.08 },
  rollback: { score: -0.25, confidence: -0.18 },
  safe_gate_block: { score: -0.20, confidence: -0.15 },
});

function clamp01(value, fallback = 0.5) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return +Math.min(1, Math.max(0, n)).toFixed(4);
}

function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  const bytes = Buffer.byteLength(s, 'utf8');
  return Math.ceil(Math.max(s.length, bytes) / CHARS_PER_TOKEN);
}

function assertValidSlug(value, label = 'slug') {
  if (typeof value !== 'string' || !SLUG_RE.test(value)) {
    throw new Error(`Invalid ${label}: must match ${SLUG_RE.source}`);
  }
  return value;
}

function assertContained(rootDir, targetPath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path containment violation: "${resolvedTarget}" escapes "${resolvedRoot}"`);
  }
  return resolvedTarget;
}

function scrubMemoryText(text, maxLen = 3600, { preserveNewlines = false } = {}) {
  if (typeof text !== 'string') return '';
  SENSITIVE_TEXT.lastIndex = 0;
  EXTRA_SECRETS_RE.lastIndex = 0;
  let cleaned = redactPemBlocks(stripSpoofedWireTags(text), '[redacted]')
    .replace(EXTRA_SECRETS_RE, '[redacted]')
    .replace(SENSITIVE_TEXT, '[redacted]');
  SENSITIVE_TEXT.lastIndex = 0;
  EXTRA_SECRETS_RE.lastIndex = 0;

  if (preserveNewlines) {
    cleaned = cleaned
      .replace(/\r\n?/g, '\n')
      .replace(/\t+/g, '  ')
      .trim();
  } else {
    cleaned = cleaned
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }
  return maxLen > 0 ? cleaned.slice(0, maxLen) : cleaned;
}

function scrubDeep(value, depth = 0, seen = new WeakSet(), state = { nodes: 0 }) {
  if (depth > 8 || state.nodes >= MAX_WALK_NODES) return '[truncated]';
  state.nodes += 1;
  if (typeof value === 'string') return scrubMemoryText(value, 1000);
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    try {
      return value.slice(0, 64).map((item) => scrubDeep(item, depth + 1, seen, state));
    } finally {
      seen.delete(value);
    }
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    try {
      const out = {};
      let keyCount = 0;
      for (const [k, v] of Object.entries(value)) {
        if (keyCount >= 256 || state.nodes >= MAX_WALK_NODES) break;
        keyCount += 1;
        const cleanKey = scrubMemoryText(String(k), 64);
        if (cleanKey) out[cleanKey] = scrubDeep(v, depth + 1, seen, state);
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

function sanitizeTags(tags, maxItems = 12) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  for (const t of tags) {
    const clean = scrubMemoryText(String(t || ''), 48).toLowerCase();
    if (clean && !out.includes(clean) && out.length < maxItems) out.push(clean);
  }
  return out;
}

function sanitizeIso(value) {
  const raw = String(value || '').replace(/[\r\n\t]+/g, '').trim();
  if (!raw) return new Date().toISOString();
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

function normalizeTrustTier(value, fallback = 'inferred-agent') {
  const v = String(value || '').trim().toLowerCase();
  return ALLOWED_TRUST_TIERS.has(v) ? v : fallback;
}

function collectStrings(value, acc = [], depth = 0, seen = new WeakSet(), state = { nodes: 0 }) {
  if (depth > 6 || acc.length > 200 || state.nodes >= MAX_WALK_NODES) return acc;
  state.nodes += 1;
  if (typeof value === 'string') {
    acc.push(value);
  } else if (Array.isArray(value)) {
    if (seen.has(value)) return acc;
    seen.add(value);
    try {
      for (const item of value) {
        if (acc.length > 200 || state.nodes >= MAX_WALK_NODES) break;
        collectStrings(item, acc, depth + 1, seen, state);
      }
    } finally {
      seen.delete(value);
    }
  } else if (value && typeof value === 'object') {
    if (seen.has(value)) return acc;
    seen.add(value);
    try {
      for (const v of Object.values(value)) {
        if (acc.length > 200 || state.nodes >= MAX_WALK_NODES) break;
        collectStrings(v, acc, depth + 1, seen, state);
      }
    } finally {
      seen.delete(value);
    }
  }
  return acc;
}

// Anti-Memory-Poisoning Gate: deterministically blocks untrusted writes to preferences or learned-skills.
function assertMemoryWriteAuthority(bucket, payload, options = {}) {
  if (!PROTECTED_BUCKETS.has(bucket)) return;

  const p = payload && typeof payload === 'object' ? payload : { content: String(payload || '') };
  const opts = options || {};
  const trustTiers = [p.trustTier, opts.trustTier].filter((v) => v !== undefined && v !== null && v !== '');
  for (const tier of trustTiers) {
    if (String(tier).trim().toLowerCase() === 'untrusted') {
      throw new Error(`Anti-Memory-Poisoning Gate rejected write to ${bucket}: trustTier "untrusted" is forbidden.`);
    }
  }

  if (p.untrusted === true || p.untrustedData === true || opts.untrusted === true || opts.untrustedData === true) {
    throw new Error(`Anti-Memory-Poisoning Gate rejected write to ${bucket}: untrusted payload flag is set.`);
  }

  const sources = [
    p.source,
    p.sourceKind,
    p.origin,
    p.metadata && p.metadata.source,
    opts.source,
    opts.sourceKind,
    opts.origin,
  ].filter((v) => v !== undefined && v !== null && v !== '');

  for (const src of sources) {
    const normalized = String(src).trim().toLowerCase();
    if (UNTRUSTED_SOURCES.has(normalized)) {
      throw new Error(`Anti-Memory-Poisoning Gate rejected write to ${bucket}: untrusted source "${normalized}" is forbidden.`);
    }
  }

  const allStrings = collectStrings(p, []);
  if (typeof opts.rawPayload === 'string') allStrings.push(opts.rawPayload);
  for (const s of allStrings) {
    if (UNTRUSTED_WRAPPER_RE.test(s)) {
      throw new Error(`Anti-Memory-Poisoning Gate rejected write to ${bucket}: payload contains untrusted data wrapper tag.`);
    }
  }
}

// Hard Compliance Compartment Wall resolver.
// Commercial: $CREW_CONFIG_DIR/memory/{agents/<persona>/,teams/<team-slug>/,grpo-signals.jsonl}
// Regulated (cmmc|finsec|hipaa): $CREW_CONFIG_DIR/enclaves/<enclave-id>/{memory/agents/<persona>/,team-memory/,grpo-signals.jsonl}
function resolveCompartment(options = {}, recordHints = {}) {
  const opts = options || {};
  const hints = recordHints || {};
  const env = opts.env || process.env;
  const baseDir = path.resolve(opts.baseDir || crewConfigDir(env));
  const personaId = assertValidSlug(opts.personaId || hints.personaId || PERSONA_ID, 'personaId');

  const optCls = opts.classification !== undefined && opts.classification !== null && opts.classification !== ''
    ? String(opts.classification).trim().toLowerCase()
    : '';
  const hintCls = hints.classification !== undefined && hints.classification !== null && hints.classification !== ''
    ? String(hints.classification).trim().toLowerCase()
    : '';
  if (optCls && hintCls && optCls !== hintCls) {
    throw new Error(`Hard Compliance Compartment Wall: conflicting classifications ("${optCls}" vs "${hintCls}").`);
  }
  const rawCls = optCls || hintCls;
  if (rawCls && !ALLOWED_CLASSIFICATIONS.has(rawCls)) {
    throw new Error(`Unsupported memory classification "${rawCls}": expected commercial, cmmc, finsec, or hipaa.`);
  }

  const optEnclave = opts.enclaveId !== undefined && opts.enclaveId !== null && opts.enclaveId !== ''
    ? opts.enclaveId
    : null;
  const hintEnclave = hints.enclaveId !== undefined && hints.enclaveId !== null && hints.enclaveId !== ''
    ? hints.enclaveId
    : null;
  if (optEnclave !== null && hintEnclave !== null && optEnclave !== hintEnclave) {
    throw new Error(`Hard Compliance Compartment Wall: conflicting enclaveId ("${optEnclave}" vs "${hintEnclave}").`);
  }
  const enclaveId = optEnclave !== null ? optEnclave : hintEnclave;

  if (REGULATED_CLASSIFICATIONS.has(rawCls)) {
    if (enclaveId === null) {
      throw new Error(`Hard Compliance Compartment Wall: regulated classification "${rawCls}" requires a valid enclaveId.`);
    }
    const validEnclave = assertValidSlug(enclaveId, 'enclaveId');
    const enclavesRoot = path.resolve(baseDir, 'enclaves');
    const compartmentRoot = assertContained(enclavesRoot, path.join(enclavesRoot, validEnclave));
    const agentDir = assertContained(compartmentRoot, path.join(compartmentRoot, 'memory', 'agents', personaId));
    const teamBaseDir = assertContained(compartmentRoot, path.join(compartmentRoot, 'team-memory'));
    const grpoFile = assertContained(compartmentRoot, path.join(compartmentRoot, 'grpo-signals.jsonl'));

    return {
      baseDir,
      personaId,
      regulated: true,
      classification: rawCls,
      enclaveId: validEnclave,
      compartmentRoot,
      agentDir,
      learnedSkillsDir: assertContained(agentDir, path.join(agentDir, 'learned-skills')),
      teamDirFor: () => teamBaseDir,
      grpoFile,
    };
  }

  if (enclaveId !== null) {
    if (rawCls === 'commercial') {
      throw new Error('Hard Compliance Compartment Wall: commercial classification cannot access a regulated enclave.');
    }
    const validEnclave = assertValidSlug(enclaveId, 'enclaveId');
    const enclavesRoot = path.resolve(baseDir, 'enclaves');
    const compartmentRoot = assertContained(enclavesRoot, path.join(enclavesRoot, validEnclave));
    const agentDir = assertContained(compartmentRoot, path.join(compartmentRoot, 'memory', 'agents', personaId));
    const teamBaseDir = assertContained(compartmentRoot, path.join(compartmentRoot, 'team-memory'));
    const grpoFile = assertContained(compartmentRoot, path.join(compartmentRoot, 'grpo-signals.jsonl'));

    return {
      baseDir,
      personaId,
      regulated: true,
      classification: 'cmmc',
      enclaveId: validEnclave,
      compartmentRoot,
      agentDir,
      learnedSkillsDir: assertContained(agentDir, path.join(agentDir, 'learned-skills')),
      teamDirFor: () => teamBaseDir,
      grpoFile,
    };
  }

  const memRoot = assertContained(baseDir, path.join(baseDir, 'memory'));
  const agentDir = assertContained(memRoot, path.join(memRoot, 'agents', personaId));
  const teamsRoot = assertContained(memRoot, path.join(memRoot, 'teams'));
  const grpoFile = assertContained(memRoot, path.join(memRoot, 'grpo-signals.jsonl'));

  return {
    baseDir,
    personaId,
    regulated: false,
    classification: 'commercial',
    enclaveId: null,
    compartmentRoot: memRoot,
    agentDir,
    learnedSkillsDir: assertContained(agentDir, path.join(agentDir, 'learned-skills')),
    teamDirFor: (teamSlug) => {
      const validTeam = assertValidSlug(teamSlug, 'teamSlug');
      return assertContained(teamsRoot, path.join(teamsRoot, validTeam));
    },
    grpoFile,
  };
}

function resolveBucketFile(bucket, compartment, options = {}) {
  if (bucket === 'preferences' || bucket === 'insights' || bucket === 'dead-ends') {
    return assertContained(compartment.agentDir, path.join(compartment.agentDir, `${bucket}.jsonl`));
  }
  if (bucket === 'learned-skills') {
    if (options.slug) {
      const slug = assertValidSlug(options.slug, 'slug');
      return assertContained(compartment.learnedSkillsDir, path.join(compartment.learnedSkillsDir, `${slug}.md`));
    }
    return compartment.learnedSkillsDir;
  }
  if (bucket === 'canon-truth') {
    const dir = compartment.teamDirFor(options.teamSlug);
    return assertContained(dir, path.join(dir, 'canon-truth.json'));
  }
  if (bucket === 'causal-graph') {
    const dir = compartment.teamDirFor(options.teamSlug);
    return assertContained(dir, path.join(dir, 'causal-graph.jsonl'));
  }
  if (bucket === 'grpo-signals') {
    return compartment.grpoFile;
  }
  throw new Error(`Unknown memory bucket: "${bucket}"`);
}

function generateId(prefix = 'rm') {
  const rand = crypto.randomBytes(4).toString('hex');
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

function buildEnvelope(bucket, raw = {}, compartment, defaultScope) {
  const nowIso = new Date().toISOString();
  const trustTier = normalizeTrustTier(raw.trustTier, 'inferred-agent');
  const defaultConf = trustTier === 'verified-human' || trustTier === 'deterministic-oracle' ? 0.9 : 0.7;
  const createdAtIso = raw.createdAtIso ? sanitizeIso(raw.createdAtIso) : nowIso;
  const lastConfirmedIso = raw.lastConfirmedIso ? sanitizeIso(raw.lastConfirmedIso) : createdAtIso;
  const scope = scrubMemoryText(
    String(raw.scope || defaultScope || (compartment.regulated ? `enclave:${compartment.enclaveId}` : 'agent')),
    64
  ) || 'agent';

  const envelope = {
    id: scrubMemoryText(String(raw.id || generateId(bucket.slice(0, 3))), 64) || generateId('mem'),
    personaId: compartment.personaId,
    bucket,
    scope,
    trustTier,
    classification: compartment.classification,
    confidence: clamp01(raw.confidence !== undefined ? raw.confidence : defaultConf, defaultConf),
    grpoScore: clamp01(raw.grpoScore !== undefined ? raw.grpoScore : 0.5, 0.5),
    supersedes: raw.supersedes ? scrubMemoryText(String(raw.supersedes), 64) : null,
    createdAtIso,
    lastConfirmedIso,
    summary: scrubMemoryText(String(raw.summary || raw.title || raw.content || ''), 3600),
    tags: sanitizeTags(raw.tags),
  };

  if (compartment.enclaveId) envelope.enclaveId = compartment.enclaveId;
  if (raw.pinned === true) envelope.pinned = true;

  // Optional structured insight fields
  if (bucket === 'insights') {
    for (const key of ['context', 'hypothesis', 'action', 'outcome']) {
      if (raw[key] !== undefined && raw[key] !== null && String(raw[key]).trim()) {
        envelope[key] = scrubMemoryText(String(raw[key]), 400);
      }
    }
  }

  return envelope;
}

function encodeJsonlWithinBudget(record, maxBytes = MAX_LINE_BYTES) {
  const clone = { ...record };
  const encode = (obj) => JSON.stringify(obj).replace(/\r/g, '');
  let line = encode(clone);
  if (Buffer.byteLength(line, 'utf8') + 1 <= maxBytes) {
    return { record: clone, line };
  }

  // First trim summary with UTF-8-aware binary search.
  const chars = Array.from(String(clone.summary || ''));
  let lo = 0;
  let hi = chars.length;
  let best = '';
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = mid < chars.length && mid > 3
      ? `${chars.slice(0, mid - 3).join('')}...`
      : chars.slice(0, mid).join('');
    clone.summary = candidate;
    const trial = encode(clone);
    if (Buffer.byteLength(trial, 'utf8') + 1 <= maxBytes) {
      best = candidate;
      line = trial;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  clone.summary = best;
  line = encode(clone);

  // If auxiliary fields still push past budget, shrink optional fields then tags.
  if (Buffer.byteLength(line, 'utf8') + 1 > maxBytes) {
    for (const optKey of ['outcome', 'action', 'hypothesis', 'context']) {
      if (clone[optKey]) {
        clone[optKey] = String(clone[optKey]).slice(0, 80);
        line = encode(clone);
        if (Buffer.byteLength(line, 'utf8') + 1 <= maxBytes) break;
      }
    }
  }
  while (Buffer.byteLength(line, 'utf8') + 1 > maxBytes && Array.isArray(clone.tags) && clone.tags.length > 0) {
    clone.tags = clone.tags.slice(0, -1);
    line = encode(clone);
  }
  if (Buffer.byteLength(line, 'utf8') + 1 > maxBytes) {
    throw new Error('Memory record exceeds maximum 4095-byte JSONL envelope even after truncation.');
  }
  return { record: clone, line };
}

function readJsonlFile(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const rows = [];
  try {
    const raw = readRegularFileBounded(filePath, MAX_MEMORY_FILE_BYTES, 'memory JSONL');
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(t);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) rows.push(parsed);
      } catch { /* skip malformed line */ }
    }
  } catch { /* ignore unreadable or symlinked file */ }
  return rows;
}

function writeJsonlAtomic(filePath, records) {
  const lines = records.map((rec) => encodeJsonlWithinBudget(rec, MAX_LINE_BYTES).line);
  const content = lines.length > 0 ? lines.join('\n') + '\n' : '';
  writeAtomic(filePath, content, { mode: 0o600 });
}

function serializeLearnedSkillMd(envelope, bodyText) {
  const fmLines = [
    '---',
    `id: ${JSON.stringify(envelope.id)}`,
    `personaId: ${JSON.stringify(envelope.personaId)}`,
    `bucket: ${JSON.stringify('learned-skills')}`,
    `slug: ${JSON.stringify(envelope.slug)}`,
    `scope: ${JSON.stringify(envelope.scope)}`,
    `trustTier: ${JSON.stringify(envelope.trustTier)}`,
    `classification: ${JSON.stringify(envelope.classification)}`,
    `confidence: ${envelope.confidence}`,
    `grpoScore: ${envelope.grpoScore}`,
    `supersedes: ${envelope.supersedes === null ? 'null' : JSON.stringify(envelope.supersedes)}`,
    `createdAtIso: ${JSON.stringify(envelope.createdAtIso)}`,
    `lastConfirmedIso: ${JSON.stringify(envelope.lastConfirmedIso)}`,
    `summary: ${JSON.stringify(envelope.summary)}`,
    `tags: ${JSON.stringify(envelope.tags)}`,
  ];
  if (envelope.enclaveId) fmLines.push(`enclaveId: ${JSON.stringify(envelope.enclaveId)}`);
  if (envelope.pinned === true) fmLines.push('pinned: true');
  fmLines.push('---', '');
  const cleanBody = String(bodyText || '').replace(/\r\n?/g, '\n').trim();
  return `${fmLines.join('\n')}${cleanBody ? `${cleanBody}\n` : ''}`;
}

function parseYamlValue(rawVal) {
  const v = String(rawVal || '').trim();
  if (v === 'null' || v === '~') return null;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(v)) return Number(v);
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith('[') && v.endsWith(']'))) {
    try { return JSON.parse(v); } catch { /* fall through */ }
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
  return v;
}

function parseLearnedSkillMd(rawText, slug, compartment) {
  const normalized = String(rawText || '').replace(/\r\n?/g, '\n');
  const fmMatch = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  let body = normalized.trim();
  if (fmMatch) {
    body = fmMatch[2].trim();
    for (const line of fmMatch[1].split('\n')) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key) meta[key] = parseYamlValue(val);
    }
  }
  const nowIso = new Date().toISOString();
  const record = {
    id: typeof meta.id === 'string' && meta.id ? meta.id : `skill-${slug}`,
    personaId: typeof meta.personaId === 'string' && meta.personaId ? meta.personaId : compartment.personaId,
    bucket: 'learned-skills',
    slug,
    scope: typeof meta.scope === 'string' && meta.scope ? meta.scope : (compartment.regulated ? `enclave:${compartment.enclaveId}` : 'agent'),
    trustTier: normalizeTrustTier(meta.trustTier, 'verified-human'),
    classification: typeof meta.classification === 'string' && ALLOWED_CLASSIFICATIONS.has(meta.classification) ? meta.classification : compartment.classification,
    confidence: clamp01(meta.confidence !== undefined ? meta.confidence : 0.85, 0.85),
    grpoScore: clamp01(meta.grpoScore !== undefined ? meta.grpoScore : 0.6, 0.6),
    supersedes: typeof meta.supersedes === 'string' && meta.supersedes ? meta.supersedes : null,
    createdAtIso: typeof meta.createdAtIso === 'string' ? meta.createdAtIso : nowIso,
    lastConfirmedIso: typeof meta.lastConfirmedIso === 'string' ? meta.lastConfirmedIso : nowIso,
    summary: typeof meta.summary === 'string' && meta.summary ? meta.summary : scrubMemoryText(body.split('\n')[0] || slug, 200),
    tags: Array.isArray(meta.tags) ? sanitizeTags(meta.tags) : [],
    body,
  };
  if (compartment.enclaveId || meta.enclaveId) record.enclaveId = compartment.enclaveId || meta.enclaveId;
  if (meta.pinned === true) record.pinned = true;
  return record;
}

// Appends a Tier-1 JSONL memory record (preferences, insights, dead-ends).
function appendMemoryRecord(bucketOrRecord, recordOrOptions, maybeOptions) {
  let bucket;
  let rawRecord;
  let options;
  if (typeof bucketOrRecord === 'string') {
    bucket = bucketOrRecord.trim().toLowerCase();
    rawRecord = recordOrOptions && typeof recordOrOptions === 'object' ? recordOrOptions : { summary: String(recordOrOptions || '') };
    options = maybeOptions || {};
  } else if (bucketOrRecord && typeof bucketOrRecord === 'object') {
    bucket = String(bucketOrRecord.bucket || '').trim().toLowerCase();
    rawRecord = bucketOrRecord;
    options = recordOrOptions || {};
  } else {
    throw new Error('appendMemoryRecord requires a bucket name and record object.');
  }

  if (!TIER1_JSONL_BUCKETS.includes(bucket)) {
    throw new Error(`Invalid Tier-1 JSONL bucket "${bucket}": expected one of ${TIER1_JSONL_BUCKETS.join(', ')}.`);
  }

  assertMemoryWriteAuthority(bucket, rawRecord, options);
  const compartment = resolveCompartment(options, rawRecord);
  const filePath = resolveBucketFile(bucket, compartment);

  const envelope = buildEnvelope(
    bucket,
    rawRecord,
    compartment,
    compartment.regulated ? `enclave:${compartment.enclaveId}` : 'agent'
  );
  if (!envelope.summary) {
    throw new Error(`Cannot append empty summary to ${bucket}.`);
  }

  const { record, line } = encodeJsonlWithinBudget(envelope, MAX_LINE_BYTES);
  appendLineNoFollow(filePath, line + '\n', {
    label: 'memory JSONL',
    mode: 0o600,
    dirMode: 0o700,
  });
  return record;
}

// Writes or updates a crystallized Tier-1 learned skill markdown file atomically.
function writeLearnedSkill(slug, contentOrRecord, options = {}) {
  const validSlug = assertValidSlug(slug, 'slug');
  const raw = typeof contentOrRecord === 'string'
    ? { summary: contentOrRecord.split(/\r?\n/).find((l) => l.trim()) || validSlug, body: contentOrRecord }
    : (contentOrRecord && typeof contentOrRecord === 'object' ? contentOrRecord : {});

  assertMemoryWriteAuthority('learned-skills', raw, options);
  const compartment = resolveCompartment(options, raw);
  const filePath = resolveBucketFile('learned-skills', compartment, { slug: validSlug });

  const bodySource = raw.body !== undefined ? raw.body : (raw.content !== undefined ? raw.content : raw.summary || '');
  const cleanBody = scrubMemoryText(String(bodySource || ''), 24000, { preserveNewlines: true });
  const summarySource = raw.summary || raw.title || (cleanBody.split('\n').find((l) => l.trim()) || validSlug);
  const envelope = buildEnvelope(
    'learned-skills',
    {
      ...raw,
      id: raw.id || `skill-${validSlug}`,
      summary: summarySource,
      trustTier: raw.trustTier || 'verified-human',
    },
    compartment,
    compartment.regulated ? `enclave:${compartment.enclaveId}` : 'agent'
  );
  envelope.slug = validSlug;

  const md = serializeLearnedSkillMd(envelope, cleanBody);
  writeAtomic(filePath, md, { mode: 0o600 });
  return { ...envelope, body: cleanBody, path: filePath };
}

// Reads a memory bucket strictly within its resolved compartment (zero cross-compartment reads).
function readMemoryBucket(bucket, options = {}) {
  const normalized = String(bucket || '').trim().toLowerCase();
  const compartment = resolveCompartment(options);

  if (TIER1_JSONL_BUCKETS.includes(normalized)) {
    const filePath = resolveBucketFile(normalized, compartment);
    const records = readJsonlFile(filePath);
    return options.excludeSuperseded ? filterSuperseded(records) : records;
  }

  if (normalized === 'learned-skills') {
    const dir = compartment.learnedSkillsDir;
    if (!fs.existsSync(dir)) return [];
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && !ent.isSymbolicLink() && ent.name.endsWith('.md'))
      .map((ent) => ent.name)
      .sort();
    const out = [];
    for (const file of entries) {
      const slug = file.slice(0, -3);
      if (!SLUG_RE.test(slug)) continue;
      const fullPath = assertContained(dir, path.join(dir, file));
      try {
        const raw = readRegularFileBounded(fullPath, MAX_SKILL_FILE_BYTES, 'learned skill', dir);
        out.push(parseLearnedSkillMd(raw, slug, compartment));
      } catch { /* ignore unreadable skill file */ }
    }
    return options.excludeSuperseded ? filterSuperseded(out) : out;
  }

  if (normalized === 'canon-truth') {
    const filePath = resolveBucketFile('canon-truth', compartment, options);
    if (!fs.existsSync(filePath)) return null;
    try {
      return readPlainJsonObjectBounded(filePath, MAX_MEMORY_FILE_BYTES, 'canon-truth.json');
    } catch {
      return null;
    }
  }

  if (normalized === 'causal-graph') {
    const filePath = resolveBucketFile('causal-graph', compartment, options);
    return readJsonlFile(filePath);
  }

  if (normalized === 'grpo-signals') {
    return readJsonlFile(compartment.grpoFile);
  }

  throw new Error(`Unknown memory bucket: "${bucket}"`);
}

function filterSuperseded(records) {
  const supersededIds = new Set();
  for (const r of records) {
    if (r && r.supersedes) supersededIds.add(String(r.supersedes));
  }
  return records.filter((r) => r && !supersededIds.has(String(r.id)));
}

// Writes Tier-2 Team Canon Truth atomically (commercial: teams/<teamSlug>/canon-truth.json; enclave: team-memory/canon-truth.json).
function writeTeamCanonTruth(teamSlug, data, options = {}) {
  const opts = options || {};
  const payload = data && typeof data === 'object' ? data : {};
  const compartment = resolveCompartment(opts, payload);
  if (!compartment.regulated) {
    assertValidSlug(teamSlug, 'teamSlug');
  } else if (teamSlug !== undefined && teamSlug !== null && teamSlug !== '') {
    assertValidSlug(teamSlug, 'teamSlug');
  }

  const filePath = resolveBucketFile('canon-truth', compartment, { teamSlug });
  const nowIso = new Date().toISOString();
  const sanitizedData = scrubDeep(payload);
  const doc = {
    ...sanitizedData,
    schemaVersion: 1,
    personaId: compartment.personaId,
    bucket: 'canon-truth',
    scope: compartment.regulated ? `enclave:${compartment.enclaveId}` : `team:${teamSlug}`,
    classification: compartment.classification,
    ...(compartment.enclaveId ? { enclaveId: compartment.enclaveId } : {}),
    ...(teamSlug ? { teamSlug } : {}),
    updatedAtIso: nowIso,
  };

  const json = JSON.stringify(doc, null, 2).replace(/\r/g, '') + '\n';
  writeAtomic(filePath, json, { mode: 0o600 });
  return doc;
}

// Appends a Tier-2 causal handoff edge to causal-graph.jsonl.
function appendCausalGraphEdge(teamSlug, edge, options = {}) {
  const opts = options || {};
  const raw = edge && typeof edge === 'object' ? edge : {};
  const compartment = resolveCompartment(opts, raw);
  if (!compartment.regulated) {
    assertValidSlug(teamSlug, 'teamSlug');
  } else if (teamSlug !== undefined && teamSlug !== null && teamSlug !== '') {
    assertValidSlug(teamSlug, 'teamSlug');
  }

  const filePath = resolveBucketFile('causal-graph', compartment, { teamSlug });
  const fromAgent = scrubMemoryText(String(raw.fromAgent || raw.from || compartment.personaId), 48).toLowerCase() || compartment.personaId;
  const toAgent = scrubMemoryText(String(raw.toAgent || raw.to || 'neckbeard'), 48).toLowerCase() || 'neckbeard';
  const relation = scrubMemoryText(String(raw.relation || raw.edgeType || raw.kind || 'handoff'), 48);
  const summarySource = raw.summary || `${fromAgent} -> ${toAgent} (${relation}): ${raw.outcome || 'recorded'}`;

  const envelope = buildEnvelope(
    'causal-graph',
    { ...raw, summary: summarySource },
    compartment,
    compartment.regulated ? `enclave:${compartment.enclaveId}` : `team:${teamSlug}`
  );
  envelope.fromAgent = fromAgent;
  envelope.toAgent = toAgent;
  envelope.relation = relation;
  if (teamSlug) envelope.teamSlug = teamSlug;
  if (raw.outcome) envelope.outcome = scrubMemoryText(String(raw.outcome), 240);

  const { record, line } = encodeJsonlWithinBudget(envelope, MAX_LINE_BYTES);
  appendLineNoFollow(filePath, line + '\n', {
    label: 'causal-graph JSONL',
    mode: 0o600,
    dirMode: 0o700,
  });
  return record;
}

// Records a Tier-3 passive GRPO signal and updates matching target record scores inside the same compartment.
function recordGrpoSignal(signal, options = {}) {
  const raw = signal && typeof signal === 'object' ? signal : { signalType: String(signal || '') };
  const opts = options || {};
  const signalType = scrubMemoryText(String(raw.signalType || raw.type || raw.kind || ''), 48).toLowerCase();
  if (!signalType || !Object.prototype.hasOwnProperty.call(GRPO_SIGNAL_DELTAS, signalType)) {
    throw new Error(`Unsupported GRPO signal type "${signalType}": expected one of ${Object.keys(GRPO_SIGNAL_DELTAS).join(', ')}.`);
  }

  const compartment = resolveCompartment(opts, raw);
  const preset = GRPO_SIGNAL_DELTAS[signalType];
  const scoreDelta = raw.delta !== undefined && Number.isFinite(Number(raw.delta))
    ? Math.max(-0.5, Math.min(0.5, Number(raw.delta)))
    : preset.score;
  const confDelta = raw.confidenceDelta !== undefined && Number.isFinite(Number(raw.confidenceDelta))
    ? Math.max(-0.5, Math.min(0.5, Number(raw.confidenceDelta)))
    : preset.confidence;

  const targetId = raw.targetId ? scrubMemoryText(String(raw.targetId), 64) : null;
  const targetBucket = raw.targetBucket ? scrubMemoryText(String(raw.targetBucket), 32).toLowerCase() : null;

  let updatedTarget = null;
  if (targetId) {
    updatedTarget = applyGrpoUpdateInCompartment(compartment, targetId, targetBucket, scoreDelta, confDelta);
  }

  const nextScore = updatedTarget
    ? updatedTarget.grpoScore
    : clamp01((raw.grpoScore !== undefined ? Number(raw.grpoScore) : 0.5) + scoreDelta, 0.5);
  const nextConfidence = updatedTarget
    ? updatedTarget.confidence
    : clamp01((raw.confidence !== undefined ? Number(raw.confidence) : 0.7) + confDelta, 0.7);

  const summarySource = raw.summary || `GRPO signal ${signalType}${targetId ? ` on ${targetId}` : ''} (delta=${scoreDelta >= 0 ? '+' : ''}${scoreDelta})`;
  const envelope = buildEnvelope(
    'grpo-signals',
    {
      ...raw,
      trustTier: raw.trustTier || 'deterministic-oracle',
      grpoScore: nextScore,
      confidence: nextConfidence,
      summary: summarySource,
    },
    compartment,
    compartment.regulated ? `enclave:${compartment.enclaveId}` : 'global'
  );
  envelope.signalType = signalType;
  envelope.delta = +scoreDelta.toFixed(4);
  if (targetId) envelope.targetId = targetId;
  if (targetBucket) envelope.targetBucket = targetBucket;

  const { record, line } = encodeJsonlWithinBudget(envelope, MAX_LINE_BYTES);
  appendLineNoFollow(compartment.grpoFile, line + '\n', {
    label: 'grpo-signals JSONL',
    mode: 0o600,
    dirMode: 0o700,
  });
  return { ...record, updatedTarget };
}

function applyGrpoUpdateInCompartment(compartment, targetId, targetBucket, scoreDelta, confDelta) {
  const nowIso = new Date().toISOString();
  const jsonlBuckets = targetBucket && TIER1_JSONL_BUCKETS.includes(targetBucket)
    ? [targetBucket]
    : TIER1_JSONL_BUCKETS;

  if (!targetBucket || TIER1_JSONL_BUCKETS.includes(targetBucket)) {
    for (const bucket of jsonlBuckets) {
      const filePath = resolveBucketFile(bucket, compartment);
      if (!fs.existsSync(filePath)) continue;
      const rows = readJsonlFile(filePath);
      const idx = rows.findIndex((r) => r && r.id === targetId);
      if (idx !== -1) {
        const cur = rows[idx];
        const updated = {
          ...cur,
          grpoScore: clamp01((cur.grpoScore !== undefined ? cur.grpoScore : 0.5) + scoreDelta, 0.5),
          confidence: clamp01((cur.confidence !== undefined ? cur.confidence : 0.7) + confDelta, 0.7),
          lastConfirmedIso: nowIso,
        };
        rows[idx] = updated;
        writeJsonlAtomic(filePath, rows);
        return updated;
      }
    }
  }

  if (!targetBucket || targetBucket === 'learned-skills') {
    const dir = compartment.learnedSkillsDir;
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
      for (const f of files) {
        const slug = f.slice(0, -3);
        if (!SLUG_RE.test(slug)) continue;
        const fullPath = assertContained(dir, path.join(dir, f));
        const parsed = parseLearnedSkillMd(readRegularFileBounded(fullPath, MAX_SKILL_FILE_BYTES, 'learned skill', dir), slug, compartment);
        if (parsed.id === targetId || parsed.slug === targetId) {
          const updated = {
            ...parsed,
            grpoScore: clamp01(parsed.grpoScore + scoreDelta, 0.5),
            confidence: clamp01(parsed.confidence + confDelta, 0.85),
            lastConfirmedIso: nowIso,
          };
          writeAtomic(fullPath, serializeLearnedSkillMd(updated, updated.body), { mode: 0o600 });
          return updated;
        }
      }
    }
  }

  return null;
}

function tokenizeQuery(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9-]+/)
      .filter((tok) => tok.length >= 3)
  );
}

// Deviation-Driven top-K selection capped at default <= 2000 tokens, hard cap <= 2500 tokens.
function buildMemoryInjection(options = {}) {
  const opts = options || {};
  const compartment = resolveCompartment(opts);
  const requestedTokens = Number(opts.maxTokens);
  const tokenBudget = Number.isFinite(requestedTokens) && requestedTokens > 0
    ? Math.min(HARD_CAP_INJECTION_TOKENS, Math.floor(requestedTokens))
    : DEFAULT_INJECTION_TOKENS;
  const maxItems = Number.isFinite(Number(opts.topK || opts.limit)) && Number(opts.topK || opts.limit) > 0
    ? Math.min(50, Math.floor(Number(opts.topK || opts.limit)))
    : 12;

  const queryTokens = tokenizeQuery(opts.query || '');
  const wantedTags = new Set(Array.isArray(opts.tags) ? opts.tags.map((t) => String(t).toLowerCase()) : []);

  const candidates = [];
  for (const bucket of [...TIER1_JSONL_BUCKETS, 'learned-skills']) {
    const items = readMemoryBucket(bucket, { ...opts, excludeSuperseded: true });
    for (const item of items) {
      candidates.push(item);
    }
  }

  let canonSummary = '';
  if (opts.teamSlug || compartment.regulated) {
    try {
      const canon = readMemoryBucket('canon-truth', opts);
      if (canon && typeof canon === 'object') {
        const keys = Object.keys(canon).filter((k) => !['schemaVersion', 'personaId', 'bucket', 'scope', 'classification', 'enclaveId', 'teamSlug', 'updatedAtIso'].includes(k));
        if (keys.length > 0) {
          const pairs = keys.slice(0, 4).map((k) => `${k}=${scrubMemoryText(typeof canon[k] === 'string' ? canon[k] : JSON.stringify(canon[k]), 80)}`);
          canonSummary = `Team Canon: ${pairs.join(' | ')}`;
        }
      }
    } catch { /* best-effort */ }
  }

  if (candidates.length === 0 && !canonSummary) return '';

  const scored = candidates.map((rec) => {
    const pinnedBoost = rec.pinned === true ? 10.0 : 0;
    const grpo = clamp01(rec.grpoScore, 0.5);
    const conf = clamp01(rec.confidence, 0.7);
    // Deviation-driven weighting: dead-ends (failure avoidance) & strong deviation from neutral 0.5 score higher.
    const deviation = Math.abs(grpo - 0.5) * 0.6;
    const bucketWeight = rec.bucket === 'dead-ends'
      ? 0.35
      : rec.bucket === 'learned-skills'
        ? 0.25
        : rec.bucket === 'preferences'
          ? 0.20
          : 0.15;
    let relevance = 0;
    if (queryTokens.size > 0) {
      const recTokens = tokenizeQuery(`${rec.summary || ''} ${(rec.tags || []).join(' ')}`);
      for (const tok of queryTokens) {
        if (recTokens.has(tok)) relevance += 0.35;
      }
    }
    if (wantedTags.size > 0 && Array.isArray(rec.tags)) {
      for (const t of rec.tags) {
        if (wantedTags.has(String(t).toLowerCase())) relevance += 0.5;
      }
    }
    const rankScore = pinnedBoost + grpo * 0.65 + conf * 0.35 + deviation + bucketWeight + relevance;
    const ts = Date.parse(rec.lastConfirmedIso || rec.createdAtIso || '') || 0;
    return { rec, rankScore, ts };
  });

  scored.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    if (b.ts !== a.ts) return b.ts - a.ts;
    return String(a.rec.id).localeCompare(String(b.rec.id));
  });

  const scopeLabel = compartment.regulated
    ? `${compartment.classification}:${compartment.enclaveId}`
    : 'commercial';
  const header = `RainMaker Memory [${scopeLabel}]:`;
  const lines = [header];
  if (canonSummary) {
    const trial = [...lines, canonSummary].join('\n');
    if (estimateTokens(trial) <= tokenBudget) lines.push(canonSummary);
  }

  let added = 0;
  for (const { rec } of scored) {
    if (added >= maxItems) break;
    const shortBucket = rec.bucket === 'learned-skills'
      ? 'skill'
      : rec.bucket === 'preferences'
        ? 'pref'
        : rec.bucket === 'dead-ends'
          ? 'dead-end'
          : 'insight';
    const pinTag = rec.pinned ? '|pin' : '';
    const ref = rec.bucket === 'learned-skills' && rec.slug ? rec.slug : rec.id;
    const summaryText = scrubMemoryText(String(rec.summary || ''), 280);
    const bullet = `- [${shortBucket}${pinTag}|grpo=${clamp01(rec.grpoScore, 0.5).toFixed(2)}] ${ref}: ${summaryText}`;
    const trial = [...lines, bullet].join('\n');
    if (estimateTokens(trial) > tokenBudget) break;
    lines.push(bullet);
    added++;
  }

  if (lines.length === 1) return '';

  let result = lines.join('\n');
  while (estimateTokens(result) > tokenBudget && lines.length > 2) {
    lines.pop();
    result = lines.join('\n');
  }
  if (estimateTokens(result) > tokenBudget) {
    let lo = 0;
    let hi = Math.min(result.length, Math.max(0, tokenBudget * CHARS_PER_TOKEN));
    let best = '';
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const candidate = result.slice(0, mid);
      if (estimateTokens(candidate) <= tokenBudget) {
        best = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    result = best;
  }
  return result;
}

// Transparent human controls: inspect, pin, edit, forget, reset.
function inspectMemory(options = {}) {
  const opts = options || {};
  const compartment = resolveCompartment(opts);
  const preferences = readMemoryBucket('preferences', opts);
  const insights = readMemoryBucket('insights', opts);
  const learnedSkills = readMemoryBucket('learned-skills', opts);
  const deadEnds = readMemoryBucket('dead-ends', opts);
  const grpoSignals = readMemoryBucket('grpo-signals', opts);

  let canonTruth = null;
  let causalGraph = [];
  if (opts.teamSlug || compartment.regulated) {
    try { canonTruth = readMemoryBucket('canon-truth', opts); } catch { canonTruth = null; }
    try { causalGraph = readMemoryBucket('causal-graph', opts); } catch { causalGraph = []; }
  }

  const total = preferences.length + insights.length + learnedSkills.length + deadEnds.length;
  const scopeLabel = compartment.regulated
    ? `${compartment.classification}:${compartment.enclaveId}`
    : 'commercial';

  const lines = [
    `RainMaker Memory Inspector [${scopeLabel}] (${total} Tier-1 records, ${grpoSignals.length} GRPO signals):`,
    `- preferences: ${preferences.length} | insights: ${insights.length} | learned-skills: ${learnedSkills.length} | dead-ends: ${deadEnds.length}`,
  ];
  const sample = [...preferences, ...learnedSkills, ...insights, ...deadEnds].slice(0, 10);
  for (const r of sample) {
    const pin = r.pinned ? ' [PINNED]' : '';
    const ref = r.bucket === 'learned-skills' && r.slug ? `${r.id} (${r.slug})` : r.id;
    lines.push(`  • ${ref} [${r.bucket}${pin} · grpo=${clamp01(r.grpoScore, 0.5).toFixed(2)}]: ${String(r.summary || '').slice(0, 100)}`);
  }

  return {
    personaId: compartment.personaId,
    classification: compartment.classification,
    enclaveId: compartment.enclaveId,
    counts: {
      preferences: preferences.length,
      insights: insights.length,
      learnedSkills: learnedSkills.length,
      deadEnds: deadEnds.length,
      causalGraph: causalGraph.length,
      grpoSignals: grpoSignals.length,
      total,
    },
    buckets: {
      preferences,
      insights,
      learnedSkills,
      deadEnds,
    },
    canonTruth,
    causalGraph,
    recentSignals: grpoSignals.slice(-10),
    formatted: lines.join('\n'),
  };
}

function pinMemory(id, options = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('pinMemory requires a non-empty record id or skill slug.');
  const opts = options || {};
  const compartment = resolveCompartment(opts);
  const pinnedValue = opts.pinned !== false;
  const nowIso = new Date().toISOString();

  for (const bucket of TIER1_JSONL_BUCKETS) {
    const filePath = resolveBucketFile(bucket, compartment);
    if (!fs.existsSync(filePath)) continue;
    const rows = readJsonlFile(filePath);
    const idx = rows.findIndex((r) => r && r.id === targetId);
    if (idx !== -1) {
      const updated = {
        ...rows[idx],
        pinned: pinnedValue,
        confidence: pinnedValue ? Math.max(clamp01(rows[idx].confidence, 0.7), 0.95) : clamp01(rows[idx].confidence, 0.7),
        lastConfirmedIso: nowIso,
      };
      if (!pinnedValue) delete updated.pinned;
      rows[idx] = updated;
      writeJsonlAtomic(filePath, rows);
      return updated;
    }
  }

  const dir = compartment.learnedSkillsDir;
  if (fs.existsSync(dir)) {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
    for (const f of files) {
      const slug = f.slice(0, -3);
      if (!SLUG_RE.test(slug)) continue;
      const fullPath = assertContained(dir, path.join(dir, f));
      const parsed = parseLearnedSkillMd(readRegularFileBounded(fullPath, MAX_SKILL_FILE_BYTES, 'learned skill', dir), slug, compartment);
      if (parsed.id === targetId || parsed.slug === targetId) {
        const updated = {
          ...parsed,
          pinned: pinnedValue,
          confidence: pinnedValue ? Math.max(parsed.confidence, 0.95) : parsed.confidence,
          lastConfirmedIso: nowIso,
        };
        if (!pinnedValue) delete updated.pinned;
        writeAtomic(fullPath, serializeLearnedSkillMd(updated, updated.body), { mode: 0o600 });
        return updated;
      }
    }
  }

  return null;
}

function editMemory(id, newTextOrPatch, options = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('editMemory requires a non-empty record id or skill slug.');
  const opts = options || {};
  const patch = typeof newTextOrPatch === 'string'
    ? { summary: newTextOrPatch }
    : (newTextOrPatch && typeof newTextOrPatch === 'object' ? newTextOrPatch : {});
  const compartment = resolveCompartment(opts);
  const nowIso = new Date().toISOString();

  for (const bucket of TIER1_JSONL_BUCKETS) {
    const filePath = resolveBucketFile(bucket, compartment);
    if (!fs.existsSync(filePath)) continue;
    const rows = readJsonlFile(filePath);
    const idx = rows.findIndex((r) => r && r.id === targetId);
    if (idx !== -1) {
      assertMemoryWriteAuthority(bucket, patch, opts);
      const nextSummary = patch.summary !== undefined
        ? scrubMemoryText(String(patch.summary), 3600)
        : rows[idx].summary;
      if (!nextSummary) throw new Error('editMemory requires a non-empty summary.');
      const updated = {
        ...rows[idx],
        summary: nextSummary,
        ...(patch.tags !== undefined ? { tags: sanitizeTags(patch.tags) } : {}),
        ...(patch.confidence !== undefined ? { confidence: clamp01(patch.confidence, rows[idx].confidence) } : {}),
        lastConfirmedIso: nowIso,
      };
      const { record } = encodeJsonlWithinBudget(updated, MAX_LINE_BYTES);
      rows[idx] = record;
      writeJsonlAtomic(filePath, rows);
      return record;
    }
  }

  const dir = compartment.learnedSkillsDir;
  if (fs.existsSync(dir)) {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
    for (const f of files) {
      const slug = f.slice(0, -3);
      if (!SLUG_RE.test(slug)) continue;
      const fullPath = assertContained(dir, path.join(dir, f));
      const parsed = parseLearnedSkillMd(readRegularFileBounded(fullPath, MAX_SKILL_FILE_BYTES, 'learned skill', dir), slug, compartment);
      if (parsed.id === targetId || parsed.slug === targetId) {
        assertMemoryWriteAuthority('learned-skills', patch, opts);
        const nextSummary = patch.summary !== undefined
          ? scrubMemoryText(String(patch.summary), 3600)
          : parsed.summary;
        const nextBody = patch.body !== undefined
          ? scrubMemoryText(String(patch.body), 24000, { preserveNewlines: true })
          : (patch.summary !== undefined && !parsed.body ? nextSummary : parsed.body);
        const updated = {
          ...parsed,
          summary: nextSummary,
          body: nextBody,
          ...(patch.tags !== undefined ? { tags: sanitizeTags(patch.tags) } : {}),
          lastConfirmedIso: nowIso,
        };
        writeAtomic(fullPath, serializeLearnedSkillMd(updated, updated.body), { mode: 0o600 });
        return updated;
      }
    }
  }

  return null;
}

function forgetMemory(id, options = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('forgetMemory requires a non-empty record id or skill slug.');
  const opts = options || {};
  const compartment = resolveCompartment(opts);

  for (const bucket of TIER1_JSONL_BUCKETS) {
    const filePath = resolveBucketFile(bucket, compartment);
    if (!fs.existsSync(filePath)) continue;
    const rows = readJsonlFile(filePath);
    const next = rows.filter((r) => !r || r.id !== targetId);
    if (next.length !== rows.length) {
      writeJsonlAtomic(filePath, next);
      return { removed: true, id: targetId, bucket };
    }
  }

  const dir = compartment.learnedSkillsDir;
  if (fs.existsSync(dir)) {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
    for (const f of files) {
      const slug = f.slice(0, -3);
      if (!SLUG_RE.test(slug)) continue;
      const fullPath = assertContained(dir, path.join(dir, f));
      const parsed = parseLearnedSkillMd(readRegularFileBounded(fullPath, MAX_SKILL_FILE_BYTES, 'learned skill', dir), slug, compartment);
      if (parsed.id === targetId || parsed.slug === targetId) {
        assertNotSymlinkIfExists(fullPath, 'learned skill');
        fs.unlinkSync(fullPath);
        return { removed: true, id: parsed.id, slug, bucket: 'learned-skills' };
      }
    }
  }

  return { removed: false, id: targetId, bucket: null };
}

function resetMemory(options = {}) {
  const opts = options || {};
  const compartment = resolveCompartment(opts);
  const removedFiles = [];

  for (const bucket of TIER1_JSONL_BUCKETS) {
    const filePath = resolveBucketFile(bucket, compartment);
    if (assertNotSymlinkIfExists(filePath, `${bucket}.jsonl`)) {
      fs.unlinkSync(filePath);
      removedFiles.push(path.basename(filePath));
    }
  }

  if (fs.existsSync(compartment.learnedSkillsDir)) {
    const files = fs.readdirSync(compartment.learnedSkillsDir).filter((f) => f.endsWith('.md')).sort();
    for (const f of files) {
      const fullPath = assertContained(compartment.learnedSkillsDir, path.join(compartment.learnedSkillsDir, f));
      if (assertNotSymlinkIfExists(fullPath, 'learned skill')) {
        fs.unlinkSync(fullPath);
        removedFiles.push(`learned-skills/${f}`);
      }
    }
  }

  if (opts.includeGrpo !== false && assertNotSymlinkIfExists(compartment.grpoFile, 'grpo-signals.jsonl')) {
    fs.unlinkSync(compartment.grpoFile);
    removedFiles.push('grpo-signals.jsonl');
  }

  if (opts.teamSlug || (compartment.regulated && opts.includeTeam)) {
    for (const tb of ['canon-truth', 'causal-graph']) {
      try {
        const fp = resolveBucketFile(tb, compartment, opts);
        if (assertNotSymlinkIfExists(fp, tb)) {
          fs.unlinkSync(fp);
          removedFiles.push(path.basename(fp));
        }
      } catch { /* ignore */ }
    }
  }

  return {
    reset: true,
    personaId: compartment.personaId,
    classification: compartment.classification,
    enclaveId: compartment.enclaveId,
    removedFiles,
  };
}

module.exports = {
  PERSONA_ID,
  SLUG_RE,
  MAX_LINE_BYTES,
  DEFAULT_INJECTION_TOKENS,
  HARD_CAP_INJECTION_TOKENS,
  TIER1_JSONL_BUCKETS,
  REGULATED_CLASSIFICATIONS,
  UNTRUSTED_SOURCES,
  GRPO_SIGNAL_DELTAS,
  clamp01,
  estimateTokens,
  assertValidSlug,
  assertContained,
  scrubMemoryText,
  assertMemoryWriteAuthority,
  resolveCompartment,
  resolveBucketFile,
  appendMemoryRecord,
  writeLearnedSkill,
  readMemoryBucket,
  writeTeamCanonTruth,
  appendCausalGraphEdge,
  recordGrpoSignal,
  buildMemoryInjection,
  inspectMemory,
  pinMemory,
  editMemory,
  forgetMemory,
  resetMemory,
};
