'use strict';
const _act = require('./activation');
// UserPromptSubmit:
//   - "/rainmaker <level>", "/val <level>", "$rainmaker <level>", "@rainmaker <level>", and "stop rainmaker" change this session's level.
//   - "/rainmaker persona [valentino|valentina]" (or "/valentino", "/valentina") switches between Value-Based Valentino and Value-Based Valentina.
//   - "/rainmaker outcome [text]" views or saves the active user/market outcome in .rainmaker.json.
//   - "/rainmaker northstar [text]" views or saves the northStar in .rainmaker.json.
//   - "/rainmaker cutline [text]" views or appends/sets the explicit scope cutline in .rainmaker.json.
//   - "/rainmaker budget [usd]" views or sets budgetCapUsd in .rainmaker.json.
//   - "/rainmaker triage" (or "/rainmaker-triage") drains .rainmaker-inbox.jsonl, computes ValueScore, and promotes top items.
//   - "/rainmaker spec [id]" (or "/rainmaker-spec [id]") emits a canonical [RAINMAKER-TASK] wire envelope.
//   - "/rainmaker deliver <id> <acceptanceProof>" marks an approved backlog item delivered, resolves inbox, records vv_accepted GRPO, and syncs telemetry.
//   - "/rainmaker memory [inspect|pin <id>|edit <id> <text>|forget <id>|reset]" (or "/rainmaker-memory ...") inspects or manages Unified $CREW_CONFIG_DIR 3-Tier Memory.
//   - "/rainmaker roi" (or "/rainmaker-roi") computes token/dollar spend vs. verified outcomes in .rainmaker.json.
//   - "/rainmaker crew" shows active 13-Persona Crew Universe peer stores.
//   - "/rainmaker share [on|off]" toggles git sharing of .rainmaker.json.

const {
  readInput,
  readLevel,
  writeLevel,
  normalizeLevel,
  normalizePersona,
  personaLabel,
  defaultPersona,
  stateDir,
  emitContext,
  rules,
  defaultLevel,
} = require('./lib');
const {
  detectCrewEnsemble,
  shouldDeferSessionStart,
  matchesPersonaIntent,
  isPersonaHydrated,
  markPersonaHydrated,
  clearPersonaHydrated,
} = require('./ensemble');
const { buildFullRainmakerContext } = require('./session-start');
const {
  readLedger,
  writeLedger,
  triageInbox,
  deliverBacklogItem,
  computeRoiSummary,
  formatCrewContext,
  formatLedgerContext,
  formatTaskEnvelope,
} = require('./ledger');
const {
  inspectMemory,
  pinMemory,
  editMemory,
  forgetMemory,
  resetMemory,
} = require('./memory');

function parseMemoryArgs(rawArgs) {
  const rest = String(rawArgs || '').trim();
  if (!rest) return { action: 'memory', op: 'inspect', id: '', text: '' };
  const tokens = rest.split(/\s+/);
  const op = tokens[0].toLowerCase();
  if (op === 'inspect') return { action: 'memory', op: 'inspect', id: '', text: '' };
  if (op === 'reset') return { action: 'memory', op: 'reset', id: '', text: '' };
  if (op === 'pin' || op === 'forget') {
    return { action: 'memory', op, id: tokens[1] || '', text: '' };
  }
  if (op === 'edit') {
    const afterOp = rest.slice(op.length).trim();
    const m = afterOp.match(/^(\S+)(?:\s+([\s\S]+))?$/);
    return {
      action: 'memory',
      op: 'edit',
      id: m ? m[1] : '',
      text: m && m[2] ? m[2].trim() : '',
    };
  }
  return 'unknown';
}

