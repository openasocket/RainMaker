'use strict';
// SessionStart: load the RainMaker (Value Val) ruleset for this session's level and active persona,
// inject the persisted .rainmaker.json value ledger (northStar, activeOutcome, cutline, backlog),
// pending .rainmaker-inbox.jsonl proposal count, and active 5-Character Crew peer summary.

const { readInput, readLevel, writeLevel, defaultPersona, emitContext, rules } = require('./lib');
const { readLedger, formatLedgerContext } = require('./ledger');

(async () => {
  const input = await readInput();
  const level = readLevel(input.session_id);
  try { writeLevel(input.session_id, level); } catch { /* best-effort */ }
  if (level === 'off') return;

  const cwd = input.cwd || process.cwd();
  const cfg = readLedger(cwd);
  const persona = (cfg && cfg.persona) || defaultPersona();
  let text = rules(level, persona);

  try {
    const ctx = formatLedgerContext(cwd);
    if (ctx) text += '\n\n' + ctx;
  } catch { /* best-effort */ }

  emitContext('SessionStart', text);
})().finally(() => setTimeout(() => process.exit(0), 0));
