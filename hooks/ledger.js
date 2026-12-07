'use strict';
// Single-owner Value Ledger (.rainmaker.json) & Shared Multi-Agent Intake Queue (.rainmaker-inbox.jsonl).
// Implements deterministic ValueScore calculation, Safe-gate P0 promotion, inbox deduplication/triage,
// strict censorship (no secrets, URLs, hostnames, IPs, emails, or absolute local paths),
// 13-Persona Crew Universe peer discovery, and unit-economics ROI aggregation.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');
const { execFileSync } = require('child_process');
const {
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  appendLineNoFollow,
  assertNotSymlinkIfExists,
  isPlainObject,
} = require('../lib/fs-safe');
const { normalizePersona, personaLabel, defaultPersona, configBase, crewConfigDir, writeAtomic } = require('./lib');
const { CREW_PIPELINE_ORDER, CREW_STORE_FILES, getMergedPersonaCatalog } = require('./ensemble');

const CONTEXT_BUDGET = Number(process.env.RAINMAKER_CONTEXT_CHARS || 1200);
const MAX_INBOX_LINE_BYTES = 4095;
const MAX_LEDGER_BYTES = 2 * 1024 * 1024;
const MAX_TELEMETRY_BYTES = 4 * 1024 * 1024;
const MAX_SCAN_NODES = 10000;
const MAX_B64_TOKENS = 2000;
const MAX_B64_TOKEN_LEN = 8192;
const MAX_INCIDENT_FILES = 1000;
const RAINMAKER_FILE = '.rainmaker.json';
const RAINMAKER_INBOX_FILE = '.rainmaker-inbox.jsonl';
const DECISIONS_FILE = 'DECISIONS.md';
const MAX_REVIEW_ROUNDS = 3;
const STUCK_TIMEOUT_MINUTES = 20;

const CREW_PEER_FILES = Object.freeze(
  CREW_PIPELINE_ORDER.reduce((acc, id) => {
    if (id !== 'rainmaker') acc[id] = CREW_STORE_FILES[id];
    return acc;
  }, {})
);

// Strictly censored patterns: HTTP & non-HTTP connection URIs, IPv6 literals, Windows UNC paths
// (raw & JSON-escaped), IPv4, email addresses, internal hostnames, local absolute paths, and API tokens.
const SENSITIVE_TEXT = /(?:(?:https?|wss?|ssh|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^\s"'`<>]+|\[(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:(?:\d{1,3}\.){3}\d{1,3})?(?:%[A-Za-z0-9_.-]+)?\]|::ffff:(?:\d{1,3}\.){3}\d{1,3}\b|(?:(?<=[\s"'(\[,=:])|^)::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})(?:%[A-Za-z0-9_.-]+)?\b|(?<![0-9a-f:])(?=[0-9a-f:]{0,39}[0-9])(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?(?:%[A-Za-z0-9_.-]+)?(?=$|[\s"'`),\]/;])|(?<![0-9a-f:])(?:[0-9a-f]{1,4}:){2,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,4})?(?:%[A-Za-z0-9_.-]+)?(?=$|[\s"'`),\]/;])|(?<![0-9a-f:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?:%[A-Za-z0-9_.-]+)?\b|\\\\\\\\[A-Za-z0-9_.-]+\\\\[A-Za-z0-9_.$-]+(?:\\\\[^\s"'`<>]+)*|\\\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.$-]+(?:\\[^\s"'`<>]+)*|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?<![A-Za-z0-9_.+-])[\w.+-]+@[\w-]+\.[\w.-]+\b|(?<![A-Za-z0-9_-])[\w-]+\.(?:internal|corp|local|lan|amazonaws\.com|rds\.amazonaws\.com|svc\.cluster\.local)\b|\/(?:Users|home|private|var\/folders)\/[^\s"'`<>]+|[A-Za-z]:\\[^\s"'`<>]+|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{20,})\b)/gi;

const SPOOFED_WIRE_TAG = /\[[A-Z]+-[A-Z]+(?:-[A-Z]+)*(?:[\s=][^\[\]]*)?\]/g;

const SAFE_GATE_KINDS = new Set(['redteam-breach', 'security-gate', 'safe-gate', 'trust-breach']);
const SAFE_GATE_KEYWORDS = /\b(?:auth[- ]?bypass|sql[- ]?injection|command[- ]?injection|path[- ]?traversal|secret[- ]?leak|data[- ]?loss|ssrf|rce|xss|trust[- ]?boundary[- ]?breach|privilege[- ]?escalation|symlink[- ]?escape)\b/i;
const FENCED_UNTRUSTED_RE = /<untrusted_(?:external_human|event|cross_effort)_data\b/i;