function parseCommand(prompt) {
  const raw = String(prompt || '').trim();
  const p = raw.toLowerCase();
  if (/^(stop rainmaker|rainmaker off|val off)\b/.test(p)) return 'off';
  if (/^[/@$](?:rainmaker(?::rainmaker)?|val|valentino|valentina)-triage(?:\s|$)/i.test(raw)) return { action: 'triage' };
  if (/^[/@$](?:rainmaker(?::rainmaker)?|val|valentino|valentina)-roi(?:\s|$)/i.test(raw)) return { action: 'roi' };
  const specAlias = raw.match(/^[/@$](?:rainmaker(?::rainmaker)?|val|valentino|valentina)-spec(?:\s+([\s\S]+))?$/i);
  if (specAlias) return { action: 'spec', id: (specAlias[1] || '').trim().split(/\s+/)[0] || '' };
  const memAlias = raw.match(/^[/@$](?:rainmaker(?::rainmaker)?|val|valentino|valentina)-memory(?:\s+([\s\S]+))?$/i);
  if (memAlias) return parseMemoryArgs(memAlias[1] || '');
  if (/^[/@$]valentino(?:\s*)$/i.test(raw)) return { action: 'persona', value: 'valentino' };
  if (/^[/@$]valentina(?:\s*)$/i.test(raw)) return { action: 'persona', value: 'valentina' };

  const m = raw.match(/^[/@$](?:rainmaker(?::rainmaker)?|val|valentino|valentina)(?:\s+([\s\S]+))?$/i);
  if (!m) return null;
  if (!m[1]) return 'on';

  const rest = m[1].trim();
  const tokens = rest.split(/\s+/);
  const sub = tokens[0].toLowerCase();

  if (tokens.length === 1) {
    if (sub === 'on' || sub === 'enable') return 'on';
    if (sub === 'disable') return 'off';
    if (sub === 'status') return { action: 'status' };
    const lvl = normalizeLevel(sub);
    if (lvl) return lvl;
    const per = normalizePersona(sub);
    if (per) return { action: 'persona', value: per };
    if (sub === 'triage') return { action: 'triage' };
    if (sub === 'roi') return { action: 'roi' };
    if (sub === 'crew') return { action: 'crew' };
    if (sub === 'spec') return { action: 'spec', id: '' };
    if (sub === 'deliver') return { action: 'deliver', id: '', acceptanceProof: '' };
    if (sub === 'memory') return { action: 'memory', op: 'inspect', id: '', text: '' };
    if (sub === 'outcome') return { action: 'outcome', value: '' };
    if (sub === 'northstar') return { action: 'northstar', value: '' };
    if (sub === 'cutline') return { action: 'cutline', value: '' };
    if (sub === 'budget') return { action: 'budget', value: '' };
    if (sub === 'persona') return { action: 'persona', value: '' };
    if (sub === 'share') return { action: 'share', value: '' };
    return 'unknown';
  }

  if (sub === 'persona') {
    const per = normalizePersona(tokens[1]);
    return per ? { action: 'persona', value: per } : 'unknown';
  }
  if (sub === 'outcome') return { action: 'outcome', value: rest.slice(7).trim() };
  if (sub === 'northstar') return { action: 'northstar', value: rest.slice(9).trim() };
  if (sub === 'cutline') return { action: 'cutline', value: rest.slice(7).trim() };
  if (sub === 'budget') return { action: 'budget', value: rest.slice(6).trim() };
  if (sub === 'triage') return { action: 'triage' };
  if (sub === 'roi') return { action: 'roi' };
  if (sub === 'crew') return { action: 'crew' };
  if (sub === 'spec') return { action: 'spec', id: rest.slice(4).trim().split(/\s+/)[0] || '' };
  if (sub === 'deliver') {
    const after = rest.slice(7).trim();
    const dm = after.match(/^(\S+)(?:\s+([\s\S]+))?$/);
    return {
      action: 'deliver',
      id: dm ? dm[1] : '',
      acceptanceProof: dm && dm[2] ? dm[2].trim() : '',
    };
  }
  if (sub === 'memory') return parseMemoryArgs(rest.slice(6).trim());
  if (sub === 'share') {
    const mode = tokens[1].toLowerCase();
    return mode === 'on' || mode === 'off' ? { action: 'share', value: mode } : 'unknown';
  }
  const _lvlHead = normalizeLevel(sub);
  if (_lvlHead && _lvlHead !== 'off' && tokens.length >= 2) {
    return { action: 'oneshot', level: _lvlHead, prompt: rest.slice(tokens[0].length).trim() };
  }
  if (tokens.length >= 2) {
    return { action: 'oneshot', prompt: rest };
  }
  return 'unknown';
}

