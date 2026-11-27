'use strict';
const _act = require('./activation');
// PreToolUse gatekeeper guard for RainMaker (Value Val):
//   full:     blocks hard-coded secrets, immutable VIBES .ai-audit/ tampering, read-only .crew.json
//             tampering, sibling 13-Persona Crew store mutations (Single-Owner Store Rule),
//             uncensored/invalid writes or shell mutators targeting .rainmaker.json or
//             .rainmaker-inbox.jsonl, and anti-memory-poisoning writes to $CREW_CONFIG_DIR.
//   paranoid: also blocks marking items status="delivered" in .rainmaker.json without a verified
//             acceptanceProof, blocks non-PM worker writes when RAINMAKER_ROLE=worker, and blocks
//             unsafe shell/code ceremonies (curl|sh, disabled TLS, chmod 777, --no-verify).
//   lite/off (or RAINMAKER_GUARD=0): does nothing.

const path = require('path');
const { readInput, readLevel, crewConfigDir, recordGuardBlock, emitDeny,   stateDir,
  defaultLevel,
} = require('./lib');
const { getSiblingStoreFiles } = require('./ensemble');
const {
  RAINMAKER_FILE,
  RAINMAKER_INBOX_FILE,
  findSensitiveIssue,
  checkRainmakerJson,
  checkCrewStoreJson,
} = require('./ledger');

const SECRETS = [
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)(?![A-Z0-9]*EXAMPLE)[A-Z0-9]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Stripe live key', /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI API key', /\bsk-[A-Za-z0-9_-]*T3BlbkFJ[A-Za-z0-9_-]+/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
];

const GENERIC_SECRET = /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["'`]([^"'`\s]{12,})["'`]/i;
const PLACEHOLDER = /(example|changeme|change_me|dummy|placeholder|your[_-]|xxxx|\*\*\*\*|<[^>]+>|\$\{|process\.env|os\.environ|getenv|test|fake|redacted)/i;

const UNSAFE_CODE = [
  ['TLS verification turned off', /\bverify\s*=\s*False\b|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0|CURLOPT_SSL_VERIFYPEER\s*,\s*(?:false|0)/],
];

const UNSAFE_SHELL = [
  ['piping a download straight into a shell', /\b(?:curl|wget)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/],
  ['TLS verification turned off', /\bcurl\b[^\n;&|]*\s(?:-k|--insecure)\b|NODE_TLS_REJECT_UNAUTHORIZED=0|GIT_SSL_NO_VERIFY=(?:1|true)|\bgit\s+config\b[^\n]*http\.sslVerify\s+false/],
  ['world-writable permissions', /\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx|o\+w)\b/],
  ['skipping git hooks', /\bgit\s+(?:commit|push)\b[^\n;&|]*\s--no-verify\b/],
];

const FILE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const CREW_POLICY_FILE = '.crew.json';

const VIBES_IMMUTABLE_PATH = /(?:^|\/)\.ai-audit(?:\/|$)/;
const VIBES_REF_RE = /(?:^|[\s/'"=(,])\.ai-audit(?=$|[\s/;&|"'\`),])/;

const UNTRUSTED_DATA_WRAPPER = /<untrusted_(?:external_human|event|cross_effort)_data\b/i;
const PROTECTED_MEMORY_REL_RE = /(?:^|\/)(?:(?:memory|enclaves\/[^/]+\/memory)\/agents\/[^/]+\/)?(?:preferences\.jsonl$|learned-skills(?:\/|$))/;

const POLICY_MUTATOR_RE = /\b(?:rm|rmdir|unlink|mv|cp|truncate|dd|shred|tee|jq|touch|ln|chmod|chown|mkdir)\b|\bsed\b[\s\S]*?(?:\s-i(?:\S*)?|\s--in-place(?:=\S*)?)(?=\s|$)|\bnode\b[\s\S]*?(?:\s-e|\s--eval)(?=\s|$)|\bpython3?\b[\s\S]*?(?:\s-c)(?=\s|$)|\bperl\b[\s\S]*?(?:\s-[A-Za-z]*i|\s-e)(?=\s|$)/;
const INBOX_DESTRUCTIVE_RE = /\b(?:rm|rmdir|unlink|mv|truncate|dd|shred)\b|\bsed\b[\s\S]*?(?:\s-i(?:\S*)?|\s--in-place(?:=\S*)?)(?=\s|$)/;
const TEE_CMD_RE = /\btee\b/;
const TEE_APPEND_RE = /\btee\b[\s\S]*?(?:\s-[A-Za-z]*a[A-Za-z]*\b|\s--append\b)/;

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePosix(p) {
  return path.posix.normalize(String(p || '').replace(/\\/g, '/').trim());
}

// Normalizes path-like tokens containing relative segments (../, ./, or backslashes) inside shell commands
// without mutating URLs or sed substitution patterns.
function normalizeShellPaths(rawCmd) {
  return String(rawCmd || '').replace(/[^\s;&|"'`<>()=]+/g, (tok) => {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(tok)) return tok;
    if (/^[sy]\//.test(tok)) return tok;
    if (tok.includes('..') || tok.startsWith('./') || tok.startsWith('.\\')) {
      return normalizePosix(tok);
    }
    if (tok.includes('\\') && !tok.startsWith('\\\\')) {
      return normalizePosix(tok);
    }
    return tok;
  });
}