const BASE64_SECRET_RE = /(?:-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----|\b(?:AKIA|ASIA)(?![A-Z0-9]*EXAMPLE)[A-Z0-9]{16}\b|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b|\bxox[abprs]-[A-Za-z0-9-]{10,}|\b(?:sk|rk)_live_[A-Za-z0-9]{20,}|\bAIza[0-9A-Za-z_-]{35}\b|\bsk-ant-[A-Za-z0-9_-]{20,}|\bsk-[A-Za-z0-9_-]{0,64}T3BlbkFJ[A-Za-z0-9_-]+|\bsk-[A-Za-z0-9_-]{20,}\b|\bnpm_[A-Za-z0-9]{20,}\b)/;
const BASE64_SENSITIVE_PATH_OR_URI_RE = /(?:(?:https?|wss?|ssh|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^\s"'`<>]+|\/(?:Users|home|private|var\/folders)\/[^\s"'`<>]+|[A-Za-z]:\\[^\s"'`<>]+)/i;
const BASE64_TOKEN_REGEXES = [
  /[A-Za-z0-9+/]{16,}={0,2}/g,
  /[A-Za-z0-9_-]{16,}={0,2}/g,
];

// Decodes JSON/JS unicode escapes (\uXXXX, \u{XXXXX}), hex escapes (\xXX), and JSON escaped slashes (\/)
// before sensitive-data scanning so obfuscated local paths or tokens cannot bypass censorship.
function decodeEscapesForScan(raw) {
  let text = String(raw || '');
  for (let pass = 0; pass < 2; pass++) {
    const next = text
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_m, hex) => {
        const cp = parseInt(hex, 16);
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : _m;
      })
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\\//g, '/');
    if (next === text) break;
    text = next;
  }
  return text;
}

function decodeBase64Candidate(token) {
  let clean = String(token || '').trim();
  if (clean.length < 16) return null;
  clean = clean.replace(/-/g, '+').replace(/_/g, '/');
  const rem = clean.length % 4;
  if (rem === 1) return null;
  if (rem > 0) clean += '='.repeat(4 - rem);
  try {
    const buf = Buffer.from(clean, 'base64');
    if (buf.length < 12 || buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

function findBase64Secret(text) {
  const s = String(text || '');
  const seen = new Set();
  let scannedTokens = 0;
  for (const re of BASE64_TOKEN_REGEXES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
      if (scannedTokens >= MAX_B64_TOKENS) break;
      scannedTokens += 1;
      const rawCand = m[0];
      const cand = rawCand.length > MAX_B64_TOKEN_LEN
        ? rawCand.slice(0, MAX_B64_TOKEN_LEN - (MAX_B64_TOKEN_LEN % 4))
        : rawCand;
      if (seen.has(cand)) continue;
      seen.add(cand);
      const decoded = decodeBase64Candidate(cand);
      if (!decoded) continue;
      if (BASE64_SECRET_RE.test(decoded)) {
        re.lastIndex = 0;
        return { kind: 'Base64-encoded secret', token: cand };
      }
      if (!/[\x00-\x08\x0e-\x1f\uFFFD]/.test(decoded) && BASE64_SENSITIVE_PATH_OR_URI_RE.test(decoded)) {
        re.lastIndex = 0;
        return { kind: 'Base64-encoded URL or local path', token: cand };
      }
    }
    re.lastIndex = 0;
    if (scannedTokens >= MAX_B64_TOKENS) break;
  }
  return null;
}

// Scans raw text, unicode/hex-decoded text, and (when valid JSON) every decoded JSON key & string value
// for SENSITIVE_TEXT matches and Base64-encoded secrets/paths/URLs.
function findSensitiveIssue(rawText) {
  const raw = String(rawText || '');
  const candidateSet = new Set();
  const addCandidate = (val) => {
    if (typeof val === 'string' && val.length > 0 && !candidateSet.has(val)) {
      candidateSet.add(val);
    }
  };
  addCandidate(raw);
  const decodedRaw = decodeEscapesForScan(raw);
  if (decodedRaw !== raw) addCandidate(decodedRaw);

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const stack = [parsed];
      let nodesVisited = 0;
      while (stack.length > 0 && nodesVisited < MAX_SCAN_NODES) {
        const cur = stack.pop();
        nodesVisited += 1;
        if (typeof cur === 'string') {
          addCandidate(cur);
          const dec = decodeEscapesForScan(cur);
          if (dec !== cur) addCandidate(dec);
        } else if (Array.isArray(cur)) {
          for (let i = 0; i < cur.length && nodesVisited + stack.length < MAX_SCAN_NODES; i += 1) {
            stack.push(cur[i]);
          }
        } else if (cur && typeof cur === 'object') {
          for (const [k, v] of Object.entries(cur)) {
            if (nodesVisited + stack.length >= MAX_SCAN_NODES) break;
            addCandidate(k);
            const decK = decodeEscapesForScan(k);
            if (decK !== k) addCandidate(decK);
            stack.push(v);
          }
        }
      }
    }
  } catch { /* partial fragment or JSONL */ }

  for (const text of candidateSet) {
    SENSITIVE_TEXT.lastIndex = 0;
    const m = SENSITIVE_TEXT.exec(text);
    SENSITIVE_TEXT.lastIndex = 0;
    if (m) {
      return { kind: 'sensitive', snippet: m[0].slice(0, 24) };
    }
    const b64 = findBase64Secret(text);
    if (b64) {
      return { kind: 'base64', detail: b64.kind };
    }
  }
  return null;
}

// Neutralizes embedded spoofed [A-Z]+-[A-Z]+ wire-header tags (e.g. [RAINMAKER-TASK ...],
// [NECKBEARD-DONE ...], [HEADHONCHO-DECISION ...]) inside untrusted proposal text.
function stripSpoofedWireTags(text) {
  if (typeof text !== 'string') return '';
  let cur = text;
  for (let pass = 0; pass < 5; pass++) {
    const next = cur.replace(SPOOFED_WIRE_TAG, '');
    if (next === cur) break;
    cur = next;
  }
  return cur.replace(/\s{2,}/g, ' ').trim();
}

function sanitizeText(text, maxLen = 200) {
  if (typeof text !== 'string') return '';
  let clean = text;
  const decoded = decodeEscapesForScan(clean);
  if (decoded !== clean) {
    SENSITIVE_TEXT.lastIndex = 0;
    if (SENSITIVE_TEXT.test(decoded)) clean = decoded;
    SENSITIVE_TEXT.lastIndex = 0;
  }
  clean = clean.replace(SENSITIVE_TEXT, '[redacted]');
  let b64;
  let guard = 0;
  while ((b64 = findBase64Secret(clean)) && guard < 10) {
    clean = clean.split(b64.token).join('[redacted]');
    guard++;
  }
  return clean
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeStringList(list, maxItems = 24, maxLen = 180) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const clean = sanitizeText(String(item || ''), maxLen);
    if (clean && !out.includes(clean) && out.length < maxItems) out.push(clean);
  }
  return out;
}

// Parses human patch effort strings such as "15m (12 LOC)", "30m", "2h", "0.5" into numeric hours.
function parseEPatchHours(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return +raw.toFixed(2);
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 0.5;
  const m = /(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\b/.exec(s);
  if (m) {
    const val = Number(m[1]);
    const unit = m[2];
    const hours = unit.startsWith('m') ? val / 60 : val;
    return Math.max(0.1, +hours.toFixed(2));
  }
  const num = Number(s);
  if (Number.isFinite(num) && num > 0) return Math.max(0.1, +num.toFixed(2));
  return 0.5;
}

// Deterministic ValueScore calculator from SPEC.md Section 3.1:
//   - If isSafeGateFailure === true, returns Infinity (P0-MUST-FIX).
//   - Otherwise returns +((userImpact * urgency) / Math.max(0.25, ePatchHours + newBridges * 0.5)).toFixed(2).
function computeValueScore({
  userImpact = 5,
  urgency = 5,
  ePatchHours = 0.5,
  newBridges = 0,
  isSafeGateFailure = false,
} = {}) {
  if (isSafeGateFailure === true) return Infinity;
  const impact = Math.min(10, Math.max(1, Number(userImpact) || 5));
  const urg = Math.min(10, Math.max(1, Number(urgency) || 5));
  const hours = typeof ePatchHours === 'string' ? parseEPatchHours(ePatchHours) : (Number(ePatchHours) || 0.5);
  const bridges = Math.max(0, Number(newBridges) || 0);
  return +((impact * urg) / Math.max(0.25, hours + bridges * 0.5)).toFixed(2);
}

function isSafeGateProposal(proposal = {}) {
  const summary = String(proposal.summary || proposal.title || '');
  if (
    proposal.untrustedData === true ||
    proposal.untrusted === true ||
    String(proposal.kind || '').trim().toLowerCase() === 'cross_effort_sync' ||
    FENCED_UNTRUSTED_RE.test(summary)
  ) {
    return false;
  }
  if (proposal.isSafeGateFailure === true) return true;
  const kind = String(proposal.kind || '').trim().toLowerCase();
  if (SAFE_GATE_KINDS.has(kind)) return true;
  return SAFE_GATE_KEYWORDS.test(summary);
}

function priorityFromScore(score, isSafe = false) {
  if (isSafe || score === Infinity) return 'P0-MUST-FIX';
  if (score >= 40) return 'P1';
  if (score >= 15) return 'P2';
  return 'DEFER';
}

// INV-LLM-07: Slices exceeding max 3 builder<->reviewer rounds or stuck >20 min earn 0 VV
// and must trigger PropellerHead to re-slice smaller instead of burning frontier retries.
function isChurnCapped(item = {}) {
  if (!item || typeof item !== 'object') return false;
  if (item.churnCapped === true) return true;
  const rounds = Number(item.reviewRounds);
  if (Number.isFinite(rounds) && rounds > MAX_REVIEW_ROUNDS) return true;
  const stuckMins = Number(item.stuckMinutes);
  if (Number.isFinite(stuckMins) && stuckMins > STUCK_TIMEOUT_MINUTES) return true;
  const stuckSecs = Number(item.stuckSeconds);
  if (Number.isFinite(stuckSecs) && stuckSecs > STUCK_TIMEOUT_MINUTES * 60) return true;
  return false;
}

function computeVerifiedValue(item = {}) {
  if (!item || typeof item !== 'object') return 0;
  if (item.status !== 'delivered') return 0;
  if (item.verified === false) return 0;
  if (!String(item.acceptanceProof || '').trim()) return 0;
  if (isChurnCapped(item)) return 0;
  const score = Number(item.valueScore);
  return Number.isFinite(score) && score > 0 ? Math.min(9999, +score.toFixed(2)) : 0;
}

function sanitizeBacklogItem(item = {}, index = 0, env = process.env) {
  const isSafe = Boolean(item.isSafeGateFailure || item.priority === 'P0-MUST-FIX' || item.priority === 'P0');
  const userImpact = Math.min(10, Math.max(1, Number(item.userImpact) || (isSafe ? 10 : 7)));
  const urgency = Math.min(10, Math.max(1, Number(item.urgency) || (isSafe ? 10 : 7)));
  const ePatchHours = parseEPatchHours(item.ePatchHours !== undefined ? item.ePatchHours : item.ePatch);
  const newBridges = Math.max(0, Number(item.newBridges) || 0);
  const rawScore = computeValueScore({ userImpact, urgency, ePatchHours, newBridges, isSafeGateFailure: isSafe });
  const valueScore = rawScore === Infinity ? 9999 : rawScore;
  const allowedCrew = getMergedPersonaCatalog(env).peerOrder;
  const assignedTo = Array.isArray(item.assignedTo)
    ? item.assignedTo.map((a) => String(a || '').toLowerCase()).filter((a) => allowedCrew.includes(a))
    : ['propellerhead', 'neckbeard', 'hipster', 'edgelord'];
  const allowedStatus = ['approved', 'in_progress', 'delivered', 'deferred', 'cut', 'pending'];
  const status = allowedStatus.includes(item.status) ? item.status : 'approved';

  const deliveredAtIso = item.deliveredAtIso
    ? sanitizeText(String(item.deliveredAtIso), 40)
    : undefined;
  const reviewRounds = item.reviewRounds !== undefined && Number.isFinite(Number(item.reviewRounds)) && Number(item.reviewRounds) >= 0
    ? Math.floor(Number(item.reviewRounds))
    : undefined;
  const stuckMinutes = item.stuckMinutes !== undefined && Number.isFinite(Number(item.stuckMinutes)) && Number(item.stuckMinutes) >= 0
    ? +Number(item.stuckMinutes).toFixed(2)
    : undefined;

  return {
    id: sanitizeText(String(item.id || `VAL-${String(index + 1).padStart(2, '0')}`), 32),
    title: sanitizeText(String(item.title || item.summary || 'Untitled outcome'), 180),
    userImpact,
    urgency,
    ePatchHours,
    valueScore,
    priority: isSafe ? 'P0-MUST-FIX' : (sanitizeText(String(item.priority || priorityFromScore(rawScore, isSafe)), 24)),
    assignedTo: assignedTo.length ? assignedTo : ['neckbeard'],
    acceptanceProof: sanitizeText(String(item.acceptanceProof || ''), 200),
    status,
    ...(deliveredAtIso ? { deliveredAtIso } : {}),
    ...(reviewRounds !== undefined ? { reviewRounds } : {}),
    ...(stuckMinutes !== undefined ? { stuckMinutes } : {}),
    ...(item.churnCapped === true ? { churnCapped: true } : {}),
  };
}

function sanitizeLedger(cfg = {}, env = process.env) {
  const persona = normalizePersona(cfg.persona) || defaultPersona(env);
  const budgetCapUsd = Math.max(0, +(Number(cfg.budgetCapUsd !== undefined ? cfg.budgetCapUsd : 25.0) || 25.0).toFixed(2));
  const approvedBacklog = Array.isArray(cfg.approvedBacklog)
    ? cfg.approvedBacklog
        .filter((it) => it && typeof it === 'object')
        .slice(0, 50)
        .map((it, idx) => sanitizeBacklogItem(it, idx, env))
    : [];

  return {
    shared: cfg.shared !== false,
    persona,
    northStar: sanitizeText(String(cfg.northStar || ''), 200),
    activeOutcome: sanitizeText(String(cfg.activeOutcome || ''), 200),
    targetSegment: sanitizeText(String(cfg.targetSegment || ''), 160),
    cutline: sanitizeStringList(cfg.cutline, 24, 180),
    budgetCapUsd,
    approvedBacklog,
    valueLearnings: sanitizeStringList(cfg.valueLearnings, 24, 200),
  };
}

// Validates a raw JSON string written to .rainmaker.json by an agent tool call; returns a denial reason if unsafe.
function checkRainmakerJson(rawText, options = {}) {
  const s = String(rawText || '').trim();
  if (!s) return 'empty .rainmaker.json file';
  const issue = findSensitiveIssue(s);
  if (issue) {
    if (issue.kind === 'base64') {
      return `${issue.detail} in .rainmaker.json`;
    }
    return `sensitive value, URL, internal hostname, IP, email, or absolute local path ("${issue.snippet}...") in .rainmaker.json`;
  }
  let parsed;
  try {
    parsed = JSON.parse(s);
  } catch {
    return 'invalid JSON in .rainmaker.json';
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return '.rainmaker.json root must be a JSON object';
  }
  if (options.enforceDeliveryGate && Array.isArray(parsed.approvedBacklog)) {
    for (const item of parsed.approvedBacklog) {
      if (!item || typeof item !== 'object') continue;
      if (item.status === 'delivered') {
        const proof = String(item.acceptanceProof || '').trim();
        if (!proof || item.verified === false) {
          return `cannot mark item "${item.id || item.title || 'unknown'}" as status="delivered" without a non-empty, verified acceptanceProof`;
        }
        if (isChurnCapped(item)) {
          return `INV-LLM-07 churn cap (0 VV): cannot mark item "${item.id || item.title || 'unknown'}" as status="delivered" (> ${MAX_REVIEW_ROUNDS} review rounds or > ${STUCK_TIMEOUT_MINUTES}m stuck); trigger PropellerHead to re-slice smaller`;
        }
      }
    }
  }
  return null;
}

// Validates any Crew store (.rainmaker.json, .rainmaker-inbox.jsonl, sibling .<peer>.json stores).
function checkCrewStoreJson(rawText, fileName = '', options = {}) {
  const base = path.basename(String(fileName || ''));
  if (base === RAINMAKER_FILE) {
    return checkRainmakerJson(rawText, options);
  }
  const s = String(rawText || '').trim();
  if (!s) return 'empty crew store file';
  const issue = findSensitiveIssue(s);
  if (issue) {
    if (issue.kind === 'base64') {
      return `contains a ${issue.detail}`;
    }
    return `contains a URL, internal hostname, IP address, email, secret, or absolute local path ("${issue.snippet}...")`;
  }
  if (base.endsWith('.jsonl')) {
    const lines = s.split('\n').map((l) => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      const lineIssue = findSensitiveIssue(lines[i]);
      if (lineIssue) {
        return lineIssue.kind === 'base64'
          ? `line ${i + 1} contains a ${lineIssue.detail}`
          : `line ${i + 1} contains a URL, internal hostname, IP address, email, secret, or absolute local path ("${lineIssue.snippet}...")`;
      }
      let row;
      try { row = JSON.parse(lines[i]); } catch { return `invalid JSONL on line ${i + 1}`; }
      if (!row || typeof row !== 'object' || Array.isArray(row)) return `line ${i + 1} must be a JSON object`;
    }
    return null;
  }
  let parsed;
  try { parsed = JSON.parse(s); } catch { return 'invalid JSON'; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'root must be a JSON object';
  return null;
}

function localLedgerFile(root = process.cwd(), env = process.env) {
  const base = configBase(env);
  const key = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 16);
  const name = path.basename(path.resolve(root)).replace(/[^\w.-]/g, '_') || 'project';
  return path.join(base, 'rainmaker', 'projects', `${name}-${key}.json`);
}

function sharedLedgerFile(root = process.cwd()) {
  return path.join(root, RAINMAKER_FILE);
}

function setGitExclude(root, excluded) {
  try {
    const excludeFile = path.join(root, '.git', 'info', 'exclude');
    if (!fs.existsSync(path.dirname(excludeFile))) return;
    let current = '';
    try { current = readRegularFileBounded(excludeFile, MAX_LEDGER_BYTES, 'git exclude'); } catch { /* empty */ }
    const lines = current.split('\n').filter((l) => l.trim() !== RAINMAKER_FILE);
    if (excluded) lines.push(RAINMAKER_FILE);
    writeAtomic(excludeFile, lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n', {
      label: 'git exclude',
      mode: 0o644,
      dirMode: 0o755,
    });
  } catch { /* best-effort */ }
}

function readLedger(root = process.cwd(), env = process.env) {
  const localFile = localLedgerFile(root, env);
  const sharedFile = sharedLedgerFile(root);
  try {
    if (fs.existsSync(localFile)) {
      const localCfg = sanitizeLedger(readPlainJsonObjectBounded(localFile, MAX_LEDGER_BYTES, 'local RainMaker ledger'), env);
      if (localCfg.shared === false) return localCfg;
    }
  } catch { /* fall through */ }
  try {
    if (fs.existsSync(sharedFile)) {
      return sanitizeLedger(readPlainJsonObjectBounded(sharedFile, MAX_LEDGER_BYTES, RAINMAKER_FILE), env);
    }
  } catch { /* fall through */ }
  return null;
}

function writeLedger(root = process.cwd(), patch = {}, env = process.env) {
  const existing = readLedger(root, env) || {
    shared: true,
    persona: defaultPersona(env),
    northStar: '',
    activeOutcome: '',
    targetSegment: '',
    cutline: [],
    budgetCapUsd: 25.0,
    approvedBacklog: [],
    valueLearnings: [],
  };

  const merged = sanitizeLedger({
    shared: patch.shared !== undefined ? patch.shared : existing.shared,
    persona: patch.persona !== undefined ? patch.persona : existing.persona,
    northStar: patch.northStar !== undefined ? patch.northStar : existing.northStar,
    activeOutcome: patch.activeOutcome !== undefined ? patch.activeOutcome : existing.activeOutcome,
    targetSegment: patch.targetSegment !== undefined ? patch.targetSegment : existing.targetSegment,
    cutline: patch.cutline !== undefined ? patch.cutline : existing.cutline,
    budgetCapUsd: patch.budgetCapUsd !== undefined ? patch.budgetCapUsd : existing.budgetCapUsd,
    approvedBacklog: patch.approvedBacklog !== undefined ? patch.approvedBacklog : existing.approvedBacklog,
    valueLearnings: patch.valueLearnings !== undefined ? patch.valueLearnings : existing.valueLearnings,
  }, env);

  const localFile = localLedgerFile(root, env);
  const sharedFile = sharedLedgerFile(root);

  if (merged.shared === false) {
    writeAtomic(localFile, JSON.stringify(merged, null, 2) + '\n', { mode: 0o600 });
    try { if (fs.existsSync(sharedFile)) fs.unlinkSync(sharedFile); } catch { /* ignore */ }
    try {
      execFileSync('git', ['rm', '--cached', '-f', RAINMAKER_FILE], { cwd: root, stdio: 'ignore', timeout: 1500 });
    } catch { /* not tracked */ }
    setGitExclude(root, true);
  } else {
    setGitExclude(root, false);
    writeAtomic(sharedFile, JSON.stringify(merged, null, 2) + '\n');
    try { if (fs.existsSync(localFile)) fs.unlinkSync(localFile); } catch { /* ignore */ }
  }
  try { syncTelemetryWorkspace(root, env, merged); } catch { /* best-effort */ }
  return merged;
}

// Reads all proposals from .rainmaker-inbox.jsonl.
function readInbox(root = process.cwd()) {
  const fp = path.join(root, RAINMAKER_INBOX_FILE);
  if (!fs.existsSync(fp)) return [];
  const items = [];
  try {
    const raw = readRegularFileBounded(fp, MAX_TELEMETRY_BYTES, RAINMAKER_INBOX_FILE);
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const parsed = JSON.parse(t);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) items.push(parsed);
      } catch { /* skip malformed line */ }
    }
  } catch { /* ignore */ }
  return items;
}

function truncateToUtf8Budget(record, maxBytes = MAX_INBOX_LINE_BYTES) {
  let encoded = JSON.stringify(record).replace(/\r/g, '');
  if (Buffer.byteLength(encoded, 'utf8') + 1 <= maxBytes) {
    return encoded;
  }
  const chars = Array.from(String(record.summary || ''));
  let lo = 0;
  let hi = chars.length;
  let best = '';
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = mid < chars.length && mid > 3
      ? `${chars.slice(0, mid - 3).join('')}...`
      : chars.slice(0, mid).join('');
    record.summary = candidate;
    const trial = JSON.stringify(record).replace(/\r/g, '');
    if (Buffer.byteLength(trial, 'utf8') + 1 <= maxBytes) {
      best = candidate;
      encoded = trial;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  record.summary = best;
  encoded = JSON.stringify(record).replace(/\r/g, '');
  return encoded;
}

// Appends a strictly censored, LF-only, <4096B JSONL proposal to .rainmaker-inbox.jsonl.
function appendInboxProposal(root = process.cwd(), proposal = {}) {
  const rawSummary = stripSpoofedWireTags(String(proposal.summary || proposal.title || ''));
  const cleanSummary = sanitizeText(rawSummary, 4000);
  if (!cleanSummary) return null;
  const from = sanitizeText(stripSpoofedWireTags(String(proposal.from || 'neckbeard').toLowerCase()), 32);
  const kind = sanitizeText(stripSpoofedWireTags(String(proposal.kind || 'audit-finding')), 32);
  const isUntrusted = kind.toLowerCase() === 'cross_effort_sync'
    || proposal.untrusted === true
    || proposal.untrustedData === true;
  const timestampIso = String(proposal.timestampIso || new Date().toISOString())
    .replace(/[\r\n\t]+/g, '')
    .trim()
    .slice(0, 40) || new Date().toISOString();

  const record = {
    id: sanitizeText(stripSpoofedWireTags(String(proposal.id || `${from.slice(0, 2)}-${Date.now().toString(36)}`)), 32),
    timestampIso,
    from,
    persona: sanitizeText(stripSpoofedWireTags(String(proposal.persona || 'Crew Peer')), 32),
    kind,
    boundary: sanitizeText(stripSpoofedWireTags(String(proposal.boundary || '')), 80),
    ePatch: sanitizeText(stripSpoofedWireTags(String(proposal.ePatch || '15m (10 LOC)')), 48),
    summary: cleanSummary,
    ...(proposal.userImpact !== undefined ? { userImpact: Number(proposal.userImpact) } : {}),
    ...(proposal.urgency !== undefined ? { urgency: Number(proposal.urgency) } : {}),
    ...(proposal.newBridges !== undefined ? { newBridges: Number(proposal.newBridges) } : {}),
    ...(proposal.isSafeGateFailure !== undefined ? { isSafeGateFailure: Boolean(proposal.isSafeGateFailure) } : {}),
    ...(isUntrusted ? { untrustedData: true } : {}),
    status: sanitizeText(stripSpoofedWireTags(String(proposal.status || 'pending')), 24),
  };

  const jsonLine = truncateToUtf8Budget(record, MAX_INBOX_LINE_BYTES);
  const fp = path.join(root, RAINMAKER_INBOX_FILE);
  appendLineNoFollow(fp, jsonLine + '\n', {
    label: RAINMAKER_INBOX_FILE,
    mode: 0o644,
    dirMode: 0o755,
  });
  return record;
}

// Drains, deduplicates by (from, boundary, summary), scores, and ranks pending items in .rainmaker-inbox.jsonl.
// When options.persist === true, promotes P0-MUST-FIX and P1 items into .rainmaker.json approvedBacklog.
function triageInbox(root = process.cwd(), options = {}) {
  const rawItems = readInbox(root);
  const seen = new Set();
  const ranked = [];

  for (const item of rawItems) {
    const status = String(item.status || 'pending').toLowerCase();
    if (status !== 'pending' && status !== 'proposed') continue;
    const from = sanitizeText(stripSpoofedWireTags(String(item.from || 'unknown').toLowerCase()), 32);
    const boundary = sanitizeText(stripSpoofedWireTags(String(item.boundary || '')), 80);
    const summary = sanitizeText(stripSpoofedWireTags(String(item.summary || item.title || '')), 160);
    if (!summary) continue;

    const dedupeKey = `${from}::${boundary}::${summary.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const untrustedData = item.untrustedData === true
      || item.untrusted === true
      || String(item.kind || '').trim().toLowerCase() === 'cross_effort_sync';
    const isSafe = isSafeGateProposal(item);
    const defaultImpact = isSafe ? 10 : (item.kind === 'ux-friction' || item.kind === 'variant-cluster' ? 8 : 7);
    const defaultUrgency = isSafe ? 10 : (item.kind === 'expired-debt' || item.kind === 'boundary-drift' ? 8 : 6);
    const userImpact = item.userImpact !== undefined ? Number(item.userImpact) : defaultImpact;
    const urgency = item.urgency !== undefined ? Number(item.urgency) : defaultUrgency;
    const ePatchHours = parseEPatchHours(item.ePatchHours !== undefined ? item.ePatchHours : item.ePatch);
    const newBridges = Math.max(0, Number(item.newBridges) || 0);

    const valueScore = computeValueScore({
      userImpact,
      urgency,
      ePatchHours,
      newBridges,
      isSafeGateFailure: isSafe,
    });
    const priority = priorityFromScore(valueScore, isSafe);

    ranked.push({
      id: sanitizeText(String(item.id || `VAL-${ranked.length + 1}`), 32),
      from,
      persona: sanitizeText(String(item.persona || from), 32),
      kind: sanitizeText(String(item.kind || 'audit-finding'), 32),
      boundary,
      ePatch: sanitizeText(String(item.ePatch || `${ePatchHours}h`), 48),
      ePatchHours,
      userImpact,
      urgency,
      newBridges,
      isSafeGateFailure: isSafe,
      ...(untrustedData ? { untrustedData: true } : {}),
      valueScore,
      priority,
      summary,
      dedupeKey,
    });
  }

  ranked.sort((a, b) => {
    if (a.valueScore === Infinity && b.valueScore === Infinity) return 0;
    if (a.valueScore === Infinity) return -1;
    if (b.valueScore === Infinity) return 1;
    return b.valueScore - a.valueScore;
  });

  const promoteThreshold = options.promoteThreshold !== undefined ? Number(options.promoteThreshold) : 40;
  const promoted = ranked.filter((r) => r.valueScore === Infinity || r.valueScore >= promoteThreshold);
  const deferred = ranked.filter((r) => r.valueScore !== Infinity && r.valueScore < promoteThreshold);

  let ledger = readLedger(root, options.env);
  if (options.persist) {
    const current = ledger || {
      shared: true,
      persona: defaultPersona(options.env || process.env),
      northStar: '',
      activeOutcome: '',
      targetSegment: '',
      cutline: [],
      budgetCapUsd: 25.0,
      approvedBacklog: [],
      valueLearnings: [],
    };
    const existingIds = new Set((current.approvedBacklog || []).map((b) => b.id));
    const existingTitles = new Set((current.approvedBacklog || []).map((b) => b.title.toLowerCase()));
    const nextBacklog = [...(current.approvedBacklog || [])];

    for (const p of promoted) {
      if (existingIds.has(p.id) || existingTitles.has(p.summary.toLowerCase())) continue;
      nextBacklog.push({
        id: p.id,
        title: p.summary,
        userImpact: p.userImpact,
        urgency: p.urgency,
        ePatchHours: p.ePatchHours,
        valueScore: p.valueScore === Infinity ? 9999 : p.valueScore,
        priority: p.priority,
        assignedTo: p.isSafeGateFailure ? ['neckbeard', 'edgelord'] : ['propellerhead', 'neckbeard', 'hipster', 'edgelord'],
        acceptanceProof: p.boundary ? `Regression test on ${p.boundary} + npm test passing` : 'Unit test + live verification passing',
        status: 'approved',
      });
    }
    ledger = writeLedger(root, { approvedBacklog: nextBacklog }, options.env);

    // Update statuses in .rainmaker-inbox.jsonl for promoted items atomically
    const promotedKeys = new Set(promoted.map((p) => p.dedupeKey));
    const inboxFile = path.join(root, RAINMAKER_INBOX_FILE);
    if (fs.existsSync(inboxFile) && rawItems.length > 0) {
      const updatedLines = rawItems.map((item) => {
        const key = `${sanitizeText(stripSpoofedWireTags(String(item.from || 'unknown').toLowerCase()), 32)}::${sanitizeText(stripSpoofedWireTags(String(item.boundary || '')), 80)}::${sanitizeText(stripSpoofedWireTags(String(item.summary || item.title || '')), 160).toLowerCase()}`;
        const nextStatus = promotedKeys.has(key) ? 'approved' : (item.status || 'pending');
        return JSON.stringify({ ...item, status: nextStatus }).replace(/\r/g, '');
      });
      writeAtomic(inboxFile, updatedLines.join('\n') + '\n');
    }
  }

  return { ranked, promoted, deferred, ledger };
}

// Reads sibling 13-Persona Crew Universe stores (.headhoncho.json, .propellerhead.json, .neckbeard.json, etc.).
function readCrewPeerStores(root = process.cwd()) {
  const peers = {};
  for (const [key, relFile] of Object.entries(CREW_PEER_FILES)) {
    const fp = path.join(root, relFile);
    if (!fs.existsSync(fp)) continue;
    try {
      const parsed = readPlainJsonObjectBounded(fp, MAX_LEDGER_BYTES, relFile);
      peers[key] = parsed;
    } catch { /* ignore malformed or symlinked peer store */ }
  }
  const inboxItems = readInbox(root);
  const inboxPending = inboxItems.filter((i) => !i.status || i.status === 'pending' || i.status === 'proposed').length;
  return { peers, inboxPending, inboxTotal: inboxItems.length };
}

function formatCrewContext(root = process.cwd()) {
  const { peers } = readCrewPeerStores(root);
  const parts = [];
  if (peers.headhoncho) {
    const hh = peers.headhoncho;
    const mode = sanitizeText(String(hh.mode || hh.posture || 'chief-of-staff'), 24);
    const decisions = Array.isArray(hh.decisions) ? hh.decisions.length : (Number(hh.decisionCount) || 0);
    parts.push(`HeadHoncho(Mike): mode=${mode} (${decisions} decisions)`);
  }
  if (peers.neckbeard) {
    const nb = peers.neckbeard;
    const load = sanitizeText(String(nb.load || 'unset'), 45);
    const bridges = nb.architecture && typeof nb.architecture.bridgeCount === 'number' ? ` (${nb.architecture.bridgeCount} bridges)` : '';
    parts.push(`NeckBeard(Larry): load=${load}${bridges}`);
  }
  if (peers.propellerhead) {
    const ph = peers.propellerhead;
    const inv = sanitizeText(String(
      (Array.isArray(ph.invariants) && ph.invariants[0] && (ph.invariants[0].rule || ph.invariants[0])) ||
      ph.activeInvariant ||
      ph.activeSlice ||
      'armed'
    ), 55);
    parts.push(`PropellerHead(Danny): ${inv}`);
  }
  if (peers.hipster) {
    const hp = peers.hipster;
    const ux = sanitizeText(String(hp.glassStatus || hp.activeFlow || 'armed'), 45);
    parts.push(`Hipster(Sammy): ${ux}`);
  }
  if (peers.edgelord) {
    const el = peers.edgelord;
    const rawOpen = el.openFaults ?? el.openBreaches ?? (Array.isArray(el.faults) ? el.faults.length : (Array.isArray(el.breaches) ? el.breaches.length : 0));
    const breaches = Number(rawOpen) || 0;
    parts.push(`EdgeLord(Ronnie): ${breaches} open breach(es)`);
  }
  if (peers.infrasmith) {
    const is = peers.infrasmith;
    const status = is.rollbackReady === false
      ? 'rollback=NO'
      : (is.rollbackReady === true ? 'rollback=OK' : sanitizeText(String(is.status || is.deployStatus || 'armed'), 24));
    parts.push(`InfraSmith(Zack): ${status}`);
  }
  if (peers.storyteller) {
    const st = peers.storyteller;
    const status = sanitizeText(String(st.status || st.activeCampaign || st.positioning || 'armed'), 28);
    parts.push(`StoryTeller(Nate): ${status}`);
  }
  if (peers.cloutchaser) {
    const cc = peers.cloutchaser;
    const status = cc.safeToPublish === false
      ? 'publish=HOLD'
      : sanitizeText(String(cc.status || cc.activeCampaign || (cc.safeToPublish === true ? 'publish=OK' : 'armed')), 28);
    parts.push(`CloutChaser(Vic): ${status}`);
  }
  if (peers.userchamp) {
    const uc = peers.userchamp;
    const status = uc.reproVerified === true
      ? 'repro=YES'
      : sanitizeText(String(uc.status || uc.activeQueue || 'armed'), 28);
    parts.push(`UserChamp(Ray): ${status}`);
  }
  if (peers.redline) {
    const rl = peers.redline;
    const status = sanitizeText(String(rl.policyStatus || rl.status || 'armed'), 24);
    parts.push(`RedLine(Jules): policy=${status}`);
  }
  if (peers.measureup) {
    const mu = peers.measureup;
    const status = sanitizeText(String(mu.marginStatus || mu.status || 'armed'), 24);
    parts.push(`MeasureUp(Dave): margin=${status}`);
  }
  if (peers.dealmaker) {
    const dm = peers.dealmaker;
    const status = sanitizeText(String(dm.pipelineStatus || dm.status || dm.activeCampaign || 'armed'), 28);
    parts.push(`DealMaker(Quinn): ${status}`);
  }
  return parts.length > 0 ? `Crew Peers [active] ${parts.join(' | ')}` : '';
}

function formatLedgerContext(root = process.cwd(), env = process.env, options = {}) {
  const cfg = readLedger(root, env);
  const { inboxPending } = readCrewPeerStores(root);
  const lines = [];

  if (cfg) {
    const mode = cfg.shared === false ? 'local' : '.rainmaker.json, shared';
    const pName = personaLabel(cfg.persona);
    lines.push(`RainMaker Ledger (${mode} · ${pName} · cap: $${cfg.budgetCapUsd.toFixed(2)}):`);
    if (cfg.northStar) lines.push(`North Star: ${cfg.northStar}`);
    if (cfg.activeOutcome) lines.push(`Active Outcome: ${cfg.activeOutcome}`);
    if (Array.isArray(cfg.cutline) && cfg.cutline.length > 0) {
      lines.push(`Cutline [Do NOT Build]: ${cfg.cutline.slice(0, 4).join(' | ')}`);
    }
    if (Array.isArray(cfg.approvedBacklog) && cfg.approvedBacklog.length > 0) {
      const top = cfg.approvedBacklog
        .slice(0, 3)
        .map((b) => `${b.id}[${b.priority || 'P1'}·score=${b.valueScore}·${b.status}]: ${b.title.slice(0, 60)}`)
        .join(' | ');
      lines.push(`Backlog (${cfg.approvedBacklog.length}): ${top}`);
    }
  } else {
    lines.push('RainMaker Ledger: uninitialized (set active outcome with /rainmaker outcome <value> or /rainmaker cutline <item>)');
  }

  if (inboxPending > 0) {
    lines.push(`Shared Crew Inbox (.rainmaker-inbox.jsonl): ${inboxPending} pending proposal(s) awaiting /rainmaker-triage`);
  }

  if (options.includeCrewPeers !== false) {
    const crewLine = formatCrewContext(root);
    if (crewLine) lines.push(crewLine);
  }

  return lines.join('\n').slice(0, CONTEXT_BUDGET);
}

// Emits the canonical [RAINMAKER-TASK] wire assignment envelope defined in CREW_PROTOCOL.md Section 4.1.
function formatTaskEnvelope(task = {}) {
  const id = sanitizeText(String(task.id || 'VAL-01'), 32);
  const priority = sanitizeText(String(task.priority || 'P1'), 16);
  const budget = typeof task.budgetUsd === 'number' ? `$${task.budgetUsd.toFixed(2)}` : sanitizeText(String(task.budget || '$2.00'), 16);
  const assign = Array.isArray(task.assignedTo) && task.assignedTo.length
    ? task.assignedTo.join(',')
    : 'propellerhead,neckbeard,hipster,edgelord';
  const outcome = sanitizeText(String(task.outcome || task.title || task.activeOutcome || ''), 200);
  const cutline = Array.isArray(task.cutline)
    ? task.cutline.map((c) => sanitizeText(String(c), 120)).join('; ')
    : sanitizeText(String(task.cutline || 'Zero unrequested flags, dependencies, or out-of-scope files'), 200);
  const proof = sanitizeText(String(task.acceptanceProof || 'Unit test + live verification passing'), 200);

  return [
    `[RAINMAKER-TASK id=${id} priority=${priority} budget=${budget} assign=${assign}]`,
    `Outcome: ${outcome}`,
    `Cutline (Do NOT Build): ${cutline}`,
    `Acceptance Proof: ${proof}`,
    `Churn Cap (INV-LLM-07): max ${MAX_REVIEW_ROUNDS} review rounds · ${STUCK_TIMEOUT_MINUTES}m stuck watchdog -> 0 VV & PropellerHead re-slice`,
    '',
    `Value targeted: ${outcome}`,
    `Scope cut: ${cutline}`,
    `Acceptance proof: ${proof}`,
  ].join('\n');
}

// Appends a single reversible, strictly censored, LF-only 1-line thin-brief decision to DECISIONS.md:
//   YYYY-MM-DD | rainmaker | <call> | <why> | revert: <how>
function appendDecisionLog(root = process.cwd(), opts = {}) {
  const cleanPart = (val, maxLen) => sanitizeText(stripSpoofedWireTags(String(val || '')), maxLen).replace(/\|/g, '/').trim();
  const call = cleanPart(opts.call || opts.decision, 160);
  const why = cleanPart(opts.why || opts.reason, 180);
  const revert = cleanPart(opts.revert || opts.revertHow, 160);
  if (!call || !why || !revert) {
    throw new Error('appendDecisionLog requires non-empty call, why, and revert fields.');
  }
  const rawDate = String(opts.dateIso || new Date().toISOString().slice(0, 10)).trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
  const line = `${date} | rainmaker | ${call} | ${why} | revert: ${revert}`;

  const fp = path.join(root, DECISIONS_FILE);
  let prefix = '';
  try {
    if (fs.existsSync(fp)) {
      const existing = readRegularFileBounded(fp, MAX_LEDGER_BYTES, DECISIONS_FILE);
      if (existing.length > 0 && !existing.endsWith('\n')) prefix = '\n';
    }
  } catch { /* best-effort */ }
  appendLineNoFollow(fp, `${prefix}${line}\n`, {
    label: DECISIONS_FILE,
    mode: 0o644,
    dirMode: 0o755,
  });
  return { filePath: fp, line, date, persona: 'rainmaker', call, why, revert };
}

function readDecisionLogSummary(root = process.cwd()) {
  const fp = path.join(root, DECISIONS_FILE);
  if (!fs.existsSync(fp)) return { total: 0, rainmaker: 0 };
  let total = 0;
  let rainmaker = 0;
  try {
    for (const raw of readRegularFileBounded(fp, MAX_LEDGER_BYTES, DECISIONS_FILE).split('\n')) {
      const m = /^\d{4}-\d{2}-\d{2}\s*\|\s*([a-z0-9-]+)\s*\|/i.exec(raw.trim());
      if (!m) continue;
      total++;
      if (m[1].toLowerCase() === 'rainmaker') rainmaker++;
    }
  } catch { /* ignore */ }
  return { total, rainmaker };
}

function readLocalRoutingSummary(env = process.env) {
  const fp = path.join(crewConfigDir(env), 'studio-setup.json');
  if (!fs.existsSync(fp)) {
    return { configured: false, localControlPlane: false, workerPreset: 'unset', crossFamilyReview: false };
  }
  try {
    const parsed = readPlainJsonObjectBounded(fp, MAX_LEDGER_BYTES, 'studio-setup.json');
    const routing = parsed.routing && isPlainObject(parsed.routing) ? parsed.routing : {};
    const cp = routing.controlPlane && isPlainObject(routing.controlPlane) ? routing.controlPlane : {};
    return {
      configured: true,
      localControlPlane: cp.kind === 'local-llm',
      workerPreset: sanitizeText(String(routing.workerPreset || 'unset'), 32) || 'unset',
      crossFamilyReview: routing.crossFamilyReview === true,
    };
  } catch {
    return { configured: false, localControlPlane: false, workerPreset: 'unset', crossFamilyReview: false };
  }
}

// Emits the canonical [CREW-PUSHBACK] escalation envelope defined in CREW_PROTOCOL.md Section 4.2.
function formatPushbackEnvelope(opts = {}) {
  const allowedSeverities = ['critical', 'strategic', 'hard-block'];
  const id = sanitizeText(stripSpoofedWireTags(String(opts.id || 'PB-01')), 32).replace(/[\s\]]+/g, '-') || 'PB-01';
  const from = sanitizeText(stripSpoofedWireTags(String(opts.from || 'rainmaker')), 32).toLowerCase().replace(/[\s\]]+/g, '') || 'rainmaker';
  const rawSeverity = String(opts.severity || 'strategic').trim().toLowerCase();
  const severity = allowedSeverities.includes(rawSeverity) ? rawSeverity : 'strategic';
  const vs = opts.vs ? sanitizeText(stripSpoofedWireTags(String(opts.vs)), 32).toLowerCase().replace(/[\s\]]+/g, '') : '';
  const conflict = sanitizeText(stripSpoofedWireTags(String(opts.conflict || opts.summary || opts.reason || 'Scope or gate conflict')), 240);
  const evidence = sanitizeText(stripSpoofedWireTags(String(opts.evidence || opts.proof || 'See ledger and verification checks')), 240);
  const recommendation = sanitizeText(stripSpoofedWireTags(String(opts.recommendation || opts.action || 'Resolve gate conflict or escalate to HeadHoncho')), 240);

  const header = `[CREW-PUSHBACK id=${id} from=${from} severity=${severity}${vs ? ` vs=${vs}` : ''}]`;
  return [
    header,
    `Conflict: ${conflict}`,
    `Evidence: ${evidence}`,
    `Recommendation: ${recommendation}`,
  ].join('\n');
}