function handleSubcommand(cmd, cwd, env = process.env) {
  if (cmd.action === 'persona') {
    const cfg = readLedger(cwd, env);
    if (!cmd.value) {
      const cur = (cfg && cfg.persona) || defaultPersona(env);
      return `RAINMAKER persona is currently ${personaLabel(cur)}. Toggle with /rainmaker persona valentino|valentina. Confirm in one short line.`;
    }
    const saved = writeLedger(cwd, { persona: cmd.value }, env);
    return `RAINMAKER persona switched to ${personaLabel(saved.persona)} (${saved.shared ? '.rainmaker.json, shared' : 'local'}). Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'outcome') {
    if (!cmd.value) {
      const cfg = readLedger(cwd, env);
      const cur = (cfg && cfg.activeOutcome) || 'unset';
      return `RAINMAKER activeOutcome: ${cur}. Set with /rainmaker outcome <measurable user outcome>. Confirm in one short line.`;
    }
    const saved = writeLedger(cwd, { activeOutcome: cmd.value }, env);
    return `RAINMAKER activeOutcome saved (${saved.shared ? '.rainmaker.json, shared' : 'local'}): "${saved.activeOutcome}". Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'northstar') {
    if (!cmd.value) {
      const cfg = readLedger(cwd, env);
      const cur = (cfg && cfg.northStar) || 'unset';
      return `RAINMAKER northStar: ${cur}. Set with /rainmaker northstar <statement>. Confirm in one short line.`;
    }
    const saved = writeLedger(cwd, { northStar: cmd.value }, env);
    return `RAINMAKER northStar saved (${saved.shared ? '.rainmaker.json, shared' : 'local'}): "${saved.northStar}". Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'cutline') {
    const cfg = readLedger(cwd, env);
    if (!cmd.value) {
      const cur = cfg && Array.isArray(cfg.cutline) && cfg.cutline.length ? cfg.cutline.join(' | ') : 'unset';
      return `RAINMAKER scope cutline [Do NOT Build]: ${cur}. Add or replace items with /rainmaker cutline <item1; item2>. Confirm in one short line.`;
    }
    const items = cmd.value.split(/[;|]/).map((s) => s.trim()).filter(Boolean);
    const existing = (cfg && Array.isArray(cfg.cutline)) ? cfg.cutline : [];
    const saved = writeLedger(cwd, { cutline: [...existing, ...items] }, env);
    return `RAINMAKER scope cutline updated (${saved.shared ? '.rainmaker.json, shared' : 'local'}): ${saved.cutline.join(' | ')}. Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'budget') {
    const cfg = readLedger(cwd, env);
    if (!cmd.value) {
      const cap = cfg ? cfg.budgetCapUsd : 25.0;
      return `RAINMAKER budget cap: $${cap.toFixed(2)}. Set with /rainmaker budget <usd>. Confirm in one short line.`;
    }
    const num = Number(String(cmd.value).replace(/[^0-9.]/g, ''));
    const saved = writeLedger(cwd, { budgetCapUsd: Number.isFinite(num) && num >= 0 ? num : 25.0 }, env);
    return `RAINMAKER budget cap saved: $${saved.budgetCapUsd.toFixed(2)}. Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'triage') {
    const res = triageInbox(cwd, { persist: true, env });
    if (res.ranked.length === 0) {
      return `RAINMAKER Inbox Triage: 0 pending proposals in .rainmaker-inbox.jsonl.\n\n${formatLedgerContext(cwd, env)}`;
    }
    const rows = res.ranked
      .slice(0, 8)
      .map((r) => `- ${r.id} [${r.priority} · score=${r.valueScore === Infinity ? 'INF' : r.valueScore}] (${r.from}/${r.kind}${r.boundary ? ` @ ${r.boundary}` : ''}): ${r.summary}`)
      .join('\n');
    return `RAINMAKER Inbox Triage complete: ${res.promoted.length} promoted to .rainmaker.json, ${res.deferred.length} deferred.\n${rows}\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'spec') {
    const cfg = readLedger(cwd, env);
    const backlog = (cfg && Array.isArray(cfg.approvedBacklog)) ? cfg.approvedBacklog : [];
    let target = null;
    if (cmd.id) {
      const lower = cmd.id.toLowerCase();
      target = backlog.find((b) => b && (b.id === cmd.id || String(b.id || '').toLowerCase() === lower));
      if (!target) {
        return `RAINMAKER spec: backlog item "${cmd.id}" not found in .rainmaker.json. Run /rainmaker triage or check approvedBacklog.`;
      }
    } else {
      target = backlog.find((b) => b && b.status !== 'delivered' && b.status !== 'cut' && b.status !== 'deferred')
        || backlog.find((b) => b && b.status !== 'delivered')
        || backlog[0]
        || null;
    }

    if (!target) {
      if (cfg && cfg.activeOutcome) {
        return formatTaskEnvelope({
          id: 'VAL-01',
          priority: 'P1',
          budgetUsd: cfg.budgetCapUsd,
          outcome: cfg.activeOutcome,
          cutline: cfg.cutline,
        });
      }
      return 'RAINMAKER spec: no approved backlog item or activeOutcome found in .rainmaker.json. Set one with /rainmaker outcome <text> or run /rainmaker triage.';
    }

    return formatTaskEnvelope({
      id: target.id,
      priority: target.priority,
      budgetUsd: cfg ? cfg.budgetCapUsd : 25.0,
      assignedTo: target.assignedTo,
      outcome: target.title,
      cutline: cfg && Array.isArray(cfg.cutline) && cfg.cutline.length ? cfg.cutline : undefined,
      acceptanceProof: target.acceptanceProof,
    });
  }

  if (cmd.action === 'deliver') {
    if (!cmd.id || !cmd.acceptanceProof) {
      return 'RAINMAKER deliver failed: usage /rainmaker deliver <task-id> <acceptanceProof>. A non-empty acceptanceProof is required.';
    }
    try {
      const res = deliverBacklogItem(cwd, cmd.id, cmd.acceptanceProof, { env });
      return `RAINMAKER Outcome Delivered: ${res.item.id} ("${res.item.title}") marked delivered at ${res.item.deliveredAtIso}.\n` +
        `Acceptance Proof: ${res.item.acceptanceProof} · Inbox Resolved: ${res.inboxResolved} · GRPO vv_accepted: ${res.grpoRecorded ? 'recorded' : 'skipped'}\n\n` +
        `${formatLedgerContext(cwd, env)}`;
    } catch (err) {
      return `RAINMAKER deliver failed: ${err.message}`;
    }
  }

  if (cmd.action === 'memory') {
    try {
      if (cmd.op === 'inspect') {
        return inspectMemory({ env }).formatted;
      }
      if (cmd.op === 'pin') {
        if (!cmd.id) return 'RAINMAKER memory pin requires a record id or skill slug: /rainmaker memory pin <id>.';
        const updated = pinMemory(cmd.id, { env });
        return updated
          ? `RAINMAKER memory pinned: ${updated.id} [${updated.bucket}] ("${updated.summary.slice(0, 100)}"). Confirm in one short line.`
          : `RAINMAKER memory: record "${cmd.id}" not found.`;
      }
      if (cmd.op === 'edit') {
        if (!cmd.id || !cmd.text) return 'RAINMAKER memory edit requires an id and replacement text: /rainmaker memory edit <id> <text>.';
        const updated = editMemory(cmd.id, cmd.text, { env });
        return updated
          ? `RAINMAKER memory updated: ${updated.id} [${updated.bucket}] -> "${updated.summary.slice(0, 100)}". Confirm in one short line.`
          : `RAINMAKER memory: record "${cmd.id}" not found.`;
      }
      if (cmd.op === 'forget') {
        if (!cmd.id) return 'RAINMAKER memory forget requires a record id or skill slug: /rainmaker memory forget <id>.';
        const res = forgetMemory(cmd.id, { env });
        return res.removed
          ? `RAINMAKER memory forgotten: ${res.id} removed from ${res.bucket}. Confirm in one short line.`
          : `RAINMAKER memory: record "${cmd.id}" not found.`;
      }
      if (cmd.op === 'reset') {
        const res = resetMemory({ env });
        return `RAINMAKER memory reset (${res.classification}): cleared ${res.removedFiles.length} file(s). Confirm in one short line.`;
      }
    } catch (err) {
      return `RAINMAKER memory ${cmd.op} failed: ${err.message}`;
    }
    return 'RAINMAKER memory: use inspect, pin <id>, edit <id> <text>, forget <id>, or reset.';
  }

  if (cmd.action === 'roi') {
    const roi = computeRoiSummary(cwd, env);
    return `RAINMAKER Outcome & Token ROI Scorecard:\n` +
      `Spend: $${roi.totalSpendUsd.toFixed(2)} / $${roi.budgetCapUsd.toFixed(2)} cap (${roi.withinBudget ? 'WITHIN BUDGET' : 'OVER BUDGET'}) · Cache Savings: $${roi.cacheSavingsUsd.toFixed(2)} · Agent Hours: ${roi.agentHours}h\n` +
      `Outcomes Delivered: ${roi.deliveredCount} (${roi.pendingCount} pending) · Cost/Outcome: $${roi.costPerOutcomeUsd.toFixed(2)} · VV/$: ${roi.vvPerDollar} · Net LOC: +${roi.linesAdded} / -${roi.linesRemoved} · VIBES Incidents: ${roi.vibesIncidents}\n` +
      `Local Control Plane ($0.00): ${roi.localControlPlaneTokens} tok · Frontier Harness Saved: ${roi.harnessTokensSaved} tok · Churn-Capped (0 VV): ${roi.churnCappedCount} · DECISIONS.md: ${roi.decisionsLogged}\n\n` +
      `${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'crew') {
    const crewSummary = formatCrewContext(cwd) || 'No sibling Crew Universe stores (.headhoncho.json, .propellerhead.json, .neckbeard.json, .hipster.json, .edgelord.json, etc.) initialized in this workspace yet.';
    return `RAINMAKER (Value Val) Crew Universe Status:\n${crewSummary}\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'share') {
    if (!cmd.value) {
      const cfg = readLedger(cwd, env);
      const shared = !cfg || cfg.shared !== false;
      return `RAINMAKER sharing is currently ${shared ? 'ON (stored in .rainmaker.json for git commit)' : 'OFF (stored locally in ~/.config/rainmaker/projects/ and excluded via .git/info/exclude)'}. Toggle with /rainmaker share on|off. Confirm in one short line.`;
    }
    const shared = cmd.value === 'on';
    writeLedger(cwd, { shared }, env);
    return shared
      ? `RAINMAKER sharing enabled: sanitized value ledger written to .rainmaker.json (ready to commit to git). Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`
      : 'RAINMAKER sharing disabled: .rainmaker.json moved to local storage (~/.config/rainmaker/projects/) and added to .git/info/exclude. Confirm in one short line.';
  }

  return '';
}


