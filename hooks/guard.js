'use strict';
const _act = require('./activation');
// PreToolUse gatekeeper guard for RainMaker (Value Val):
//   full:     blocks hard-coded secrets (including GENERIC_SECRET), UNSAFE_SHELL, immutable
//             VIBES .ai-audit/ tampering (including ln -s & symlink realpath resolution),
//             read-only .crew.json tampering, sibling 13-Persona Crew store mutations
//             (Single-Owner Store Rule), uncensored/invalid writes or shell mutators targeting
//             .rainmaker.json or .rainmaker-inbox.jsonl, and anti-memory-poisoning writes to
//             $CREW_CONFIG_DIR across Claude, Codex (apply_patch), and Grok tools.
//   paranoid: also blocks marking items status="delivered" in .rainmaker.json without a verified
//             acceptanceProof, blocks non-PM worker writes when RAINMAKER_ROLE=worker, and blocks
//             unsafe code patterns (disabled TLS in code).
//   lite/off (or RAINMAKER_GUARD=0): does nothing.

const fs = require('fs');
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
  ['OpenAI API key', /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9_-]{0,64}T3BlbkFJ[A-Za-z0-9_-]+)/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
];

const GENERIC_SECRET = /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["'`]([^"'`\s]{12,})["'`]/i;
const PLACEHOLDER = /(example|changeme|change_me|dummy|placeholder|your[_-]|xxxx|\*\*\*\*|<[^>]+>|\$\{|process\.env|os\.environ|getenv|test|fake|redacted)/i;

const UNSAFE_CODE = [
  ['TLS verification turned off', /\bverify\s*=\s*False\b|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0|CURLOPT_SSL_VERIFYPEER\s*,\s*(?:false|0)/],
];

const UNSAFE_SHELL = [
  ['piping a download straight into a shell'],
  ['TLS verification turned off'],
  ['world-writable permissions'],
  ['skipping git hooks'],
];

const UNSAFE_ENV_TLS_RE = /NODE_TLS_REJECT_UNAUTHORIZED=0|GIT_SSL_NO_VERIFY=(?:1|true)/;
const UNSAFE_CHMOD_RE = /\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx|o\+w)\b/;
const CURL_OR_WGET_RE = /\b(?:curl|wget)\b/;
const PIPE_TARGET_SHELL_RE = /^\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/;
const CURL_CMD_RE = /\bcurl\b/;
const CURL_INSECURE_FLAG_RE = /\s(?:-k|--insecure)\b/;
const GIT_CONFIG_CMD_RE = /\bgit\s+config\b/;
const GIT_SSL_VERIFY_FALSE_RE = /http\.sslVerify\s+false/;
const GIT_COMMIT_OR_PUSH_RE = /\bgit\s+(?:commit|push)\b/;
const GIT_NO_VERIFY_FLAG_RE = /\s--no-verify\b/;

function findUnsafeShell(text) {
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const pipes = line.split('|');
    for (let p = 0; p < pipes.length - 1; p += 1) {
      const leftClause = pipes[p].split(/[;&]/).pop();
      if (CURL_OR_WGET_RE.test(leftClause) && PIPE_TARGET_SHELL_RE.test(pipes[p + 1])) {
        return { kind: 'piping a download straight into a shell', line: i + 1 };
      }
    }
    if (UNSAFE_ENV_TLS_RE.test(line)) {
      return { kind: 'TLS verification turned off', line: i + 1 };
    }
    const gc = GIT_CONFIG_CMD_RE.exec(line);
    if (gc && GIT_SSL_VERIFY_FALSE_RE.test(line.slice(gc.index + gc[0].length))) {
      return { kind: 'TLS verification turned off', line: i + 1 };
    }
    const segs = line.split(/[;&|]/);
    for (const seg of segs) {
      const cm = CURL_CMD_RE.exec(seg);
      if (cm && CURL_INSECURE_FLAG_RE.test(seg.slice(cm.index + cm[0].length))) {
        return { kind: 'TLS verification turned off', line: i + 1 };
      }
    }
    if (UNSAFE_CHMOD_RE.test(line)) {
      return { kind: 'world-writable permissions', line: i + 1 };
    }
    for (const seg of segs) {
      const gm = GIT_COMMIT_OR_PUSH_RE.exec(seg);
      if (gm && GIT_NO_VERIFY_FLAG_RE.test(seg.slice(gm.index + gm[0].length))) {
        return { kind: 'skipping git hooks', line: i + 1 };
      }
    }
  }
  return null;
}

const FILE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'multi_edit',
  'notebookedit',
  'notebook_edit',
  'write_file',
  'edit_file',
  'create_file',
  'search_replace',
  'apply_patch',
  'patch_file',
]);

const SHELL_TOOLS = new Set([
  'bash',
  'shell',
  'run_command',
  'run_terminal_command',
  'terminal',
  'exec_command',
  'shell_command',
]);

const FULL_FILE_WRITE_TOOLS = new Set(['write', 'write_file', 'create_file']);
const CREW_POLICY_FILE = '.crew.json';

const VIBES_IMMUTABLE_PATH = /(?:^|\/)\.ai-audit(?:\/|$)/;
const VIBES_REF_RE = /(?:^|[\s/'"=(,])\.ai-audit(?=$|[\s/;&|"'\`),])/;

const UNTRUSTED_DATA_WRAPPER = /<untrusted_(?:external_human|event|cross_effort)_data\b/i;
const PROTECTED_MEMORY_REL_RE = /(?:^|\/)(?:(?:memory|enclaves\/[^/]+\/memory)\/agents\/[^/]+\/)?(?:preferences\.jsonl$|learned-skills(?:\/|$))/;

const SIMPLE_POLICY_MUTATOR_RE = /\b(?:rm|rmdir|unlink|mv|cp|truncate|dd|shred|tee|jq|touch|ln|chmod|chown|mkdir)\b/;
const SIMPLE_INBOX_DESTRUCTIVE_RE = /\b(?:rm|rmdir|unlink|mv|truncate|dd|shred)\b/;
const SED_CMD_RE = /\bsed\b/;
const SED_INPLACE_FLAG_RE = /(?:\s-i(?:\S*)?|\s--in-place(?:=\S*)?)(?=\s|$)/;
const NODE_CMD_RE = /\bnode\b/;
const NODE_EVAL_FLAG_RE = /(?:\s-e|\s--eval)(?=\s|$)/;
const PYTHON_CMD_RE = /\bpython3?\b/;
const PYTHON_CODE_FLAG_RE = /\s-c(?=\s|$)/;
const PERL_CMD_RE = /\bperl\b/;
const PERL_MUTATE_FLAG_RE = /(?:\s-[A-Za-z]*i|\s-e)(?=\s|$)/;
const TEE_CMD_RE = /\btee\b/;
const TEE_APPEND_FLAG_RE = /(?:\s-[A-Za-z]*a[A-Za-z]*\b|\s--append\b)/;

function hasCommandWithFlag(seg, cmdRe, flagRe) {
  const m = cmdRe.exec(seg);
  return Boolean(m && flagRe.test(seg.slice(m.index + m[0].length)));
}

function hasPolicyMutator(seg) {
  return (
    SIMPLE_POLICY_MUTATOR_RE.test(seg) ||
    hasCommandWithFlag(seg, SED_CMD_RE, SED_INPLACE_FLAG_RE) ||
    hasCommandWithFlag(seg, NODE_CMD_RE, NODE_EVAL_FLAG_RE) ||
    hasCommandWithFlag(seg, PYTHON_CMD_RE, PYTHON_CODE_FLAG_RE) ||
    hasCommandWithFlag(seg, PERL_CMD_RE, PERL_MUTATE_FLAG_RE)
  );
}

function hasInboxDestructive(seg) {
  return (
    SIMPLE_INBOX_DESTRUCTIVE_RE.test(seg) ||
    hasCommandWithFlag(seg, SED_CMD_RE, SED_INPLACE_FLAG_RE)
  );
}

function hasTeeAppend(seg) {
  return hasCommandWithFlag(seg, TEE_CMD_RE, TEE_APPEND_FLAG_RE);
}

const SCRIPT_FS_MUTATION_RE = /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rmdirSync|renameSync|truncateSync|copyFileSync|symlinkSync|symlink|createWriteStream|os\.remove|os\.unlink|os\.symlink|shutil\.rmtree)\b/i;
const OPEN_MODE_RE = /['"][wax+]/i;

function hasScriptFsMutation(seg) {
  if (SCRIPT_FS_MUTATION_RE.test(seg)) return true;
  const lower = String(seg || '').toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf('path(', pos);
    if (idx === -1) break;
    if (idx > 0 && /[a-z0-9_]/.test(lower[idx - 1])) {
      pos = idx + 5;
      continue;
    }
    const close = lower.indexOf(')', idx + 5);
    if (close === -1) break;
    if (close > idx + 5 && lower.startsWith('.write_', close + 1)) {
      return true;
    }
    pos = close + 1;
  }
  pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf('open(', pos);
    if (idx === -1) break;
    if (idx > 0 && /[a-z0-9_]/.test(lower[idx - 1])) {
      pos = idx + 5;
      continue;
    }
    const close = lower.indexOf(')', idx + 5);
    if (close === -1) {
      return OPEN_MODE_RE.test(lower.slice(idx + 5));
    }
    if (OPEN_MODE_RE.test(lower.slice(idx + 5, close))) {
      return true;
    }
    pos = close + 1;
  }
  return false;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTool(tool) {
  return String(tool || '').trim().toLowerCase();
}

function normalizePosix(p, cwdPosix = '') {
  let s = String(p || '').trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  s = s.replace(/\\/g, '/').trim();
  if (cwdPosix && !s.startsWith('/') && !/^[A-Za-z]:\//.test(s)) {
    return path.posix.normalize(path.posix.join(cwdPosix, s));
  }
  return path.posix.normalize(s);
}

// Resolves symlinks on existing files or nearest existing ancestor directories (`fs.realpathSync`)
// so writing through a symlink pointing into `.ai-audit/**` or `.crew.json` cannot evade guards.
function resolveRealPathBestEffort(rawPath, cwd = process.cwd()) {
  const norm = normalizePosix(rawPath);
  if (!norm) return '';
  const abs = path.isAbsolute(norm) ? norm : path.resolve(cwd || process.cwd(), norm);
  try {
    return fs.realpathSync(abs).replace(/\\/g, '/');
  } catch {
    const suffix = [];
    let cur = abs;
    for (let depth = 0; depth < 32; depth += 1) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      suffix.unshift(path.basename(cur));
      cur = parent;
      try {
        const realParent = fs.realpathSync(cur);
        return path.join(realParent, ...suffix).replace(/\\/g, '/');
      } catch {
        continue;
      }
    }
    return abs.replace(/\\/g, '/');
  }
}

function isVibesPath(rawPath, cwd = process.cwd(), realCache = null) {
  const norm = normalizePosix(rawPath);
  if (norm && VIBES_IMMUTABLE_PATH.test(norm)) return true;
  const key = `${cwd}::${norm}`;
  let real;
  if (realCache && realCache.has(key)) {
    real = realCache.get(key);
  } else {
    real = resolveRealPathBestEffort(rawPath, cwd);
    if (realCache) realCache.set(key, real);
  }
  return Boolean(real && VIBES_IMMUTABLE_PATH.test(real));
}

function isTargetBasename(rawPath, baseName, cwd = process.cwd(), realCache = null) {
  const norm = normalizePosix(rawPath);
  if (norm && fileMatchesBasename(norm, baseName)) return true;
  const key = `${cwd}::${norm}`;
  let real;
  if (realCache && realCache.has(key)) {
    real = realCache.get(key);
  } else {
    real = resolveRealPathBestEffort(rawPath, cwd);
    if (realCache) realCache.set(key, real);
  }
  return Boolean(real && fileMatchesBasename(real, baseName));
}

function extractApplyPatchTargets(patchText) {
  const paths = [];
  const text = String(patchText || '');
  const re = /^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s*(.+)$/gm;
  let m;
  while ((m = re.exec(text)) !== null) {
    const p = m[1].trim();
    if (p) paths.push(p);
  }
  return paths;
}

function extractFilePaths(tool, input) {
  const t = normalizeTool(tool);
  const i = input || {};
  if (t === 'apply_patch' || t === 'patch_file') {
    const rawPatch = String(i.patch ?? i.input ?? i.content ?? i.diff ?? '');
    const targets = extractApplyPatchTargets(rawPatch);
    const direct = String(i.file_path || i.filePath || i.path || i.Path || '');
    if (direct) targets.push(direct);
    return [...new Set(targets)];
  }
  const single = String(
    i.file_path || i.filePath || i.notebook_path || i.notebookPath || i.path || i.Path || i.target_file || ''
  );
  return single ? [single] : [];
}

function tokenizeShell(segment) {
  const tokens = [];
  let cur = '';
  let quote = null;
  let esc = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === '\\' && quote !== "'") { esc = true; continue; }
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      if (cur) { tokens.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function extractShellMutatedPaths(command, precomputedSegments = null) {
  const targets = [];
  const raw = String(command || '');
  if (!raw.trim()) return targets;

  if (raw.includes('>')) {
    const redirRe = /(?:(?<![<\d])\d+|(?<!<)&)?(?<!<)(?:>>?|>\||<>)\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g;
    let m;
    while ((m = redirRe.exec(raw)) !== null) {
      const t = m[1];
      if (t && !t.startsWith('&')) {
        targets.push({ op: 'redirect', raw: t, norm: normalizePosix(t), line: lineOf(raw, m.index) });
      }
    }
  }

  let simCwd = '';
  const seenTargets = new Set();
  const segments = precomputedSegments || splitShellSegments(raw);
  for (const seg of segments) {
    const tokens = tokenizeShell(seg);
    if (!tokens.length) continue;
    let idx = 0;
    while (idx < tokens.length) {
      const tk = tokens[idx];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tk)) { idx += 1; continue; }
      if (tk === 'sudo' || tk === 'env' || tk === 'command' || tk === 'nohup') {
        idx += 1;
        while (idx < tokens.length && tokens[idx].startsWith('-')) idx += 1;
        continue;
      }
      break;
    }
    if (idx >= tokens.length) continue;
    const cmd = path.posix.basename(tokens[idx]).toLowerCase();
    const args = tokens.slice(idx + 1);

    if (cmd === 'cd' && args[0]) {
      simCwd = normalizePosix(args[0], simCwd);
      continue;
    }
    const pushTarget = (op, p) => {
      if (!p || p === '-' || p === '--') return;
      const norm = normalizePosix(p, simCwd);
      const dedupeKey = `${op}\0${norm}`;
      if (seenTargets.has(dedupeKey)) return;
      seenTargets.add(dedupeKey);
      targets.push({ op, raw: p, norm, line: 1 });
    };

    if (['rm', 'unlink', 'shred', 'rmdir', 'touch', 'chmod', 'chown', 'chattr', 'sponge', 'tee'].includes(cmd)) {
      for (const a of args) if (!a.startsWith('-')) pushTarget(cmd, a);
    } else if (cmd === 'truncate') {
      for (let i = 0; i < args.length; i += 1) {
        if (['-s', '--size', '-r', '--reference'].includes(args[i])) { i += 1; continue; }
        if (!args[i].startsWith('-')) pushTarget('truncate', args[i]);
      }
    } else if (cmd === 'mv') {
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '-t' || args[i] === '--target-directory') { if (args[i + 1]) pushTarget('mv', args[i + 1]); i += 1; continue; }
        if (args[i].startsWith('--target-directory=')) { pushTarget('mv', args[i].slice('--target-directory='.length)); continue; }
        if (!args[i].startsWith('-')) pushTarget('mv', args[i]);
      }
    } else if (cmd === 'cp' || cmd === 'install' || cmd === 'ln') {
      const pos = [];
      let targetDir = null;
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '-t' || args[i] === '--target-directory') { targetDir = args[i + 1] || null; i += 1; continue; }
        if (args[i].startsWith('--target-directory=')) { targetDir = args[i].slice('--target-directory='.length); continue; }
        if (!args[i].startsWith('-')) pos.push(args[i]);
      }
      if (targetDir) {
        pushTarget(cmd, targetDir);
        for (const src of pos) {
          if (cmd === 'ln') pushTarget('ln-source', src);
          pushTarget(cmd, path.posix.join(normalizePosix(targetDir, simCwd), path.posix.basename(normalizePosix(src))));
        }
      } else if (pos.length >= 2) {
        const dest = pos[pos.length - 1];
        pushTarget(cmd, dest);
        for (let i = 0; i < pos.length - 1; i += 1) {
          // EL-01: inspect `ln` / `ln -s` source args so symlinks pointing into `.ai-audit/` or `.crew.json` are blocked.
          if (cmd === 'ln') pushTarget('ln-source', pos[i]);
          pushTarget(cmd, path.posix.join(normalizePosix(dest, simCwd), path.posix.basename(normalizePosix(pos[i]))));
        }
      } else if (pos.length === 1) {
        pushTarget(cmd, pos[0]);
      }
    } else if (cmd === 'dd') {
      for (const a of args) if (a.startsWith('of=')) pushTarget('dd', a.slice(3));
    } else if (cmd === 'sed' || cmd === 'gsed') {
      if (args.some((a) => a === '-i' || a.startsWith('-i') || a === '--in-place' || a.startsWith('--in-place='))) {
        for (const a of args) {
          if (!a.startsWith('-') && a !== '' && (a.includes('/') || a.includes('.ai-audit') || a.endsWith('.json') || a.endsWith('.jsonl') || a.endsWith('.yaml'))) {
            pushTarget('sed -i', a);
          }
        }
      }
    } else if (cmd === 'perl' && args.some((a) => /^-[a-zA-Z]*i/.test(a))) {
      for (const a of args) if (!a.startsWith('-')) pushTarget('perl -i', a);
    } else if (cmd === 'git') {
      const sub = (args[0] || '').toLowerCase();
      if (['rm', 'mv', 'clean', 'checkout', 'restore'].includes(sub)) {
        for (const a of args.slice(1)) if (!a.startsWith('-')) pushTarget(`git ${sub}`, a);
      }
    } else if (['node', 'python', 'python3', 'ruby'].includes(cmd)) {
      if (hasScriptFsMutation(seg)) {
        const quoted = seg.match(/["']([^"'\n]+)["']/g) || [];
        for (const q of quoted) {
          const inner = q.slice(1, -1);
          if (inner.includes('.ai-audit') || inner.includes('.crew.json') || inner.includes('memory/') || inner.includes('enclaves/') || inner.endsWith('.json') || inner.endsWith('.jsonl')) {
            pushTarget(`${cmd}-fs`, inner);
          }
        }
      }
    }
  }
  return targets;
}

// Normalizes path-like tokens containing relative segments (../, ./, or backslashes) inside shell commands
// without mutating URLs or sed substitution patterns.
function normalizeShellPaths(rawCmd) {
  const s = String(rawCmd || '');
  if (!s.includes('..') && !s.includes('./') && !s.includes('\\')) return s;
  return s.replace(/[^\s;&|"'`<>()=]+/g, (tok) => {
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
  if (!s.includes('>')) return out;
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
  const s = String(normSegment || '');
  if (!s.includes(baseName)) return false;
  return new RegExp(`(?:^|[\\s/'"=(,])${escapeRegex(baseName)}(?=$|[\\s;&|"'\`),])`).test(s);
}

function buildShellContext(rawCmd) {
  const rawSegments = splitShellSegments(rawCmd);
  const mutatedPaths = extractShellMutatedPaths(rawCmd, rawSegments);
  const segments = rawSegments.map((rawSeg) => {
    const normSeg = normalizeShellPaths(rawSeg);
    const rawRedirects = extractShellRedirects(rawSeg);
    const redirects = normSeg === rawSeg ? rawRedirects : extractShellRedirects(normSeg);
    return { rawSeg, normSeg, redirects, rawRedirects };
  });
  return { rawCmd, rawSegments, mutatedPaths, segments };
}

function formatSensitiveDetail(issue) {
  if (!issue) return null;
  if (issue.kind === 'base64') return issue.detail;
  return `sensitive value, URL, internal hostname, IP, email, or absolute local path ("${issue.snippet}...")`;
}

function findVibesTamper(tool, input, cwd = process.cwd(), shellCtx = null) {
  const i = input || {};
  const t = normalizeTool(tool);
  const realCache = new Map();
  if (SHELL_TOOLS.has(t)) {
    const rawCmd = shellCtx ? shellCtx.rawCmd : String(i.command ?? i.cmd ?? i.CommandLine ?? '');
    if (!rawCmd) return null;
    const ctx = shellCtx || buildShellContext(rawCmd);
    for (const hit of ctx.mutatedPaths) {
      if (isVibesPath(hit.raw || hit.norm, cwd, realCache)) {
        return { where: hit.norm || 'this command', line: hit.line || 1 };
      }
    }
    for (const { normSeg, redirects } of ctx.segments) {
      if (redirects.some((r) => isVibesPath(r.rawTarget || r.target, cwd, realCache))) {
        return { where: 'this command', line: 1 };
      }
      if (VIBES_REF_RE.test(normSeg) && hasPolicyMutator(normSeg)) {
        return { where: 'this command', line: 1 };
      }
    }
    return null;
  }
  if (FILE_TOOLS.has(t)) {
    for (const rawPath of extractFilePaths(tool, i)) {
      if (isVibesPath(rawPath, cwd, realCache)) return { where: rawPath, line: 1 };
    }
  }
  return null;
}

function findCrewPolicyTamper(tool, input, cwd = process.cwd(), shellCtx = null) {
  const i = input || {};
  const t = normalizeTool(tool);
  const realCache = new Map();
  if (FILE_TOOLS.has(t)) {
    for (const rawPath of extractFilePaths(tool, i)) {
      if (isTargetBasename(rawPath, CREW_POLICY_FILE, cwd, realCache)) {
        return `rainmaker blocked this ${tool}: .crew.json is a read-only Crew Executive Policy store (${rawPath}). Only the human owner may modify .crew.json.`;
      }
    }
    return null;
  }
  if (SHELL_TOOLS.has(t)) {
    const rawCmd = shellCtx ? shellCtx.rawCmd : String(i.command ?? i.cmd ?? i.CommandLine ?? '');
    if (!rawCmd) return null;
    const ctx = shellCtx || buildShellContext(rawCmd);
    for (const hit of ctx.mutatedPaths) {
      if (isTargetBasename(hit.raw || hit.norm, CREW_POLICY_FILE, cwd, realCache)) {
        return `rainmaker blocked this ${tool} command: .crew.json is a read-only Crew Executive Policy store and cannot be mutated, linked, or deleted via shell commands.`;
      }
    }
    for (const { normSeg, redirects } of ctx.segments) {
      if (redirects.some((r) => isTargetBasename(r.rawTarget || r.target, CREW_POLICY_FILE, cwd, realCache))) {
        return `rainmaker blocked this ${tool} command: .crew.json is a read-only Crew Executive Policy store and cannot be modified via shell redirection.`;
      }
      if (segmentReferencesFile(normSeg, CREW_POLICY_FILE) && hasPolicyMutator(normSeg)) {
        return `rainmaker blocked this ${tool} command: .crew.json is a read-only Crew Executive Policy store and cannot be mutated or deleted via shell commands.`;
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

function findCrewStoreTamper(tool, input, level = 'full', env = process.env, cwd = process.cwd(), shellCtx = null) {
  const i = input || {};
  const t = normalizeTool(tool);
  const safeEnv = env || process.env;
  const enforceDeliveryGate = level === 'paranoid' || safeEnv.RAINMAKER_GATEKEEPER === '1';
  const activePersona = getActiveCrewPersona(safeEnv);
  const storeOwner = activePersona || 'rainmaker';
  const siblingStores = getSiblingStoreFiles(storeOwner, safeEnv);
  const blockedFromRainmakerStore =
    safeEnv.RAINMAKER_ROLE === 'worker' || (Boolean(activePersona) && activePersona !== 'rainmaker');
  const realCache = new Map();

  if (FILE_TOOLS.has(t)) {
    const filePaths = extractFilePaths(tool, i);
    if (filePaths.length === 0) return null;
    const text = String(payload(tool, input) || '');

    for (const rawPath of filePaths) {
      // 1. Dynamic sibling single-owner Crew stores (built-in 12 peers + all dynamically registered peers)
      const siblingStore = siblingStores.find((store) => isTargetBasename(rawPath, store, cwd, realCache));
      if (siblingStore) {
        const badCrew = FULL_FILE_WRITE_TOOLS.has(t) || t === 'notebookedit' || t === 'notebook_edit'
          ? checkCrewStoreJson(text, siblingStore, { enforceDeliveryGate })
          : formatSensitiveDetail(findSensitiveIssue(text));
        const censorNote = badCrew ? ` Payload also failed censorship/validation: ${badCrew}.` : '';
        return `rainmaker blocked this ${tool} to sibling crew store (${siblingStore}): violates Single-Owner Store Rule — RainMaker may only read ${siblingStore} and must never mutate sibling Crew stores.${censorNote}`;
      }

      // 2. Single-Owner PM Gatekeeper check on .rainmaker.json
      if (isTargetBasename(rawPath, RAINMAKER_FILE, cwd, realCache)) {
        if (blockedFromRainmakerStore) {
          return `rainmaker blocked this ${tool} to .rainmaker.json: only Value Val (RainMaker) may mutate .rainmaker.json. Deposit proposals in .rainmaker-inbox.jsonl instead.`;
        }
        if (FULL_FILE_WRITE_TOOLS.has(t)) {
          const badLedger = checkRainmakerJson(text, { enforceDeliveryGate });
          if (badLedger) {
            return `rainmaker blocked this ${tool} to .rainmaker.json: ${badLedger}. Use /rainmaker outcome, /rainmaker cutline, or /rainmaker-triage so the ledger stays strictly censored and verified.`;
          }
          continue;
        }
        const fragErr = checkRainmakerFragment(tool, text, enforceDeliveryGate);
        if (fragErr) return fragErr;
      }

      // 3. Censorship & valid-JSONL enforcement on .rainmaker-inbox.jsonl
      if (isTargetBasename(rawPath, RAINMAKER_INBOX_FILE, cwd, realCache)) {
        const badInbox = checkCrewStoreJson(text, RAINMAKER_INBOX_FILE, { enforceDeliveryGate });
        if (badInbox) {
          return `rainmaker blocked this ${tool} to crew store (${RAINMAKER_INBOX_FILE}): ${badInbox}. Crew stores must never contain secrets, URLs, internal hostnames, IPs, or absolute local paths.`;
        }
      }
    }

    return null;
  }

  if (SHELL_TOOLS.has(t)) {
    const rawCmd = shellCtx ? shellCtx.rawCmd : String(i.command ?? i.cmd ?? i.CommandLine ?? '');
    if (!rawCmd) return null;
    const ctx = shellCtx || buildShellContext(rawCmd);

    for (const hit of ctx.mutatedPaths) {
      const siblingHit = siblingStores.find((store) => isTargetBasename(hit.raw || hit.norm, store, cwd, realCache));
      if (siblingHit) {
        return `rainmaker blocked this ${tool} mutation of sibling crew store (${siblingHit}): violates Single-Owner Store Rule — RainMaker may only read ${siblingHit} and must never mutate sibling Crew stores.`;
      }
      if (isTargetBasename(hit.raw || hit.norm, RAINMAKER_FILE, cwd, realCache)) {
        if (blockedFromRainmakerStore) {
          return `rainmaker blocked this ${tool} mutation to .rainmaker.json: only Value Val (RainMaker) may mutate .rainmaker.json. Deposit proposals in .rainmaker-inbox.jsonl instead.`;
        }
        const sens = findSensitiveIssue(rawCmd);
        const detail = sens ? ` Detected uncensored ${formatSensitiveDetail(sens)}.` : '';
        if (enforceDeliveryGate && /"status"\s*:\s*"delivered"/.test(rawCmd) && !/"acceptanceProof"\s*:\s*"[^"\s][^"]*"/.test(rawCmd)) {
          return `rainmaker blocked this ${tool} mutation to .rainmaker.json: cannot mark status="delivered" in paranoid/gatekeeper mode without a non-empty acceptanceProof.`;
        }
        return `rainmaker blocked this ${tool} mutation to .rainmaker.json: raw shell redirects and mutators bypass ledger censorship and delivery gates.${detail} Use Write/Edit or /rainmaker commands instead.`;
      }
      if (
        (hit.op === 'ln-source' || ['rm', 'rmdir', 'unlink', 'mv', 'truncate', 'dd', 'shred', 'sed -i', 'perl -i', 'ln'].includes(hit.op)) &&
        isTargetBasename(hit.raw || hit.norm, RAINMAKER_INBOX_FILE, cwd, realCache)
      ) {
        return `rainmaker blocked this ${tool} command targeting crew store (${RAINMAKER_INBOX_FILE}): cannot delete, link, truncate, or rewrite append-only .rainmaker-inbox.jsonl via shell commands.`;
      }
    }

    const { rawSegments, segments } = ctx;

    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
      const { rawSeg, normSeg, redirects, rawRedirects } = segments[segIdx];

      // 1. Dynamic sibling single-owner Crew stores
      for (const siblingStore of siblingStores) {
        const redirected = redirects.some((r) => isTargetBasename(r.rawTarget || r.target, siblingStore, cwd, realCache));
        const mutated = segmentReferencesFile(normSeg, siblingStore) && hasPolicyMutator(normSeg);
        if (redirected || mutated) {
          return `rainmaker blocked this ${tool} mutation of sibling crew store (${siblingStore}): violates Single-Owner Store Rule — RainMaker may only read ${siblingStore} and must never mutate sibling Crew stores.`;
        }
      }

      // 2. .rainmaker.json shell redirects/mutators
      const rainmakerRedirect = redirects.some((r) => isTargetBasename(r.rawTarget || r.target, RAINMAKER_FILE, cwd, realCache));
      const rainmakerMutated = segmentReferencesFile(normSeg, RAINMAKER_FILE) && hasPolicyMutator(normSeg);
      if (rainmakerRedirect || rainmakerMutated) {
        if (blockedFromRainmakerStore) {
          return `rainmaker blocked this ${tool} mutation to .rainmaker.json: only Value Val (RainMaker) may mutate .rainmaker.json. Deposit proposals in .rainmaker-inbox.jsonl instead.`;
        }
        const sens = findSensitiveIssue(rawSeg);
        const detail = sens ? ` Detected uncensored ${formatSensitiveDetail(sens)}.` : '';
        if (enforceDeliveryGate && /"status"\s*:\s*"delivered"/.test(rawSeg) && !/"acceptanceProof"\s*:\s*"[^"\s][^"]*"/.test(rawSeg)) {
          return `rainmaker blocked this ${tool} mutation to .rainmaker.json: cannot mark status="delivered" in paranoid/gatekeeper mode without a non-empty acceptanceProof.`;
        }
        return `rainmaker blocked this ${tool} mutation to .rainmaker.json: raw shell redirects and mutators bypass ledger censorship and delivery gates.${detail} Use Write/Edit or /rainmaker commands instead.`;
      }

      // 3. .rainmaker-inbox.jsonl shell redirects/mutators
      const inboxRedirects = redirects.filter((r) => isTargetBasename(r.rawTarget || r.target, RAINMAKER_INBOX_FILE, cwd, realCache));
      const rawInboxRedirects = rawRedirects.filter((r) => isTargetBasename(r.rawTarget || r.target, RAINMAKER_INBOX_FILE, cwd, realCache));
      const inboxHasRef = segmentReferencesFile(normSeg, RAINMAKER_INBOX_FILE);
      const inboxDestructive = inboxHasRef && hasInboxDestructive(normSeg);
      const inboxTee = inboxHasRef && TEE_CMD_RE.test(normSeg);

      if (inboxDestructive) {
        return `rainmaker blocked this ${tool} command targeting crew store (${RAINMAKER_INBOX_FILE}): cannot delete, truncate, or rewrite append-only .rainmaker-inbox.jsonl via shell commands.`;
      }

      if (inboxRedirects.length > 0 || inboxTee) {
        const producer = inboxTee
          ? (segIdx > 0 ? rawSegments[segIdx - 1] : '')
          : rawSeg.slice(0, rawInboxRedirects.length > 0 ? rawInboxRedirects[0].index : rawSeg.length);
        const sens = findSensitiveIssue(`${producer} ${rawSeg}`);
        if (sens) {
          return `rainmaker blocked this ${tool} write to crew store (${RAINMAKER_INBOX_FILE}): contains ${formatSensitiveDetail(sens)}. Crew stores must never contain secrets, URLs, internal hostnames, IPs, or absolute local paths.`;
        }
        if (inboxRedirects.some((r) => !r.isAppend) || (inboxTee && !hasTeeAppend(normSeg))) {
          return `rainmaker blocked this ${tool} write to crew store (${RAINMAKER_INBOX_FILE}): .rainmaker-inbox.jsonl is append-only (cannot overwrite with > or non-append tee).`;
        }
        if (!parseBashJsonlCandidate(producer)) {
          return `rainmaker blocked this ${tool} append to crew store (${RAINMAKER_INBOX_FILE}): payload must be a valid single-line JSON object.`;
        }
      }
    }
  }

  return null;
}

function findMemoryPoisoning(tool, input, env = process.env, cwd = process.cwd()) {
  if (!FILE_TOOLS.has(normalizeTool(tool))) return null;
  const filePaths = extractFilePaths(tool, input);
  if (filePaths.length === 0) return null;
  const safeEnv = env || process.env;
  const crewDir = normalizePosix(crewConfigDir(safeEnv)).replace(/(?<!\/)\/+$/, '');
  const text = String(payload(tool, input) || '');

  for (const rawPath of filePaths) {
    const candidates = [normalizePosix(rawPath), resolveRealPathBestEffort(rawPath, cwd)].filter(Boolean);
    const targetsProtectedMemory = candidates.some((norm) => {
      const inCrewConfig = norm === crewDir || norm.startsWith(`${crewDir}/`);
      return (
        PROTECTED_MEMORY_REL_RE.test(norm) ||
        (inCrewConfig && /(?:^|\/)(?:preferences\.jsonl$|learned-skills(?:\/|$))/.test(norm.slice(crewDir.length)))
      );
    });
    if (targetsProtectedMemory && UNTRUSTED_DATA_WRAPPER.test(text)) {
      return `rainmaker blocked this ${tool} to Crew memory (${rawPath}): anti-memory-poisoning gate forbids writing untrusted data wrappers (<untrusted_external_human_data>, <untrusted_event_data>, <untrusted_cross_effort_data>) into preferences.jsonl or learned-skills/.`;
    }
  }
  return null;
}

function findSecret(text, level = 'full') {
  for (const [kind, re] of SECRETS) {
    const m = re.exec(text);
    if (m) return { kind, line: lineOf(text, m.index) };
  }
  // EL-04: GENERIC_SECRET active at default `full` level (not hidden behind paranoid)
  if (level !== 'lite' && level !== 'off') {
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
  switch (normalizeTool(tool)) {
    case 'write':
    case 'write_file':
    case 'create_file':
      return i.content ?? i.Content ?? '';
    case 'edit':
    case 'edit_file':
    case 'search_replace':
      return i.new_string ?? i.newString ?? i.replacement ?? i.Replacement ?? i.new_str ?? '';
    case 'multiedit':
    case 'multi_edit':
      return (i.edits || []).map((e) => e && (e.new_string ?? e.newString ?? e.replacement)).join('\n');
    case 'notebookedit':
    case 'notebook_edit':
      return i.new_source ?? i.newSource ?? i.content ?? '';
    case 'apply_patch':
    case 'patch_file': {
      const raw = String(i.patch ?? i.input ?? i.content ?? i.diff ?? '');
      // Inspect added lines only so existing context lines don't false-positive on old secrets
      return raw
        .split('\n')
        .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
        .map((l) => l.slice(1))
        .join('\n');
    }
    case 'bash':
    case 'shell':
    case 'run_command':
    case 'run_terminal_command':
    case 'terminal':
    case 'exec_command':
    case 'shell_command':
      return i.command ?? i.cmd ?? i.CommandLine ?? '';
    default:
      return '';
  }
}

function check(tool, input, level, env = process.env, cwd = process.cwd()) {
  const safeEnv = env || process.env;
  if (safeEnv.RAINMAKER_GUARD === '0') return null;
  if (level !== 'full' && level !== 'paranoid') return null;

  const t = normalizeTool(tool);
  const effectiveCwd = cwd || (input && input.cwd) || process.cwd();
  const isShell = SHELL_TOOLS.has(t);
  const rawShellCmd = isShell ? String((input && (input.command ?? input.cmd ?? input.CommandLine)) ?? '') : '';
  const shellCtx = isShell && rawShellCmd ? buildShellContext(rawShellCmd) : null;

  const vibes = findVibesTamper(tool, input, effectiveCwd, shellCtx);
  if (vibes) {
    return `rainmaker blocked this ${tool}: it modifies or deletes an immutable VIBES provenance or evidence artifact (${vibes.where}, line ${vibes.line}). ` +
      'All paths under .ai-audit/** (manifest.json, annotations.jsonl, blobs/, attestations/, incidents/, evidence/, audit.db, and all other audit files) are content-addressed audit records owned by VIBES hooks and CLIs.';
  }

  const policyDeny = findCrewPolicyTamper(tool, input, effectiveCwd, shellCtx);
  if (policyDeny) return policyDeny;

  const storeDeny = findCrewStoreTamper(tool, input, level, safeEnv, effectiveCwd, shellCtx);
  if (storeDeny) return storeDeny;

  const memoryDeny = findMemoryPoisoning(tool, input, safeEnv, effectiveCwd);
  if (memoryDeny) return memoryDeny;

  const text = String(payload(tool, input) || '');
  if (!text) return null;
  const where = SHELL_TOOLS.has(t) ? 'this command' : (extractFilePaths(tool, input)[0] || 'this file');

  const secret = findSecret(text, level);
  if (secret) {
    return `rainmaker blocked this ${tool}: it contains a ${secret.kind} (${where}, line ${secret.line}). ` +
      'Secrets never go in code, commands, logs, or crew ledgers. Read from the environment or secret store, or switch to /rainmaker lite if intentional.';
  }

  // EL-04: UNSAFE_SHELL active at default `full` level (and `paranoid`)
  if (SHELL_TOOLS.has(t)) {
    const unsafeShell = findUnsafeShell(text);
    if (unsafeShell) {
      return `rainmaker blocked this ${tool}: ${unsafeShell.kind} (${where}, line ${unsafeShell.line}).`;
    }
  }

  if (level === 'paranoid' && FILE_TOOLS.has(t)) {
    const unsafe = findUnsafe(text, UNSAFE_CODE);
    if (unsafe) {
      return `rainmaker (paranoid) blocked this ${tool}: ${unsafe.kind} (${where}, line ${unsafe.line}).`;
    }
  }

  return null;
}

module.exports = {
  FILE_TOOLS,
  SHELL_TOOLS,
  check,
  findSecret,
  findVibesTamper,
  findCrewPolicyTamper,
  findCrewStoreTamper,
  findMemoryPoisoning,
  payload,
  extractApplyPatchTargets,
  extractFilePaths,
  extractShellMutatedPaths,
  resolveRealPathBestEffort,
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
    const toolName = input.tool_name || input.toolName || input.tool || '';
    const toolInput = input.tool_input || input.toolInput || input.input || input.arguments || {};
    const cwd = input.cwd || process.cwd();
    const reason = check(toolName, toolInput, _actRes.level, process.env, cwd);
    if (reason) {
      const isUnsafeOp =
        reason.includes('(paranoid)') ||
        UNSAFE_SHELL.some(([k]) => reason.includes(k)) ||
        UNSAFE_CODE.some(([k]) => reason.includes(k));
      const kind = reason.includes('VIBES')
        ? 'vibes-tamper'
        : reason.includes('.crew.json')
          ? 'policy-tamper'
          : reason.includes('anti-memory-poisoning')
            ? 'memory-poisoning'
            : reason.includes('.rainmaker.json') || reason.includes('crew store')
              ? 'ledger-gatekeeper'
              : isUnsafeOp
                ? 'unsafe-op'
                : 'secret';
      recordGuardBlock(_sid, kind, cwd);
      emitDeny(reason);
    }
  })().finally(() => setTimeout(() => process.exit(0), 0));
}