// Splits a shell command into quote-aware segments separated by unquoted ;, &&, ||, |, or newlines.
function splitShellSegments(cmd) {
  const s = String(cmd || '');
  const segments = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let idx = 0; idx < s.length; idx++) {
    const ch = s[idx];
    const next = s[idx + 1];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '\n' || ch === ';') {
        if (cur.trim()) segments.push(cur);
        cur = '';
        continue;
      }
      if (ch === '|') {
        if (next === '|') idx++;
        if (cur.trim()) segments.push(cur);
        cur = '';
        continue;
      }
      if (ch === '&' && next === '&') {
        idx++;
        if (cur.trim()) segments.push(cur);
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur);
  return segments;
}

// Extracts unquoted shell output redirection targets (>, >>, >|) from a command segment.
function extractShellRedirects(segment) {
  const s = String(segment || '');
  const out = [];
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let idx = 0; idx < s.length; idx++) {
    const ch = s[idx];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === '>') {
      let isAppend = false;
      let j = idx + 1;
      if (s[j] === '>') {
        isAppend = true;
        j++;
      } else if (s[j] === '|') {
        j++;
      } else if (s[j] === '&') {
        // File descriptor duplication like 2>&1
        idx = j;
        continue;
      }
      while (j < s.length && /\s/.test(s[j])) j++;
      let rawTarget = '';
      if (s[j] === "'" || s[j] === '"') {
        const q = s[j++];
        while (j < s.length && s[j] !== q) {
          if (s[j] === '\\' && q === '"' && j + 1 < s.length) j++;
          rawTarget += s[j++];
        }
      } else {
        while (j < s.length && !/[\s;&|<>()]/.test(s[j])) {
          rawTarget += s[j++];
        }
      }
      if (rawTarget) {
        out.push({ isAppend, rawTarget, target: normalizePosix(rawTarget), index: idx });
      }
      idx = j;
    }
  }
  return out;
}

function fileMatchesBasename(normPath, baseName) {
  return new RegExp(`(?:^|/)${escapeRegex(baseName)}$`).test(normPath);
}

function segmentReferencesFile(normSegment, baseName) {
  return new RegExp(`(?:^|[\\s/'"=(,])${escapeRegex(baseName)}(?=$|[\\s;&|"'\`),])`).test(normSegment);
}

function formatSensitiveDetail(issue) {
  if (!issue) return null;
  if (issue.kind === 'base64') return issue.detail;
  return `sensitive value, URL, internal hostname, IP, email, or absolute local path ("${issue.snippet}...")`;
}

function findVibesTamper(tool, input) {
  const i = input || {};
  if (tool === 'Bash') {
    const rawCmd = String(i.command || '');
    if (!rawCmd) return null;
    for (const rawSeg of splitShellSegments(rawCmd)) {
      const normSeg = normalizeShellPaths(rawSeg);
      const redirects = extractShellRedirects(normSeg);
      if (redirects.some((r) => VIBES_IMMUTABLE_PATH.test(r.target))) {
        return { where: 'this command', line: 1 };
      }
      if (VIBES_REF_RE.test(normSeg) && POLICY_MUTATOR_RE.test(normSeg)) {
        return { where: 'this command', line: 1 };
      }
    }
    return null;
  }
  if (FILE_WRITE_TOOLS.has(tool)) {
    const rawPath = String(i.file_path || i.notebook_path || '');
    if (!rawPath) return null;
    const norm = normalizePosix(rawPath);
    if (VIBES_IMMUTABLE_PATH.test(norm)) return { where: rawPath, line: 1 };
  }
  return null;
}