function _buildActivationFullContext(input, env, ensembleInfo, level) {
  try {
    const ss = require('./session-start');
    if (typeof ss.buildFullContext === 'function') {
      const out = ss.buildFullContext(input, env, ensembleInfo, level);
      if (out) return typeof out === 'string' ? out : (typeof out.text === 'string' ? out.text : '');
    }
    if (typeof ss.buildSessionStartContext === 'function') {
      const out = ss.buildSessionStartContext(input, { ...(env || process.env), RAINMAKER_LEVEL: level });
      if (out) return typeof out === 'string' ? out : (typeof out.text === 'string' ? out.text : '');
    }
    if (typeof ss.buildSessionContext === 'function') {
      const out = ss.buildSessionContext(input, { ...(env || process.env), RAINMAKER_LEVEL: level });
      if (out) return typeof out === 'string' ? out : (typeof out.text === 'string' ? out.text : '');
    }
  } catch { /* fallback to rules */ }
  try {
    return typeof formatEnsembleRules === 'function'
      ? formatEnsembleRules(rules(level), ensembleInfo)
      : rules(level);
  } catch {
    return '';
  }
}

function _handleActivatedPrompt(input, env = process.env) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const safeEnv = env || process.env;
  const promptText = String(safeInput.prompt || '');
  const sessionId = safeInput.session_id || safeInput.sessionId || '';
  const cwd = safeInput.cwd || process.cwd();
  const sDir = typeof stateDir === 'function' ? stateDir(safeEnv) : null;
  const ensembleInfo = detectCrewEnsemble('rainmaker', cwd, safeEnv);
  const isLeader = Boolean(ensembleInfo.isEnsembleLeader || !ensembleInfo.installedPeers || ensembleInfo.installedPeers.length <= 1);
  const defLvl = (typeof defaultLevel === 'function' && defaultLevel(safeEnv) !== 'off') ? defaultLevel(safeEnv) : 'full';

  // 1. Global /crew on | /crew off | /crew status toggle
  const crewCmd = _act.parseCrewCommand(promptText);
  if (crewCmd) {
    if (crewCmd.crewAction === 'on') {
      _act.writeCrewSessionState(sessionId, { enabled: true, level: crewCmd.level || defLvl }, safeEnv);
      _act.writePersonaSessionState('rainmaker', sessionId, { enabled: null, oneShot: false, oneShotLevel: null }, safeEnv, sDir);
      _act.clearHydrated('rainmaker', sessionId, sDir);
      return isLeader ? _act.formatCrewRosterBanner(ensembleInfo, crewCmd.level || defLvl) : '';
    }
    if (crewCmd.crewAction === 'off') {
      _act.writeCrewSessionState(sessionId, { enabled: false }, safeEnv);
      _act.writePersonaSessionState('rainmaker', sessionId, { enabled: false, level: 'off', oneShot: false }, safeEnv, sDir);
      _act.clearHydrated('rainmaker', sessionId, sDir);
      return isLeader
        ? 'CREW MODE OFF for this session. All personas returned to standby (use /<persona> <prompt> for one-shot tasks, /<persona> on to enable one persona, or /crew on to re-enable Crew). Confirm in one short line.'
        : '';
    }
    if (crewCmd.crewAction === 'status') {
      return isLeader ? _act.formatCrewStatusBanner(ensembleInfo, sessionId, safeEnv) : '';
    }
  }

  const cmd = parseCommand(promptText);
  const actBefore = _act.resolveActivation('rainmaker', sessionId, safeEnv, {
    personaStateDir: sDir,
    defaultLevelFn: typeof defaultLevel === 'function' ? defaultLevel : null,
  });

  // 2. Ordinary prompt (no /<persona> command)
  if (!cmd) {
    if (_act.isPersonaBranchSlash('rainmaker', ["val","valentino","valentina"], promptText)) {
      _act.writePersonaSessionState('rainmaker', sessionId, { oneShot: true, oneShotLevel: actBefore.active ? actBefore.level : defLvl }, safeEnv, sDir);
      return '';
    }
    _act.clearPersonaOneShot('rainmaker', sessionId, safeEnv, sDir);
    const act = _act.resolveActivation('rainmaker', sessionId, safeEnv, {
      personaStateDir: sDir,
      defaultLevelFn: typeof defaultLevel === 'function' ? defaultLevel : null,
    });
    if (!act.active) return '';
    if ((act.mode === 'crew' || act.mode === 'persona') && !_act.isHydrated('rainmaker', sessionId, sDir) && _act.matchesPersonaRelevance('rainmaker', promptText)) {
      _act.markHydrated('rainmaker', sessionId, sDir);
      return _buildActivationFullContext(safeInput, safeEnv, ensembleInfo, act.level);
    }
    return '';
  }

  // 3. One-shot ("onesie-twosie") task invocation: /<id> <prompt>
  if (typeof cmd === 'object' && cmd.action === 'oneshot') {
    const oneLevel = cmd.level || (actBefore.active ? actBefore.level : defLvl);
    _act.writePersonaSessionState('rainmaker', sessionId, { oneShot: true, oneShotLevel: oneLevel }, safeEnv, sDir);
    const fullCtx = _buildActivationFullContext(safeInput, safeEnv, ensembleInfo, oneLevel);
    return _act.formatOneShotHeader('RainMaker', 'rainmaker', oneLevel) + (fullCtx ? '\n\n' + fullCtx : '');
  }

  // 4. Status query: /<id> status
  if (typeof cmd === 'object' && cmd.action === 'status') {
    return _act.formatPersonaStatusLine('RainMaker', 'rainmaker', actBefore);
  }

  // 5. Known subcommands (map, load, memory, triage, verify, persona, share, etc.)
  if (typeof cmd === 'object' && cmd.action) {
    return null; // delegate to native main() subcommand handler
  }

  // 6. Explicit enable / disable / level switch
  if (cmd === 'off') {
    _act.writePersonaSessionState('rainmaker', sessionId, { enabled: false, level: 'off', oneShot: false }, safeEnv, sDir);
    _act.clearHydrated('rainmaker', sessionId, sDir);
    try { writeLevel(sessionId, 'off', safeEnv); } catch { /* best-effort */ }
    return 'RAINMAKER MODE OFF for this session (returned to standby). Confirm in one short line.';
  }
  if (cmd === 'on' || cmd === 'lite' || cmd === 'full' || cmd === 'paranoid') {
    const curLvl = actBefore.active ? actBefore.level : defLvl;
    const next = cmd === 'on' ? curLvl : cmd;
    _act.writePersonaSessionState('rainmaker', sessionId, { enabled: true, level: next, oneShot: false }, safeEnv, sDir);
    _act.markHydrated('rainmaker', sessionId, sDir);
    try { writeLevel(sessionId, next, safeEnv); } catch { /* best-effort */ }
    return null; // delegate to native main() to emit persona-flavored level confirmation + rules
  }

  return null;
}

