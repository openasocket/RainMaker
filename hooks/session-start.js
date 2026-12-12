'use strict';
const _act = require('./activation');
// SessionStart: load the RainMaker (Value Val) ruleset for this session's level and active persona.
// In Multi-Peer Ensemble mode (default lazy loading; CREW_EAGER_LOAD=1 for upfront):
//   - Only the elected Ensemble Leader emits a compact Crew Roster Index (~250 tokens).
//   - Non-leader peers defer (0 bytes) and hydrate on demand via UserPromptSubmit when relevant.
// In Singleton mode (or CREW_SOLO_PERSONA=rainmaker), loads immediately.

const { readInput, readLevel, writeLevel, defaultPersona, stateDir, emitContext, rules, defaultLevel } = require('./lib');
const { formatToolingContext } = require('./tooling');
const {
  detectCrewEnsemble,
  formatEnsembleRules,
  shouldDeferSessionStart,
  formatEnsembleRosterIndex,
  markPersonaHydrated,
} = require('./ensemble');
const { readLedger, formatLedgerContext, syncTelemetryWorkspace } = require('./ledger');
const { buildMemoryInjection } = require('./memory');
const { maybeSpawnBackgroundUpdateCheck } = require('../lib/auto-update');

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

  try {
    const toolingCtx = formatToolingContext(cwd, safeEnv);
    if (toolingCtx) text += '\n\n' + toolingCtx;
  } catch { /* best-effort */ }

  return text;
}

module.exports = { buildFullRainmakerContext, buildFullContext: buildFullRainmakerContext };

if (require.main === module) {
  (async () => {
    const input = await readInput();
    try {
      maybeSpawnBackgroundUpdateCheck({ env: process.env });
    } catch { /* best-effort: never block SessionStart or emit stdout */ }
    const sessionId = input.session_id || input.sessionId || '';
    const cwd = input.cwd || process.cwd();
    const act = _act.resolveActivation('rainmaker', sessionId, process.env, {
      personaStateDir: typeof stateDir === 'function' ? stateDir() : null,
      defaultLevelFn: typeof defaultLevel === 'function' ? defaultLevel : null,
    });
    if (!act.active) return;
    const level = act.level;
    try { writeLevel(sessionId, level); } catch { /* best-effort */ }
    try { syncTelemetryWorkspace(cwd, process.env, readLedger(cwd)); } catch { /* best-effort */ }
    const ensembleInfo = detectCrewEnsemble('rainmaker', cwd, process.env);
    if (act.mode === 'crew') {
      if (ensembleInfo.isEnsembleLeader || (ensembleInfo.installedPeers && ensembleInfo.installedPeers.length <= 1)) {
        let roster = _act.formatCrewRosterBanner(ensembleInfo, level);
        try {
          const ctx = formatLedgerContext(cwd, process.env, { includeCrewPeers: true });
          const peersLine = ctx && ctx.split('\n').find((l) => l.includes('Crew Peers [active]'));
          if (peersLine) roster += '\n' + peersLine;
        } catch { /* best-effort */ }
        if (roster) emitContext('SessionStart', roster);
      }
      return;
    }
    if (shouldDeferSessionStart(ensembleInfo, process.env) && act.mode !== 'orchestrated' && act.mode !== 'persona' && act.mode !== 'env') {
      if (ensembleInfo.isEnsembleLeader) {
        const roster = formatEnsembleRosterIndex(ensembleInfo);
        if (roster) emitContext('SessionStart', roster);
      }
      return;
    }
    const text = buildFullRainmakerContext(input, process.env, ensembleInfo, level);
    _act.markHydrated('rainmaker', sessionId, typeof stateDir === 'function' ? stateDir() : null);
    markPersonaHydrated('rainmaker', sessionId, stateDir());
    if (text) emitContext('SessionStart', text);
  })().finally(() => setTimeout(() => process.exit(0), 0));
}