function findCrewPolicyTamper(tool, input) {
  const i = input || {};
  if (FILE_WRITE_TOOLS.has(tool)) {
    const rawPath = String(i.file_path || i.notebook_path || '');
    if (!rawPath) return null;
    const norm = normalizePosix(rawPath);
    if (fileMatchesBasename(norm, CREW_POLICY_FILE)) {
      return `rainmaker blocked this ${tool}: .crew.json is a read-only Crew Executive Policy store (${rawPath}). Only the human owner may modify .crew.json.`;
    }
    return null;
  }
  if (tool === 'Bash') {
    const rawCmd = String(i.command || '');
    if (!rawCmd) return null;
    for (const rawSeg of splitShellSegments(rawCmd)) {
      const normSeg = normalizeShellPaths(rawSeg);
      const redirects = extractShellRedirects(normSeg);
      if (redirects.some((r) => fileMatchesBasename(r.target, CREW_POLICY_FILE))) {
        return 'rainmaker blocked this Bash command: .crew.json is a read-only Crew Executive Policy store and cannot be modified via shell redirection.';
      }
      if (segmentReferencesFile(normSeg, CREW_POLICY_FILE) && POLICY_MUTATOR_RE.test(normSeg)) {
        return 'rainmaker blocked this Bash command: .crew.json is a read-only Crew Executive Policy store and cannot be mutated or deleted via shell commands.';
      }
    }
  }
  return null;
}

function parseBashJsonlCandidate(text) {
  const s = String(text || '');
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace <= firstBrace) return false;
  const candidate = s.slice(firstBrace, lastBrace + 1);
  for (const attempt of [candidate, candidate.replace(/\\"/g, '"').replace(/\\\\/g, '\\')]) {
    try {
      const parsed = JSON.parse(attempt);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return true;
    } catch { /* try next */ }
  }
  return false;
}

function checkRainmakerFragment(tool, text, enforceDeliveryGate) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return `rainmaker blocked this ${tool} to .rainmaker.json: empty update.`;
  let parsedObj = null;
  try {
    const p = JSON.parse(trimmed);
    if (p && typeof p === 'object' && !Array.isArray(p)) parsedObj = p;
  } catch { /* partial fragment */ }

  if (parsedObj) {
    const badLedger = checkRainmakerJson(trimmed, { enforceDeliveryGate });
    if (badLedger) {
      return `rainmaker blocked this ${tool} to .rainmaker.json: ${badLedger}. Use /rainmaker outcome, /rainmaker cutline, or /rainmaker-triage so the ledger stays strictly censored and verified.`;
    }
    return null;
  }

  const sensIssue = findSensitiveIssue(text);
  if (sensIssue) {
    return `rainmaker blocked this ${tool} to .rainmaker.json: ${formatSensitiveDetail(sensIssue)} in .rainmaker.json.`;
  }
  if (enforceDeliveryGate && /"status"\s*:\s*"delivered"/.test(text)) {
    const hasProof = /"acceptanceProof"\s*:\s*"[^"\s][^"]*"/.test(text);
    const explicitlyUnverified = /"verified"\s*:\s*false/.test(text);
    if (!hasProof || explicitlyUnverified) {
      return `rainmaker blocked this ${tool} to .rainmaker.json: cannot mark status="delivered" in paranoid/gatekeeper mode without a non-empty, verified acceptanceProof in the same update.`;
    }
    const roundsMatch = /"reviewRounds"\s*:\s*(\d+)/.exec(text);
    const stuckMatch = /"stuckMinutes"\s*:\s*(\d+(?:\.\d+)?)/.exec(text);
    const churnFlag = /"churnCapped"\s*:\s*true/.test(text);
    if (churnFlag || (roundsMatch && Number(roundsMatch[1]) > 3) || (stuckMatch && Number(stuckMatch[1]) > 20)) {
      return `rainmaker blocked this ${tool} to .rainmaker.json: INV-LLM-07 churn cap (0 VV) forbids marking status="delivered" when reviewRounds > 3 or stuckMinutes > 20; trigger PropellerHead to re-slice smaller.`;
    }
  }
  return null;
}

const ACTIVE_PERSONA_RE = /^[a-z][a-z0-9-]{0,31}$/;

function getActiveCrewPersona(env = process.env) {
  const raw = String((env && (env.CREW_PERSONA_ID || env.CREW_ACTIVE_PERSONA)) || '').trim().toLowerCase();
  return ACTIVE_PERSONA_RE.test(raw) ? raw : '';
}