// Emits the canonical [CREW-SYNC] cross-team universe broadcast defined in CREW_PROTOCOL.md Section 4.3.
function formatCrewSyncEnvelope(opts = {}) {
  const id = sanitizeText(stripSpoofedWireTags(String(opts.id || 'SYNC-01')), 32).replace(/[\s\]]+/g, '-') || 'SYNC-01';
  const from = sanitizeText(stripSpoofedWireTags(String(opts.from || 'rainmaker')), 32).toLowerCase().replace(/[\s\]]+/g, '') || 'rainmaker';
  const rawTo = Array.isArray(opts.to)
    ? opts.to.map((p) => sanitizeText(stripSpoofedWireTags(String(p || '')), 32).toLowerCase().replace(/[\s\],]+/g, '')).filter(Boolean).join(',')
    : sanitizeText(stripSpoofedWireTags(String(opts.to || 'headhoncho,propellerhead,neckbeard')), 160).toLowerCase().replace(/[\s\]]+/g, '');
  const to = rawTo || 'headhoncho,propellerhead,neckbeard';
  const kind = sanitizeText(stripSpoofedWireTags(String(opts.kind || 'cutline')), 32).toLowerCase().replace(/[\s\]]+/g, '-') || 'cutline';
  const vvNum = Number(opts.vv);
  const vv = Number.isFinite(vvNum) ? vvNum.toFixed(1) : '0.0';
  const topic = sanitizeText(stripSpoofedWireTags(String(opts.topic || opts.title || opts.summary || 'Universe sync update')), 200);
  const impact = sanitizeText(stripSpoofedWireTags(String(opts.impact || 'Aligned active outcome, scope cutline, and Verified Value metrics')), 240);
  const action = sanitizeText(stripSpoofedWireTags(String(opts.action || 'Verify peer alignment and run test suite')), 240);

  return [
    `[CREW-SYNC id=${id} from=${from} to=${to} kind=${kind} vv=${vv}]`,
    `Topic: ${topic}`,
    `Impact: ${impact}`,
    `Action: ${action}`,
  ].join('\n');
}

