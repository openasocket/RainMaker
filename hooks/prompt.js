'use strict';
// UserPromptSubmit:
//   - "/rainmaker <level>", "/val <level>", "$rainmaker <level>", "@rainmaker <level>", and "stop rainmaker" change this session's level.
//   - "/rainmaker persona [valentino|valentina]" (or "/valentino", "/valentina") switches between Value-Based Valentino and Value-Based Valentina.
//   - "/rainmaker outcome [text]" views or saves the active user/market outcome in .rainmaker.json.
//   - "/rainmaker northstar [text]" views or saves the northStar in .rainmaker.json.
//   - "/rainmaker cutline [text]" views or appends/sets the explicit scope cutline in .rainmaker.json.
//   - "/rainmaker budget [usd]" views or sets budgetCapUsd in .rainmaker.json.
//   - "/rainmaker triage" (or "/rainmaker-triage") drains .rainmaker-inbox.jsonl, computes ValueScore, and promotes top items.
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
  emitContext,
  rules,
} = require('./lib');
const {
  readLedger,
  writeLedger,
  triageInbox,
  computeRoiSummary,
  formatCrewContext,
  formatLedgerContext,
} = require('./ledger');

function parseCommand(prompt) {
  const raw = String(prompt || '').trim();
  const p = raw.toLowerCase();
  if (/^(stop rainmaker|rainmaker off|val off)\b/.test(p)) return 'off';
  if (/^[/@$](?:rainmaker(?::rainmaker)?|val|valentino|valentina)-triage(?:\s|$)/i.test(raw)) return { action: 'triage' };
  if (/^[/@$](?:rainmaker(?::rainmaker)?|val|valentino|valentina)-roi(?:\s|$)/i.test(raw)) return { action: 'roi' };
  if (/^[/@$]valentino(?:\s*)$/i.test(raw)) return { action: 'persona', value: 'valentino' };
  if (/^[/@$]valentina(?:\s*)$/i.test(raw)) return { action: 'persona', value: 'valentina' };

  const m = raw.match(/^[/@$](?:rainmaker(?::rainmaker)?|val|valentino|valentina)(?:\s+([\s\S]+))?$/i);
  if (!m) return null;
  if (!m[1]) return 'on';

  const rest = m[1].trim();
  const tokens = rest.split(/\s+/);
  const sub = tokens[0].toLowerCase();

  if (tokens.length === 1) {
    const lvl = normalizeLevel(sub);
    if (lvl) return lvl;
    const per = normalizePersona(sub);
    if (per) return { action: 'persona', value: per };
    if (sub === 'triage') return { action: 'triage' };
    if (sub === 'roi') return { action: 'roi' };
    if (sub === 'crew') return { action: 'crew' };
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
  if (sub === 'share') {
    const mode = tokens[1].toLowerCase();
    return mode === 'on' || mode === 'off' ? { action: 'share', value: mode } : 'unknown';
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

  if (cmd.action === 'roi') {
    const roi = computeRoiSummary(cwd, env);
    return `RAINMAKER Outcome & Token ROI Scorecard:\n` +
      `Spend: $${roi.totalSpendUsd.toFixed(2)} / $${roi.budgetCapUsd.toFixed(2)} cap (${roi.withinBudget ? 'WITHIN BUDGET' : 'OVER BUDGET'}) · Cache Savings: $${roi.cacheSavingsUsd.toFixed(2)} · Agent Hours: ${roi.agentHours}h\n` +
      `Outcomes Delivered: ${roi.deliveredCount} (${roi.pendingCount} pending) · Cost/Outcome: $${roi.costPerOutcomeUsd.toFixed(2)} · Net LOC: +${roi.linesAdded} / -${roi.linesRemoved}\n\n` +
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

async function main() {
  const input = await readInput();
  const cmd = parseCommand(input.prompt);
  if (!cmd) return;
  const id = input.session_id;
  const cwd = input.cwd || process.cwd();
  const current = readLevel(id);
  const cfg = readLedger(cwd);
  const persona = (cfg && cfg.persona) || defaultPersona();

  if (typeof cmd === 'object' && cmd.action) {
    emitContext('UserPromptSubmit', handleSubcommand(cmd, cwd));
    return;
  }

  if (cmd === 'unknown') {
    emitContext(
      'UserPromptSubmit',
      `RAINMAKER: unknown command or level. Use lite, full, paranoid, off, persona valentino|valentina, outcome <text>, cutline <text>, budget <usd>, triage, roi, crew, or share on|off. Level stays ${current}.`
    );
    return;
  }

  const next = cmd === 'on' ? (current === 'off' ? 'full' : current) : cmd;
  writeLevel(id, next);
  emitContext(
    'UserPromptSubmit',
    next === 'off'
      ? 'RAINMAKER MODE OFF for this session. Confirm in one short line.'
      : `RAINMAKER level is now ${next}. Confirm in one short line.\n\n${rules(next, persona)}`
  );
}

module.exports = { parseCommand, handleSubcommand };

if (require.main === module) main().finally(() => setTimeout(() => process.exit(0), 0));