function findCrewStoreTamper(tool, input, level = 'full', env = process.env) {
  const i = input || {};
  const safeEnv = env || process.env;
  const enforceDeliveryGate = level === 'paranoid' || safeEnv.RAINMAKER_GATEKEEPER === '1';
  const activePersona = getActiveCrewPersona(safeEnv);
  const storeOwner = activePersona || 'rainmaker';
  const siblingStores = getSiblingStoreFiles(storeOwner, safeEnv);
  const blockedFromRainmakerStore =
    safeEnv.RAINMAKER_ROLE === 'worker' || (Boolean(activePersona) && activePersona !== 'rainmaker');

  if (FILE_WRITE_TOOLS.has(tool)) {
    const rawPath = String(i.file_path || i.notebook_path || '');
    if (!rawPath) return null;
    const norm = normalizePosix(rawPath);
    const text = String(payload(tool, input) || '');

    // 1. Dynamic sibling single-owner Crew stores (built-in 12 peers + all dynamically registered peers)
    const siblingStore = siblingStores.find((store) => fileMatchesBasename(norm, store));
    if (siblingStore) {
      const badCrew = tool === 'Write' || tool === 'NotebookEdit'
        ? checkCrewStoreJson(text, siblingStore, { enforceDeliveryGate })
        : formatSensitiveDetail(findSensitiveIssue(text));
      const censorNote = badCrew ? ` Payload also failed censorship/validation: ${badCrew}.` : '';
      return `rainmaker blocked this ${tool} to sibling crew store (${siblingStore}): violates Single-Owner Store Rule — RainMaker may only read ${siblingStore} and must never mutate sibling Crew stores.${censorNote}`;
    }

    // 2. Single-Owner PM Gatekeeper check on .rainmaker.json
    if (fileMatchesBasename(norm, RAINMAKER_FILE)) {
      if (blockedFromRainmakerStore) {
        return `rainmaker blocked this ${tool} to .rainmaker.json: only Value Val (RainMaker) may mutate .rainmaker.json. Deposit proposals in .rainmaker-inbox.jsonl instead.`;
      }
      if (tool === 'Write') {
        const badLedger = checkRainmakerJson(text, { enforceDeliveryGate });
        if (badLedger) {
          return `rainmaker blocked this Write to .rainmaker.json: ${badLedger}. Use /rainmaker outcome, /rainmaker cutline, or /rainmaker-triage so the ledger stays strictly censored and verified.`;
        }
        return null;
      }
      return checkRainmakerFragment(tool, text, enforceDeliveryGate);
    }

    // 3. Censorship & valid-JSONL enforcement on .rainmaker-inbox.jsonl
    if (fileMatchesBasename(norm, RAINMAKER_INBOX_FILE)) {
      const badInbox = checkCrewStoreJson(text, RAINMAKER_INBOX_FILE, { enforceDeliveryGate });
      if (badInbox) {
        return `rainmaker blocked this ${tool} to crew store (${RAINMAKER_INBOX_FILE}): ${badInbox}. Crew stores must never contain secrets, URLs, internal hostnames, IPs, or absolute local paths.`;
      }
      return null;
    }

    return null;
  }

  if (tool === 'Bash') {
    const rawCmd = String(i.command || '');
    if (!rawCmd) return null;
    const rawSegments = splitShellSegments(rawCmd);

    for (let segIdx = 0; segIdx < rawSegments.length; segIdx++) {
      const rawSeg = rawSegments[segIdx];
      const normSeg = normalizeShellPaths(rawSeg);
      const redirects = extractShellRedirects(normSeg);
      const rawRedirects = extractShellRedirects(rawSeg);

      // 1. Dynamic sibling single-owner Crew stores
      for (const siblingStore of siblingStores) {
        const redirected = redirects.some((r) => fileMatchesBasename(r.target, siblingStore));
        const mutated = segmentReferencesFile(normSeg, siblingStore) && POLICY_MUTATOR_RE.test(normSeg);
        if (redirected || mutated) {
          return `rainmaker blocked this Bash mutation of sibling crew store (${siblingStore}): violates Single-Owner Store Rule — RainMaker may only read ${siblingStore} and must never mutate sibling Crew stores.`;
        }
      }

      // 2. .rainmaker.json shell redirects/mutators
      const rainmakerRedirect = redirects.some((r) => fileMatchesBasename(r.target, RAINMAKER_FILE));
      const rainmakerMutated = segmentReferencesFile(normSeg, RAINMAKER_FILE) && POLICY_MUTATOR_RE.test(normSeg);
      if (rainmakerRedirect || rainmakerMutated) {
        if (blockedFromRainmakerStore) {
          return 'rainmaker blocked this Bash mutation to .rainmaker.json: only Value Val (RainMaker) may mutate .rainmaker.json. Deposit proposals in .rainmaker-inbox.jsonl instead.';
        }
        const sens = findSensitiveIssue(rawSeg);
        const detail = sens ? ` Detected uncensored ${formatSensitiveDetail(sens)}.` : '';
        if (enforceDeliveryGate && /"status"\s*:\s*"delivered"/.test(rawSeg) && !/"acceptanceProof"\s*:\s*"[^"\s][^"]*"/.test(rawSeg)) {
          return 'rainmaker blocked this Bash mutation to .rainmaker.json: cannot mark status="delivered" in paranoid/gatekeeper mode without a non-empty acceptanceProof.';
        }
        return `rainmaker blocked this Bash mutation to .rainmaker.json: raw shell redirects and mutators bypass ledger censorship and delivery gates.${detail} Use Write/Edit or /rainmaker commands instead.`;
      }

      // 3. .rainmaker-inbox.jsonl shell redirects/mutators
      const inboxRedirects = redirects.filter((r) => fileMatchesBasename(r.target, RAINMAKER_INBOX_FILE));
      const rawInboxRedirects = rawRedirects.filter((r) => fileMatchesBasename(r.target, RAINMAKER_INBOX_FILE));
      const inboxHasRef = segmentReferencesFile(normSeg, RAINMAKER_INBOX_FILE);
      const inboxDestructive = inboxHasRef && INBOX_DESTRUCTIVE_RE.test(normSeg);
      const inboxTee = inboxHasRef && TEE_CMD_RE.test(normSeg);

      if (inboxDestructive) {
        return `rainmaker blocked this Bash command targeting crew store (${RAINMAKER_INBOX_FILE}): cannot delete, truncate, or rewrite append-only .rainmaker-inbox.jsonl via shell commands.`;
      }

      if (inboxRedirects.length > 0 || inboxTee) {
        const producer = inboxTee
          ? (segIdx > 0 ? rawSegments[segIdx - 1] : '')
          : rawSeg.slice(0, rawInboxRedirects.length > 0 ? rawInboxRedirects[0].index : rawSeg.length);
        const sens = findSensitiveIssue(`${producer} ${rawSeg}`);
        if (sens) {
          return `rainmaker blocked this Bash write to crew store (${RAINMAKER_INBOX_FILE}): contains ${formatSensitiveDetail(sens)}. Crew stores must never contain secrets, URLs, internal hostnames, IPs, or absolute local paths.`;
        }
        if (inboxRedirects.some((r) => !r.isAppend) || (inboxTee && !TEE_APPEND_RE.test(normSeg))) {
          return `rainmaker blocked this Bash write to crew store (${RAINMAKER_INBOX_FILE}): .rainmaker-inbox.jsonl is append-only (cannot overwrite with > or non-append tee).`;
        }
        if (!parseBashJsonlCandidate(producer)) {
          return `rainmaker blocked this Bash append to crew store (${RAINMAKER_INBOX_FILE}): payload must be a valid single-line JSON object.`;
        }
      }
    }
  }

  return null;
}