async function main() {
  const input = await readInput();
  const _activatedOut = _handleActivatedPrompt(input, process.env);
  if (_activatedOut !== null) {
    if (_activatedOut) emitContext('UserPromptSubmit', _activatedOut);
    return;
  }
  const cmd = parseCommand(input.prompt);
  const id = input.session_id;
  const cwd = input.cwd || process.cwd();
  const current = readLevel(id);
  const sDir = stateDir();

  if (!cmd) {
    if (current === 'off') return;
    const ensembleInfo = detectCrewEnsemble('rainmaker', cwd, process.env);
    if (
      shouldDeferSessionStart(ensembleInfo, process.env) &&
      !isPersonaHydrated('rainmaker', id, sDir) &&
      matchesPersonaIntent('rainmaker', input.prompt)
    ) {
      markPersonaHydrated('rainmaker', id, sDir);
      const hydrated = buildFullRainmakerContext(input, process.env, ensembleInfo, current);
      if (hydrated) emitContext('UserPromptSubmit', hydrated);
    }
    return;
  }

  const cfg = readLedger(cwd);
  const persona = (cfg && cfg.persona) || defaultPersona();

  if (typeof cmd === 'object' && cmd.action) {
    markPersonaHydrated('rainmaker', id, sDir);
    emitContext('UserPromptSubmit', handleSubcommand(cmd, cwd));
    return;
  }

  if (cmd === 'unknown') {
    emitContext(
      'UserPromptSubmit',
      `RAINMAKER: unknown command or level. Use lite, full, paranoid, off, persona valentino|valentina, outcome <text>, northstar <text>, cutline <text>, budget <usd>, triage, spec [id], deliver <id> <proof>, memory [inspect|pin|edit|forget|reset], roi, crew, or share on|off. Level stays ${current}.`
    );
    return;
  }

  const next = cmd === 'on' ? (current === 'off' ? 'full' : current) : cmd;
  writeLevel(id, next);
  if (next === 'off') {
    clearPersonaHydrated('rainmaker', id, sDir);
  } else {
    markPersonaHydrated('rainmaker', id, sDir);
  }
  emitContext(
    'UserPromptSubmit',
    next === 'off'
      ? 'RAINMAKER MODE OFF for this session. Confirm in one short line.'
      : `RAINMAKER level is now ${next}. Confirm in one short line.\n\n${rules(next, persona)}`
  );
}

module.exports = { parseCommand, handleSubcommand };

if (require.main === module) main().finally(() => setTimeout(() => process.exit(0), 0));
