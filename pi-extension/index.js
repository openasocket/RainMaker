// RainMaker (Value Val) native extension for Pi and Oh My Pi (omp).
// Renders live TUI status indicator, registers /rainmaker (/val) and /rainmaker-* commands,
// and injects active RainMaker gates, .rainmaker.json outcome & cutline, Crew context, and memory digest.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  LEVELS,
  DEFAULT_LEVEL,
  normalizeLevel,
  normalizePersona,
  personaLabel,
  defaultLevel,
  defaultPersona,
  readGuardStats,
  rules,
  detectCrewEnsemble,
  formatEnsembleRules,
} = require('../hooks/lib.js');
const {
  readLedger,
  writeLedger,
  triageInbox,
  deliverBacklogItem,
  readCrewPeerStores,
  formatCrewContext,
  formatLedgerContext,
  formatTaskEnvelope,
  computeRoiSummary,
} = require('../hooks/ledger.js');
const {
  buildMemoryInjection,
  inspectMemory,
  pinMemory,
  editMemory,
  forgetMemory,
  resetMemory,
} = require('../hooks/memory.js');

export function parseRainmakerCommand(rawInput, currentLevel = DEFAULT_LEVEL) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return currentLevel && currentLevel !== 'off'
      ? { type: 'status' }
      : { type: 'set-level', level: DEFAULT_LEVEL };
  }
  const parts = trimmed.split(/\s+/);
  const verb = parts[0].toLowerCase();
  if (verb === 'status') return { type: 'status' };
  if (verb === 'triage') return { type: 'triage' };
  if (verb === 'roi') return { type: 'roi' };
  if (verb === 'crew') return { type: 'crew' };
  if (verb === 'outcome') return { type: 'outcome', value: trimmed.slice(7).trim() };
  if (verb === 'northstar') return { type: 'northstar', value: trimmed.slice(9).trim() };
  if (verb === 'cutline') return { type: 'cutline', value: trimmed.slice(7).trim() };
  if (verb === 'budget') return { type: 'budget', value: trimmed.slice(6).trim() };
  if (verb === 'spec') return { type: 'spec', id: trimmed.slice(4).trim().split(/\s+/)[0] || '' };
  if (verb === 'deliver') {
    const after = trimmed.slice(7).trim();
    if (!after) return { type: 'deliver', id: '', acceptanceProof: '' };
    const dm = after.match(/^(\S+)(?:\s+([\s\S]+))?$/);
    return {
      type: 'deliver',
      id: dm ? dm[1] : '',
      acceptanceProof: dm && dm[2] ? dm[2].trim() : '',
    };
  }
  if (verb === 'memory') {
    const after = trimmed.slice(6).trim();
    if (!after) return { type: 'memory', op: 'inspect', id: '', text: '' };
    const mParts = after.split(/\s+/);
    const op = mParts[0].toLowerCase();
    if (op === 'inspect') return { type: 'memory', op: 'inspect', id: '', text: '' };
    if (op === 'reset') return { type: 'memory', op: 'reset', id: '', text: '' };
    if (op === 'pin' || op === 'forget') return { type: 'memory', op, id: mParts[1] || '', text: '' };
    if (op === 'edit') {
      const restEdit = after.slice(4).trim();
      const em = restEdit.match(/^(\S+)(?:\s+([\s\S]+))?$/);
      return {
        type: 'memory',
        op: 'edit',
        id: em ? em[1] : '',
        text: em && em[2] ? em[2].trim() : '',
      };
    }
    return { type: 'invalid' };
  }
  if (verb === 'persona') {
    const p = normalizePersona(parts[1]);
    return p ? { type: 'persona', value: p } : { type: 'invalid' };
  }
  const directPersona = normalizePersona(verb);
  if (directPersona && parts.length === 1) return { type: 'persona', value: directPersona };
  if (verb === 'share') {
    const toggle = (parts[1] || '').toLowerCase();
    return toggle === 'on' || toggle === 'off' ? { type: 'share', value: toggle } : { type: 'invalid' };
  }
  const normalized = normalizeLevel(verb);
  return normalized ? { type: 'set-level', level: normalized } : { type: 'invalid' };
}