function findMemoryPoisoning(tool, input, env = process.env) {
  if (!FILE_WRITE_TOOLS.has(tool)) return null;
  const i = input || {};
  const rawPath = String(i.file_path || i.notebook_path || '');
  if (!rawPath) return null;
  const norm = normalizePosix(rawPath);
  const safeEnv = env || process.env;
  const crewDir = normalizePosix(crewConfigDir(safeEnv)).replace(/\/+$/, '');
  const inCrewConfig = norm === crewDir || norm.startsWith(`${crewDir}/`);
  const targetsProtectedMemory =
    PROTECTED_MEMORY_REL_RE.test(norm) ||
    (inCrewConfig && /(?:^|\/)(?:preferences\.jsonl$|learned-skills(?:\/|$))/.test(norm.slice(crewDir.length)));

  if (!targetsProtectedMemory) return null;
  const text = String(payload(tool, input) || '');
  if (UNTRUSTED_DATA_WRAPPER.test(text)) {
    return `rainmaker blocked this ${tool} to Crew memory (${rawPath}): anti-memory-poisoning gate forbids writing untrusted data wrappers (<untrusted_external_human_data>, <untrusted_event_data>, <untrusted_cross_effort_data>) into preferences.jsonl or learned-skills/.`;
  }
  return null;
}

