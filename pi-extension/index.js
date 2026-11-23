// RainMaker (Value Val) native extension for Pi and Oh My Pi (omp).
// Renders live TUI status indicator, registers /rainmaker (/val) and /rainmaker-* commands,
// and injects active RainMaker gates, .rainmaker.json outcome & cutline, and Crew context.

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
  readCrewPeerStores,
  formatLedgerContext,
} = require('../hooks/ledger.js');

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
  if (verb === 'cutline') return { type: 'cutline', value: trimmed.slice(7).trim() };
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
    description: 'Configure RainMaker level (lite|full|paranoid|off), persona (valentino|valentina), outcome, cutline, inbox triage, or git sharing',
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
        'cutline ',
        'triage',
        'roi',
        'crew',
        'share on',
        'share off',
      ]
        .filter((opt) => opt.startsWith(p))
        .map((value) => ({ value, label: value }));
    },
    handler: async (args, ctx) => {
      const cmd = parseRainmakerCommand(args, activeLevel);
      if (cmd.type === 'status') {
        const cfg = readLedger(process.cwd());
        const pName = personaLabel((cfg && cfg.persona) || 'valentino');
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
        const saved = writeLedger(process.cwd(), { persona: cmd.value });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`RainMaker persona switched to ${personaLabel(saved.persona)}.`, 'info');
        return;
      }
      if (cmd.type === 'outcome') {
        if (!cmd.value) {
          const cfg = readLedger(process.cwd());
          ctx?.ui?.notify?.(`RainMaker active outcome: ${(cfg && cfg.activeOutcome) || 'unset'}`, 'info');
          return;
        }
        const saved = writeLedger(process.cwd(), { activeOutcome: cmd.value });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Saved activeOutcome: ${saved.activeOutcome}`, 'info');
        return;
      }
      if (cmd.type === 'cutline') {
        const cfg = readLedger(process.cwd());
        if (!cmd.value) {
          ctx?.ui?.notify?.(`RainMaker cutline: ${(cfg && cfg.cutline && cfg.cutline.join(' | ')) || 'unset'}`, 'info');
          return;
        }
        const existing = (cfg && Array.isArray(cfg.cutline)) ? cfg.cutline : [];
        const saved = writeLedger(process.cwd(), { cutline: [...existing, cmd.value] });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Updated cutline (${saved.cutline.length} items).`, 'info');
        return;
      }
      if (cmd.type === 'triage') {
        const res = triageInbox(process.cwd(), { persist: true });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Triaged inbox: ${res.promoted.length} promoted, ${res.deferred.length} deferred.`, 'info');
        return;
      }
      if (cmd.type === 'share') {
        const shared = cmd.value === 'on';
        writeLedger(process.cwd(), { shared });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`Git sharing of .rainmaker.json ${shared ? 'enabled' : 'disabled (moved local)'}.`, 'info');
        return;
      }
      ctx?.ui?.notify?.('Usage: /rainmaker [lite|full|paranoid|off|persona valentino|valentina|outcome <val>|cutline <val>|triage|share on|off]', 'warning');
    },
  };

  host.registerCommand('rainmaker', commandSpec);
  host.registerCommand('val', commandSpec);

  for (const skillCmd of ['rainmaker-market', 'rainmaker-triage', 'rainmaker-spec', 'rainmaker-roi']) {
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