export default function registerRainmakerPi(host) {
  let activeLevel = defaultLevel();
  let agentBusy = false;

  function renderStatusStrip(ctx) {
    const ui = ctx?.ui;
    if (!ui?.setStatus) return;
    if (activeLevel === 'off') {
      ui.setStatus('rainmaker', undefined);
      return;
    }
    let paint = (_tone, text) => text;
    try {
      if (ui.theme && typeof ui.theme.fg === 'function') paint = (t, s) => ui.theme.fg(t, s);
    } catch {
      return;
    }
    const cfg = readLedger(process.cwd());
    const persona = (cfg && cfg.persona) || defaultPersona();
    const { inboxPending } = readCrewPeerStores(process.cwd());
    const guard = readGuardStats();
    const dot = agentBusy ? paint('accent', '●') : paint('dim', '○');
    const badge = `${dot} 🎯 ${paint('muted', `rainmaker(${persona}):`)} ${paint('text', activeLevel.toUpperCase())}`;
    const details = [];
    if (cfg && cfg.activeOutcome) details.push(cfg.activeOutcome.slice(0, 24));
    if (inboxPending > 0) details.push(`📥 ${inboxPending} inbox`);
    if (guard && guard.total > 0) details.push(`🛡️ ${guard.total} blocked`);
    const suffix = details.length ? paint('muted', ` · ${details.join(' · ')}`) : '';
    ui.setStatus('rainmaker', badge + suffix);
  }

  const commandSpec = {
    description: 'Configure RainMaker level (lite|full|paranoid|off), persona, outcome, northstar, cutline, budget, triage, spec, deliver, memory, roi, crew, or git sharing',
    getArgumentCompletions: (prefix) => {
      const p = String(prefix || '').trimStart();
      return [
        ...LEVELS,
        'ultra',
        'off',
        'status',
        'persona valentino',
        'persona valentina',
        'outcome ',
        'northstar ',
        'cutline ',
        'budget ',
        'triage',
        'spec ',
        'deliver ',
        'memory inspect',
        'memory pin ',
        'memory edit ',
        'memory forget ',
        'memory reset',
        'roi',
        'crew',
        'share on',
        'share off',
      ]
        .filter((opt) => opt.startsWith(p))
        .map((value) => ({ value, label: value }));
    },
    handler: async (args, ctx) => {
      const cwd = process.cwd();
      const cmd = parseRainmakerCommand(args, activeLevel);
      if (cmd.type === 'status') {
        const cfg = readLedger(cwd);
        const pName = personaLabel((cfg && cfg.persona) || defaultPersona());
        ctx?.ui?.notify?.(`RainMaker [${activeLevel}] • ${pName} • outcome: ${(cfg && cfg.activeOutcome) || 'unset'}`, 'info');
        return;
      }
      if (cmd.type === 'set-level') {
        activeLevel = cmd.level;
        host.appendEntry?.('rainmaker-level', { level: activeLevel });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`RainMaker level switched to ${activeLevel}.`, 'info');
        return;
      }
      if (cmd.type === 'persona') {
        const saved = writeLedger(cwd, { persona: cmd.value });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`RainMaker persona switched to ${personaLabel(saved.persona)}.`, 'info');
        return;
      }
      if (cmd.type === 'outcome') {
        if (!cmd.value) {
          const cfg = readLedger(cwd);
          ctx?.ui?.notify?.(`RainMaker active outcome: ${(cfg && cfg.activeOutcome) || 'unset'}`, 'info');
          return;
        }
        const saved = writeLedger(cwd, { activeOutcome: cmd.value });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Saved activeOutcome: ${saved.activeOutcome}`, 'info');
        return;
      }
      if (cmd.type === 'northstar') {
        if (!cmd.value) {
          const cfg = readLedger(cwd);
          ctx?.ui?.notify?.(`RainMaker northStar: ${(cfg && cfg.northStar) || 'unset'}`, 'info');
          return;
        }
        const saved = writeLedger(cwd, { northStar: cmd.value });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Saved northStar: ${saved.northStar}`, 'info');
        return;
      }
      if (cmd.type === 'cutline') {
        const cfg = readLedger(cwd);
        if (!cmd.value) {
          ctx?.ui?.notify?.(`RainMaker cutline: ${(cfg && cfg.cutline && cfg.cutline.join(' | ')) || 'unset'}`, 'info');
          return;
        }
        const items = cmd.value.split(/[;|]/).map((s) => s.trim()).filter(Boolean);
        const existing = (cfg && Array.isArray(cfg.cutline)) ? cfg.cutline : [];
        const saved = writeLedger(cwd, { cutline: [...existing, ...items] });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Updated cutline (${saved.cutline.length} items).`, 'info');
        return;
      }
      if (cmd.type === 'budget') {
        const cfg = readLedger(cwd);
        if (!cmd.value) {
          const cap = cfg ? cfg.budgetCapUsd : 25.0;
          ctx?.ui?.notify?.(`RainMaker budget cap: $${cap.toFixed(2)}`, 'info');
          return;
        }
        const cleaned = String(cmd.value).replace(/[^0-9.]/g, '');
        const num = cleaned ? Number(cleaned) : NaN;
        if (!Number.isFinite(num) || num < 0) {
          ctx?.ui?.notify?.('Usage: /rainmaker budget <usd> (non-negative number)', 'warning');
          return;
        }
        const saved = writeLedger(cwd, { budgetCapUsd: num });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Saved budgetCapUsd: $${saved.budgetCapUsd.toFixed(2)}`, 'info');
        return;
      }
      if (cmd.type === 'triage') {
        const res = triageInbox(cwd, { persist: true });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Triaged inbox: ${res.promoted.length} promoted, ${res.deferred.length} deferred.`, 'info');
        return;
      }
      if (cmd.type === 'spec') {
        const cfg = readLedger(cwd);
        const backlog = (cfg && Array.isArray(cfg.approvedBacklog)) ? cfg.approvedBacklog : [];
        let target = null;
        if (cmd.id) {
          const lower = cmd.id.toLowerCase();
          target = backlog.find((b) => b && (b.id === cmd.id || String(b.id || '').toLowerCase() === lower));
          if (!target) {
            ctx?.ui?.notify?.(`RainMaker spec: backlog item "${cmd.id}" not found.`, 'warning');
            return;
          }
        } else {
          target = backlog.find((b) => b && b.status !== 'delivered' && b.status !== 'cut' && b.status !== 'deferred')
            || backlog.find((b) => b && b.status !== 'delivered')
            || backlog[0]
            || null;
        }
        if (!target) {
          if (cfg && cfg.activeOutcome) {
            const envText = formatTaskEnvelope({
              id: 'VAL-01',
              priority: 'P1',
              budgetUsd: cfg.budgetCapUsd,
              outcome: cfg.activeOutcome,
              cutline: cfg.cutline,
            });
            ctx?.ui?.notify?.(envText, 'info');
            return;
          }
          ctx?.ui?.notify?.('RainMaker spec: no approved backlog item or activeOutcome set.', 'warning');
          return;
        }
        const envText = formatTaskEnvelope({
          id: target.id,
          priority: target.priority,
          budgetUsd: cfg ? cfg.budgetCapUsd : 25.0,
          assignedTo: target.assignedTo,
          outcome: target.title,
          cutline: cfg && Array.isArray(cfg.cutline) && cfg.cutline.length ? cfg.cutline : undefined,
          acceptanceProof: target.acceptanceProof,
        });
        ctx?.ui?.notify?.(envText, 'info');
        return;
      }
      if (cmd.type === 'deliver') {
        if (!cmd.id || !cmd.acceptanceProof) {
          ctx?.ui?.notify?.('Usage: /rainmaker deliver <task-id> <acceptanceProof>', 'warning');
          return;
        }
        try {
          const res = deliverBacklogItem(cwd, cmd.id, cmd.acceptanceProof);
          renderStatusStrip(ctx);
          ctx?.ui?.notify?.(
            `Delivered ${res.item.id}: ${res.item.title} (${res.item.acceptanceProof}) · inbox resolved: ${res.inboxResolved}`,
            'info'
          );
        } catch (err) {
          ctx?.ui?.notify?.(`RainMaker deliver failed: ${err.message}`, 'warning');
        }
        return;
      }
      if (cmd.type === 'memory') {
        try {
          if (cmd.op === 'inspect') {
            ctx?.ui?.notify?.(inspectMemory().formatted, 'info');
            return;
          }
          if (cmd.op === 'pin') {
            if (!cmd.id) {
              ctx?.ui?.notify?.('Usage: /rainmaker memory pin <id>', 'warning');
              return;
            }
            const updated = pinMemory(cmd.id);
            ctx?.ui?.notify?.(
              updated ? `Pinned memory ${updated.id} [${updated.bucket}].` : `Memory record "${cmd.id}" not found.`,
              updated ? 'info' : 'warning'
            );
            return;
          }
          if (cmd.op === 'edit') {
            if (!cmd.id || !cmd.text) {
              ctx?.ui?.notify?.('Usage: /rainmaker memory edit <id> <text>', 'warning');
              return;
            }
            const updated = editMemory(cmd.id, cmd.text);
            ctx?.ui?.notify?.(
              updated ? `Updated memory ${updated.id}: ${updated.summary.slice(0, 80)}` : `Memory record "${cmd.id}" not found.`,
              updated ? 'info' : 'warning'
            );
            return;
          }
          if (cmd.op === 'forget') {
            if (!cmd.id) {
              ctx?.ui?.notify?.('Usage: /rainmaker memory forget <id>', 'warning');
              return;
            }
            const res = forgetMemory(cmd.id);
            ctx?.ui?.notify?.(
              res.removed ? `Forgotten memory ${res.id} (${res.bucket}).` : `Memory record "${cmd.id}" not found.`,
              res.removed ? 'info' : 'warning'
            );
            return;
          }
          if (cmd.op === 'reset') {
            const res = resetMemory();
            ctx?.ui?.notify?.(`Reset RainMaker memory (${res.classification}): cleared ${res.removedFiles.length} file(s).`, 'info');
            return;
          }
        } catch (err) {
          ctx?.ui?.notify?.(`RainMaker memory ${cmd.op} failed: ${err.message}`, 'warning');
          return;
        }
      }
      if (cmd.type === 'roi') {
        const roi = computeRoiSummary(cwd);
        ctx?.ui?.notify?.(
          `RainMaker ROI · Spend: $${roi.totalSpendUsd.toFixed(2)} / $${roi.budgetCapUsd.toFixed(2)} (${roi.withinBudget ? 'WITHIN' : 'OVER'}) · Delivered: ${roi.deliveredCount} (${roi.pendingCount} pending) · VV/$: ${roi.vvPerDollar} · Local $0: ${roi.localControlPlaneTokens}t (saved ${roi.harnessTokensSaved}t) · Churn 0VV: ${roi.churnCappedCount} · Cost/Outcome: $${roi.costPerOutcomeUsd.toFixed(2)} · VIBES Incidents: ${roi.vibesIncidents}`,
          'info'
        );
        return;
      }
      if (cmd.type === 'crew') {
        const crewSummary = formatCrewContext(cwd) || 'No sibling Crew Universe stores initialized in this workspace yet.';
        ctx?.ui?.notify?.(crewSummary, 'info');
        return;
      }
      if (cmd.type === 'share') {
        const shared = cmd.value === 'on';
        writeLedger(cwd, { shared });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Git sharing of .rainmaker.json ${shared ? 'enabled' : 'disabled (moved local)'}.`, 'info');
        return;
      }
      ctx?.ui?.notify?.(
        'Usage: /rainmaker [lite|full|paranoid|off|persona valentino|valentina|outcome <val>|northstar <val>|cutline <val>|budget <usd>|triage|spec [id]|deliver <id> <proof>|memory [inspect|pin|edit|forget|reset]|roi|crew|share on|off]',
        'warning'
      );
    },
  };

  host.registerCommand('rainmaker', commandSpec);
  host.registerCommand('val', commandSpec);

  for (const skillCmd of ['rainmaker-market', 'rainmaker-triage', 'rainmaker-spec', 'rainmaker-roi', 'rainmaker-memory']) {
    host.registerCommand(skillCmd, {
      description: `Run /skill:${skillCmd}`,
      handler: (args, ctx) => {
        const trimmed = String(args || '').trim();
        const prompt = trimmed ? `/skill:${skillCmd} ${trimmed}` : `/skill:${skillCmd}`;
        if (ctx?.isIdle?.() === false) {
          host.sendUserMessage(prompt, { expandPromptTemplates: true, deliverAs: 'followUp' });
        } else {
          host.sendUserMessage(prompt, { expandPromptTemplates: true });
        }
      },
    });
  }

  host.on('session_start', async (_evt, ctx) => {
    activeLevel = defaultLevel();
    renderStatusStrip(ctx);
  });

  host.on('agent_start', async (_evt, ctx) => {
    agentBusy = true;
    renderStatusStrip(ctx);
  });

  host.on('agent_end', async (_evt, ctx) => {
    agentBusy = false;
    renderStatusStrip(ctx);
  });

  host.on('before_agent_start', async (evt) => {
    if (!activeLevel || activeLevel === 'off') {
      if (evt?.systemPromptOptions?.sections) delete evt.systemPromptOptions.sections.rainmaker;
      return;
    }
    const cwd = process.cwd();
    const cfg = readLedger(cwd);
    const persona = (cfg && cfg.persona) || defaultPersona();
    const ensembleInfo = detectCrewEnsemble('rainmaker', cwd, process.env);
    const parts = [formatEnsembleRules(rules(activeLevel, persona), ensembleInfo)];
    try {
      const ledgerCtx = formatLedgerContext(cwd, process.env, { includeCrewPeers: ensembleInfo.isEnsembleLeader });
      if (ledgerCtx) parts.push(ledgerCtx);
    } catch {}
    try {
      const query = cfg ? `${cfg.activeOutcome || ''} ${cfg.northStar || ''}`.trim() : '';
      const memDigest = buildMemoryInjection({ env: process.env, maxTokens: 600, limit: 8, query });
      if (memDigest) parts.push(memDigest);
    } catch {}
    const bundle = parts.join('\n\n');
    if (evt?.systemPromptOptions?.sections && typeof evt.systemPromptOptions.sections === 'object') {
      evt.systemPromptOptions.sections.rainmaker = bundle;
      return;
    }
    if (Array.isArray(evt?.systemPrompt)) {
      return { systemPrompt: [...evt.systemPrompt, bundle] };
    }
    const prefix = evt?.systemPrompt ? `${evt.systemPrompt}\n\n` : '';
    return { systemPrompt: `${prefix}${bundle}` };
  });
}