function findSecret(text, level) {
  for (const [kind, re] of SECRETS) {
    const m = re.exec(text);
    if (m) return { kind, line: lineOf(text, m.index) };
  }
  if (level === 'paranoid') {
    const m = GENERIC_SECRET.exec(text);
    if (m && !PLACEHOLDER.test(m[1])) return { kind: 'credential assigned a literal value', line: lineOf(text, m.index) };
  }
  return null;
}

function findUnsafe(text, list) {
  for (const [kind, re] of list) {
    const m = re.exec(text);
    if (m) return { kind, line: lineOf(text, m.index) };
  }
  return null;
}

function payload(tool, input) {
  const i = input || {};
  switch (tool) {
    case 'Write': return i.content;
    case 'Edit': return i.new_string;
    case 'MultiEdit': return (i.edits || []).map((e) => e && e.new_string).join('\n');
    case 'NotebookEdit': return i.new_source;
    case 'Bash': return i.command;
    default: return '';
  }
}

function check(tool, input, level, env = process.env) {
  const safeEnv = env || process.env;
  if (safeEnv.RAINMAKER_GUARD === '0') return null;
  if (level !== 'full' && level !== 'paranoid') return null;

  const vibes = findVibesTamper(tool, input);
  if (vibes) {
    return `rainmaker blocked this ${tool}: it modifies or deletes an immutable VIBES provenance or evidence artifact (${vibes.where}, line ${vibes.line}). ` +
      'All paths under .ai-audit/** (manifest.json, annotations.jsonl, blobs/, attestations/, incidents/, evidence/, audit.db, and all other audit files) are content-addressed audit records owned by VIBES hooks and CLIs.';
  }

  const policyDeny = findCrewPolicyTamper(tool, input);
  if (policyDeny) return policyDeny;

  const storeDeny = findCrewStoreTamper(tool, input, level, safeEnv);
  if (storeDeny) return storeDeny;

  const memoryDeny = findMemoryPoisoning(tool, input, safeEnv);
  if (memoryDeny) return memoryDeny;

  const text = String(payload(tool, input) || '');
  if (!text) return null;
  const where = tool === 'Bash' ? 'this command' : `${(input && (input.file_path || input.notebook_path)) || 'this file'}`;

  const secret = findSecret(text, level);
  if (secret) {
    return `rainmaker blocked this ${tool}: it contains a ${secret.kind} (${where}, line ${secret.line}). ` +
      'Secrets never go in code, commands, logs, or crew ledgers. Read from the environment or secret store, or switch to /rainmaker lite if intentional.';
  }

  if (level === 'paranoid') {
    const unsafe = findUnsafe(text, tool === 'Bash' ? UNSAFE_SHELL : UNSAFE_CODE);
    if (unsafe) {
      return `rainmaker (paranoid) blocked this ${tool}: ${unsafe.kind} (${where}, line ${unsafe.line}).`;
    }
  }

  return null;
}

module.exports = {
  check,
  findSecret,
  findVibesTamper,
  findCrewPolicyTamper,
  findCrewStoreTamper,
  findMemoryPoisoning,
  payload,
};

if (require.main === module) {
  (async () => {
    if (process.env.RAINMAKER_GUARD === '0') return;
    const input = await readInput();
    const _sid = input.session_id || input.sessionId || '';
    const _sDir = typeof stateDir === 'function' ? stateDir(process.env) : null;
    const _actRes = _act.resolveActivation('rainmaker', _sid, process.env, {
      personaStateDir: _sDir,
      defaultLevelFn: typeof defaultLevel === 'function' ? defaultLevel : null,
    });
    if (!_actRes.active) return;
    const reason = check(input.tool_name, input.tool_input, _actRes.level, process.env);
    if (reason) {
      const kind = reason.includes('VIBES')
        ? 'vibes-tamper'
        : reason.includes('.crew.json')
          ? 'policy-tamper'
          : reason.includes('anti-memory-poisoning')
            ? 'memory-poisoning'
            : reason.includes('.rainmaker.json') || reason.includes('crew store')
              ? 'ledger-gatekeeper'
              : reason.includes('(paranoid)')
                ? 'unsafe-op'
                : 'secret';
      recordGuardBlock(input.session_id, kind, input.cwd || process.cwd());
      emitDeny(reason);
    }
  })().finally(() => setTimeout(() => process.exit(0), 0));
}
