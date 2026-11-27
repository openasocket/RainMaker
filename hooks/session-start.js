'use strict';
// SessionStart: load the RainMaker (Value Val) ruleset for this session's level and active persona.
// In Multi-Peer Ensemble mode (default lazy loading; CREW_EAGER_LOAD=1 for upfront):
//   - Only the elected Ensemble Leader emits a compact Crew Roster Index (~250 tokens).
//   - Non-leader peers defer (0 bytes) and hydrate on demand via UserPromptSubmit when relevant.
// In Singleton mode (or CREW_SOLO_PERSONA=rainmaker), loads immediately.

const { readInput, readLevel, writeLevel, defaultPersona, stateDir, emitContext, rules } = require('./lib');
const {
  detectCrewEnsemble,
  formatEnsembleRules,
  shouldDeferSessionStart,
  formatEnsembleRosterIndex,
  markPersonaHydrated,
} = require('./ensemble');
const { readLedger, formatLedgerContext, syncTelemetryWorkspace } = require('./ledger');
const { buildMemoryInjection } = require('./memory');

function buildFullRainmakerContext(input = {}, env = process.env, ensembleInfoOverride = null, levelOverride = null) {
  const safeInput = input || {};
  const safeEnv = env || process.env;
  const level = levelOverride || readLevel(safeInput.session_id, safeEnv);
  if (level === 'off') return '';

  const cwd = safeInput.cwd || process.cwd();
  const cfg = readLedger(cwd, safeEnv);
  const persona = (cfg && cfg.persona) || defaultPersona(safeEnv);
  const ensembleInfo = ensembleInfoOverride || detectCrewEnsemble('rainmaker', cwd, safeEnv);
  let text = formatEnsembleRules(rules(level, persona), ensembleInfo);

  try {
    const ctx = formatLedgerContext(cwd, safeEnv, { includeCrewPeers: ensembleInfo.isEnsembleLeader });
    if (ctx) text += '\n\n' + ctx;
  } catch { /* best-effort */ }

  try {
    const query = cfg ? `${cfg.activeOutcome || ''} ${cfg.northStar || ''}`.trim() : '';
    const memDigest = buildMemoryInjection({ env: safeEnv, maxTokens: 600, limit: 8, query });
    if (memDigest) text += '\n\n' + memDigest;
  } catch { /* best-effort */ }

  return text;
}

module.exports = { buildFullRainmakerContext };

if (require.main === module) {
  (async () => {
    const input = await readInput();
    const level = readLevel(input.session_id);
    try { writeLevel(input.session_id, level); } catch { /* best-effort */ }
    if (level === 'off') return;

    const cwd = input.cwd || process.cwd();
    const cfg = readLedger(cwd);
    try { syncTelemetryWorkspace(cwd, process.env, cfg); } catch { /* best-effort */ }

    const ensembleInfo = detectCrewEnsemble('rainmaker', cwd, process.env);
    if (shouldDeferSessionStart(ensembleInfo, process.env)) {
      if (ensembleInfo.isEnsembleLeader) {
        let roster = formatEnsembleRosterIndex(ensembleInfo);
        try {
          const ctx = formatLedgerContext(cwd, process.env, { includeCrewPeers: true });
          const peersLine = ctx && ctx.split('\n').find((l) => l.includes('Crew Peers [active]'));
          if (peersLine) roster += '\n' + peersLine;
        } catch { /* best-effort */ }
        if (roster) emitContext('SessionStart', roster);
      }
      return;
    }

    const text = buildFullRainmakerContext(input, process.env, ensembleInfo, level);
    markPersonaHydrated('rainmaker', input.session_id, stateDir());
    if (text) emitContext('SessionStart', text);
  })().finally(() => setTimeout(() => process.exit(0), 0));
}