// Counts open VIBES TRACE incident records under .ai-audit/incidents/.
function countVibesIncidents(root = process.cwd()) {
  const dir = path.join(root, '.ai-audit', 'incidents');
  try {
    const dirStat = assertNotSymlinkIfExists(dir, 'incidents dir');
    if (!dirStat || !dirStat.isDirectory()) return 0;
  } catch {
    return 0;
  }
  const closedStatuses = new Set(['resolved', 'closed', 'dismissed', 'remediated', 'fixed']);
  const isOpenRecord = (obj) => {
    if (!obj || typeof obj !== 'object') return false;
    const st = String(obj.status || obj.state || 'open').trim().toLowerCase();
    return !closedStatuses.has(st);
  };
  let count = 0;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, MAX_INCIDENT_FILES);
    for (const ent of entries) {
      if (!ent.isFile() || ent.isSymbolicLink() || ent.name.startsWith('.') || ent.name.endsWith('.tmp')) continue;
      const fp = path.join(dir, ent.name);
      if (ent.name.endsWith('.jsonl')) {
        try {
          for (const line of readRegularFileBounded(fp, MAX_TELEMETRY_BYTES, 'incident JSONL').split('\n')) {
            const t = line.trim();
            if (!t.startsWith('{')) continue;
            try {
              if (isOpenRecord(JSON.parse(t))) count++;
            } catch { /* ignore malformed line */ }
          }
        } catch { /* ignore */ }
      } else if (ent.name.endsWith('.json')) {
        try {
          const parsed = JSON.parse(readRegularFileBounded(fp, MAX_TELEMETRY_BYTES, 'incident JSON'));
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (isOpenRecord(item)) count++;
            }
          } else if (isOpenRecord(parsed)) {
            count++;
          }
        } catch {
          count++;
        }
      } else {
        try {
          const st = assertNotSymlinkIfExists(fp, 'incident file');
          if (st && st.isFile()) count++;
        } catch { /* ignore symlinked entry */ }
      }
    }
  } catch { /* ignore */ }
  return count;
}

