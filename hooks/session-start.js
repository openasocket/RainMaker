'use strict';
// SessionStart: load the RainMaker (Value Val) ruleset for this session's level and active persona,
// adapt rules cleanly for Singleton vs. Multi-Peer Ensemble mode, inject the persisted .rainmaker.json
// value ledger, pending .rainmaker-inbox.jsonl count, and emit Crew Peers summary only when Ensemble Leader.

const { readInput, readLevel, writeLevel, defaultPersona, emitContext, rules, detectCrewEnsemble, formatEnsembleRules } = require('./lib');
const { readLedger, formatLedgerContext, syncTelemetryWorkspace } = require('./ledger');
const { buildMemoryInjection } = require('./memory');

(async () => {
  const input = await readInput();
  const level = readLevel(input.session_id);
  try { writeLevel(input.session_id, level); } catch { /* best-effort */ }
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
    const memDigest = buildMemoryInjection({ env: process.env, maxTokens: 600, limit: 8, query });
    if (memDigest) text += '\n\n' + memDigest;
  } catch { /* best-effort */ }

  try { syncTelemetryWorkspace(cwd, process.env, cfg); } catch { /* best-effort */ }

  emitContext('SessionStart', text);
})().finally(() => setTimeout(() => process.exit(0), 0));
