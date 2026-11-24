'use strict';
// SubagentStart: session context never reaches spawned child subagents automatically,
// so hand them the active RainMaker (Value Val) ruleset (adapted for Singleton vs. Ensemble mode),
// activeOutcome, and explicit scope cutline so worker subagents never build features below the cutline.
// RAINMAKER_SUBAGENTS=0 turns this off.

const { readInput, readLevel, defaultPersona, emitContext, rules, detectCrewEnsemble, formatEnsembleRules } = require('./lib');
const { readLedger, formatLedgerContext } = require('./ledger');
const { buildMemoryInjection } = require('./memory');

(async () => {
  if (process.env.RAINMAKER_SUBAGENTS === '0') return;
  const input = await readInput();
  const level = readLevel(input.session_id);
  if (level === 'off') return;

  const cwd = input.cwd || process.cwd();
  const cfg = readLedger(cwd);
  const persona = (cfg && cfg.persona) || defaultPersona();
  const ensembleInfo = detectCrewEnsemble('rainmaker', cwd, process.env);
  let text = formatEnsembleRules(rules(level, persona), ensembleInfo);

  try {
    const ctx = formatLedgerContext(cwd, process.env, { includeCrewPeers: ensembleInfo.isEnsembleLeader });
    if (ctx) text += '\n\n' + ctx;
  } catch { /* best-effort */ }

  try {
    const query = cfg ? `${cfg.activeOutcome || ''} ${cfg.northStar || ''}`.trim() : '';
    const memDigest = buildMemoryInjection({ env: process.env, maxTokens: 400, limit: 6, query });
    if (memDigest) text += '\n\n' + memDigest;
  } catch { /* best-effort */ }

  emitContext('SubagentStart', text);
})().finally(() => setTimeout(() => process.exit(0), 0));