// Aggregates unit-economics ROI across .rainmaker.json, DECISIONS.md, .ai-audit/ VIBES provenance,
// $CREW_CONFIG_DIR/studio-setup.json routing posture, and ~/.config/{neckbeard,rainmaker}/telemetry/sessions.jsonl.
function computeRoiSummary(root = process.cwd(), env = process.env, preloadedLedger = null) {
  const ledger = preloadedLedger || readLedger(root, env) || sanitizeLedger({}, env);
  let vibesTokens = 0;
  let vibesCostUsd = 0;
  let vibesLinesAdded = 0;
  let vibesLinesRemoved = 0;
  let vibesVerified = 0;
  let localControlPlaneTokens = 0;
  let harnessTokensSaved = 0;
  const tierTokens = {
    leadSpec: 0,
    buildCode: 0,
    docsCopy: 0,
    opsChecksAndTriage: 0,
  };

  const recordTierTokens = (tierRaw, count) => {
    const n = Number(count) || 0;
    if (n <= 0) return;
    const key = String(tierRaw || '').trim();
    if (Object.prototype.hasOwnProperty.call(tierTokens, key)) {
      tierTokens[key] += n;
    }
  };

  const annFile = path.join(root, '.ai-audit', 'annotations.jsonl');
  if (fs.existsSync(annFile)) {
    try {
      for (const line of readRegularFileBounded(annFile, MAX_TELEMETRY_BYTES, 'VIBES annotations').split('\n')) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        try {
          const row = JSON.parse(t);
          const rowTokens = Number(row.tokens_total) || 0;
          const rowCost = Number(row.cost_usd) || 0;
          vibesTokens += rowTokens;
          vibesCostUsd += rowCost;
          vibesLinesAdded += Number(row.lines_added) || 0;
          vibesLinesRemoved += Number(row.lines_removed) || 0;
          if (row.verified) vibesVerified++;
          const explicitLocal = Number(row.local_tokens || row.localTokensUsed || row.control_plane_tokens) || 0;
          const rowTier = row.task_tier || row.taskTier || row.tier || '';
          if (explicitLocal > 0) {
            localControlPlaneTokens += explicitLocal;
          } else if ((row.is_local === true || rowTier === 'opsChecksAndTriage') && rowCost === 0 && rowTokens > 0) {
            localControlPlaneTokens += rowTokens;
          }
          harnessTokensSaved += Number(row.estimated_harness_tokens_saved || row.estimatedHarnessTokensSaved || row.harness_tokens_saved) || 0;
          recordTierTokens(rowTier, explicitLocal > 0 && rowTier === 'opsChecksAndTriage' ? explicitLocal : rowTokens);
        } catch {}
      }
    } catch {}
  }

  const vibesIncidents = countVibesIncidents(root);

  let telemetrySessions = 0;
  let telemetryCostUsd = 0;
  let telemetryCacheSavingsUsd = 0;
  let telemetryAgentHours = 0;
  const projectBase = path.basename(path.resolve(root));

  for (const ns of ['rainmaker', 'neckbeard']) {
    const sessFile = path.join(configBase(env), ns, 'telemetry', 'sessions.jsonl');
    if (!fs.existsSync(sessFile)) continue;
    try {
      for (const line of readRegularFileBounded(sessFile, MAX_TELEMETRY_BYTES, 'telemetry sessions').split('\n')) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        try {
          const row = JSON.parse(t);
          if (row.project && row.project !== projectBase) continue;
          telemetrySessions++;
          telemetryCostUsd += Number(row.costUsd || row.cost_usd) || 0;
          telemetryCacheSavingsUsd += Number(row.cacheSavingsUsd || row.cache_savings_usd) || 0;
          telemetryAgentHours += (Number(row.durationSec || row.agentSeconds) || 0) / 3600;
          localControlPlaneTokens += Number(row.localTokensUsed || row.local_tokens || row.controlPlaneTokens) || 0;
          harnessTokensSaved += Number(row.estimatedHarnessTokensSaved || row.harnessTokensSaved || row.estimated_harness_tokens_saved) || 0;
          if (row.tierTokens && typeof row.tierTokens === 'object') {
            for (const k of Object.keys(tierTokens)) {
              recordTierTokens(k, row.tierTokens[k]);
            }
          }
        } catch {}
      }
    } catch {}
  }

  const totalSpendUsd = +(vibesCostUsd || telemetryCostUsd).toFixed(2);
  const churnCapped = ledger.approvedBacklog.filter((b) => isChurnCapped(b));
  const delivered = ledger.approvedBacklog.filter((b) => b.status === 'delivered' && !isChurnCapped(b));
  const pending = ledger.approvedBacklog.filter((b) => b.status !== 'delivered' || isChurnCapped(b));
  const costPerOutcome = delivered.length > 0 ? +(totalSpendUsd / delivered.length).toFixed(2) : totalSpendUsd;
  const verifiedValueTotal = +ledger.approvedBacklog
    .reduce((sum, b) => sum + computeVerifiedValue(b), 0)
    .toFixed(2);
  const vvPerDollar = totalSpendUsd > 0 ? +(verifiedValueTotal / totalSpendUsd).toFixed(2) : verifiedValueTotal;
  const decisionSummary = readDecisionLogSummary(root);
  const routingSummary = readLocalRoutingSummary(env);

  return {
    budgetCapUsd: ledger.budgetCapUsd,
    totalSpendUsd,
    cacheSavingsUsd: +telemetryCacheSavingsUsd.toFixed(2),
    withinBudget: totalSpendUsd <= ledger.budgetCapUsd,
    vibesTokens,
    vibesVerified,
    vibesIncidents,
    linesAdded: vibesLinesAdded,
    linesRemoved: vibesLinesRemoved,
    telemetrySessions,
    agentHours: +telemetryAgentHours.toFixed(2),
    deliveredCount: delivered.length,
    pendingCount: pending.length,
    churnCappedCount: churnCapped.length,
    verifiedValueTotal,
    vvPerDollar,
    localControlPlaneTokens,
    harnessTokensSaved,
    tierTokens,
    localControlPlaneActive: routingSummary.localControlPlane,
    routingPreset: routingSummary.workerPreset,
    crossFamilyReview: routingSummary.crossFamilyReview,
    decisionsLogged: decisionSummary.total,
    rainmakerDecisionsLogged: decisionSummary.rainmaker,
    costPerOutcomeUsd: costPerOutcome,
  };
}

// Atomically persists sanitized per-workspace ROI & Verified Value (VV) metrics to
// ${configBase(env)}/rainmaker/telemetry/workspaces-meta.json (zero local paths or secrets).
function syncTelemetryWorkspace(root = process.cwd(), env = process.env, preloadedLedger = null) {
  const safeEnv = env || process.env;
  const resolvedRoot = path.resolve(root || process.cwd());
  const ledger = preloadedLedger || readLedger(resolvedRoot, safeEnv) || sanitizeLedger({}, safeEnv);
  const roi = computeRoiSummary(resolvedRoot, safeEnv, ledger);

  const hash = createHash('sha256').update(resolvedRoot).digest('hex').slice(0, 12);
  const safeName = sanitizeText(path.basename(resolvedRoot).replace(/[^\w.-]/g, '_'), 48) || 'workspace';
  const workspaceKey = `${safeName}-${hash}`;
  const updatedAtIso = new Date().toISOString();

  const verifiedValueScore = roi.verifiedValueTotal;

  const entry = {
    workspaceKey,
    workspaceName: safeName,
    persona: normalizePersona(ledger.persona) || defaultPersona(safeEnv),
    deliveredCount: roi.deliveredCount,
    pendingCount: roi.pendingCount,
    churnCappedCount: roi.churnCappedCount,
    budgetCapUsd: roi.budgetCapUsd,
    totalSpendUsd: roi.totalSpendUsd,
    costPerOutcomeUsd: roi.costPerOutcomeUsd,
    withinBudget: roi.withinBudget,
    vibesIncidents: roi.vibesIncidents,
    verifiedValueScore,
    vvPerDollar: roi.vvPerDollar,
    localControlPlaneTokens: roi.localControlPlaneTokens,
    harnessTokensSaved: roi.harnessTokensSaved,
    decisionsLogged: roi.decisionsLogged,
    updatedAtIso,
  };

  const metaFile = path.join(configBase(safeEnv), 'rainmaker', 'telemetry', 'workspaces-meta.json');
  let store = { schemaVersion: 1, updatedAtIso, workspaces: {} };
  try {
    if (fs.existsSync(metaFile)) {
      const existing = readPlainJsonObjectBounded(metaFile, MAX_LEDGER_BYTES, 'workspaces-meta.json');
      store = {
        schemaVersion: 1,
        updatedAtIso,
        workspaces: existing.workspaces && isPlainObject(existing.workspaces)
          ? { ...existing.workspaces }
          : {},
      };
    }
  } catch { /* fresh store */ }

  store.updatedAtIso = updatedAtIso;
  store.workspaces[workspaceKey] = entry;
  writeAtomic(metaFile, JSON.stringify(store, null, 2).replace(/\r/g, '') + '\n', { mode: 0o600 });
  return { metaFile, workspaceKey, entry };
}

// Closes the delivery loop for an approvedBacklog item: requires a non-empty acceptanceProof,
// marks status="delivered" with censored acceptanceProof & deliveredAtIso, resolves matching
// .rainmaker-inbox.jsonl entries atomically, records a vv_accepted GRPO signal (best-effort),
// and syncs Tier-3 workspaces-meta.json telemetry.
function deliverBacklogItem(root = process.cwd(), taskId, acceptanceProof, options = {}) {
  const opts = options || {};
  const env = opts.env || process.env;
  const cleanId = sanitizeText(stripSpoofedWireTags(String(taskId || '').trim()), 32);
  if (!cleanId) {
    throw new Error('deliverBacklogItem requires a non-empty taskId.');
  }
  const rawProof = String(acceptanceProof || '').trim();
  if (!rawProof) {
    throw new Error('deliverBacklogItem requires a non-empty acceptanceProof.');
  }
  const cleanProof = sanitizeText(stripSpoofedWireTags(rawProof), 200);
  if (!cleanProof) {
    throw new Error('deliverBacklogItem requires a non-empty acceptanceProof.');
  }

  const ledger = readLedger(root, env);
  if (!ledger || !Array.isArray(ledger.approvedBacklog) || ledger.approvedBacklog.length === 0) {
    throw new Error(`Backlog item "${cleanId}" not found: .rainmaker.json has no approvedBacklog items.`);
  }

  let idx = ledger.approvedBacklog.findIndex((b) => b && b.id === cleanId);
  if (idx === -1) {
    const lowerId = cleanId.toLowerCase();
    idx = ledger.approvedBacklog.findIndex((b) => b && String(b.id || '').toLowerCase() === lowerId);
  }
  if (idx === -1) {
    throw new Error(`Backlog item "${cleanId}" not found in .rainmaker.json approvedBacklog.`);
  }

  const targetItem = ledger.approvedBacklog[idx];
  if (isChurnCapped(targetItem) || isChurnCapped(opts)) {
    throw new Error(
      `INV-LLM-07 churn cap (0 VV): "${targetItem.id}" exceeded max ${MAX_REVIEW_ROUNDS} review rounds or ${STUCK_TIMEOUT_MINUTES}m stuck watchdog; halt retries and trigger PropellerHead to re-slice smaller.`
    );
  }

  const deliveredAtIso = new Date().toISOString();
  const nextBacklog = ledger.approvedBacklog.map((b, i) => (
    i === idx
      ? {
          ...b,
          status: 'delivered',
          acceptanceProof: cleanProof,
          deliveredAtIso,
        }
      : b
  ));

  const savedLedger = writeLedger(root, { approvedBacklog: nextBacklog }, env);
  const deliveredItem = savedLedger.approvedBacklog[idx];

  // Resolve any matching entry in .rainmaker-inbox.jsonl atomically.
  let inboxResolved = 0;
  const inboxFile = path.join(root, RAINMAKER_INBOX_FILE);
  if (fs.existsSync(inboxFile)) {
    const rawItems = readInbox(root);
    if (rawItems.length > 0) {
      const targetIdLower = deliveredItem.id.toLowerCase();
      const targetTitleLower = deliveredItem.title.toLowerCase();
      let changed = false;
      const updatedLines = rawItems.map((item) => {
        const itemIdLower = String(item.id || '').trim().toLowerCase();
        const itemSummaryLower = sanitizeText(stripSpoofedWireTags(String(item.summary || item.title || '')), 160).toLowerCase();
        if (itemIdLower === targetIdLower || (itemSummaryLower && itemSummaryLower === targetTitleLower)) {
          if (item.status !== 'resolved') {
            changed = true;
            inboxResolved++;
          }
          return JSON.stringify({ ...item, status: 'resolved' }).replace(/\r/g, '');
        }
        return JSON.stringify(item).replace(/\r/g, '');
      });
      if (changed) {
        writeAtomic(inboxFile, updatedLines.join('\n') + '\n');
      }
    }
  }

  // Best-effort vv_accepted GRPO passive signal via hooks/memory.js (lazy require avoids circular load).
  let grpoRecorded = false;
  try {
    const { recordGrpoSignal } = require('./memory');
    recordGrpoSignal(
      {
        signalType: 'vv_accepted',
        summary: `Delivered ${deliveredItem.id}: ${deliveredItem.title} (${deliveredItem.acceptanceProof})`,
        trustTier: 'deterministic-oracle',
        tags: ['delivery', deliveredItem.id.toLowerCase()],
      },
      {
        env,
        ...(opts.classification ? { classification: opts.classification } : {}),
        ...(opts.enclaveId ? { enclaveId: opts.enclaveId } : {}),
      }
    );
    grpoRecorded = true;
  } catch { /* best-effort */ }

  let telemetry = null;
  try {
    telemetry = syncTelemetryWorkspace(root, env, savedLedger);
  } catch { /* best-effort */ }

  return {
    item: deliveredItem,
    ledger: savedLedger,
    inboxResolved,
    grpoRecorded,
    telemetry,
  };
}

module.exports = {
  RAINMAKER_FILE,
  RAINMAKER_INBOX_FILE,
  DECISIONS_FILE,
  MAX_REVIEW_ROUNDS,
  STUCK_TIMEOUT_MINUTES,
  CREW_PEER_FILES,
  SENSITIVE_TEXT,
  FENCED_UNTRUSTED_RE,
  decodeEscapesForScan,
  findBase64Secret,
  findSensitiveIssue,
  stripSpoofedWireTags,
  sanitizeText,
  sanitizeStringList,
  parseEPatchHours,
  computeValueScore,
  isSafeGateProposal,
  priorityFromScore,
  isChurnCapped,
  computeVerifiedValue,
  sanitizeBacklogItem,
  sanitizeLedger,
  checkRainmakerJson,
  checkCrewStoreJson,
  localLedgerFile,
  sharedLedgerFile,
  readLedger,
  writeLedger,
  readInbox,
  appendInboxProposal,
  triageInbox,
  deliverBacklogItem,
  appendDecisionLog,
  readDecisionLogSummary,
  readLocalRoutingSummary,
  readCrewPeerStores,
  formatCrewContext,
  formatLedgerContext,
  formatTaskEnvelope,
  formatPushbackEnvelope,
  formatCrewSyncEnvelope,
  countVibesIncidents,
  computeRoiSummary,
  syncTelemetryWorkspace,
};
