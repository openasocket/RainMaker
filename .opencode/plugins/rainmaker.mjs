// RainMaker (Value Val) native plugin for OpenCode & Kilo Code.
// Mounts all six RainMaker skills and injects the active ruleset, .rainmaker.json
// value ledger (activeOutcome, cutline, backlog), 13-Persona Crew context, and memory digest.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { defaultLevel, defaultPersona, normalizeLevel, rules, detectCrewEnsemble, formatEnsembleRules } = require('../../hooks/lib.js');
const { handleSubcommand, parseCommand } = require('../../hooks/prompt.js');
const { readLedger, formatLedgerContext } = require('../../hooks/ledger.js');
const { buildMemoryInjection } = require('../../hooks/memory.js');

let sessionLevel = defaultLevel();

function assembleContextPayload(workspaceRoot = process.cwd()) {
  if (!sessionLevel || sessionLevel === 'off') return '';
  const cfg = readLedger(workspaceRoot);
  const persona = (cfg && cfg.persona) || defaultPersona();
  const ensembleInfo = detectCrewEnsemble('rainmaker', workspaceRoot, process.env);
  const blocks = [formatEnsembleRules(rules(sessionLevel, persona), ensembleInfo)];
  try {
    const ledgerBlock = formatLedgerContext(workspaceRoot, process.env, { includeCrewPeers: ensembleInfo.isEnsembleLeader });
    if (ledgerBlock) blocks.push(ledgerBlock);
  } catch {}
  try {
    const query = cfg ? `${cfg.activeOutcome || ''} ${cfg.northStar || ''}`.trim() : '';
    const memDigest = buildMemoryInjection({ env: process.env, maxTokens: 600, limit: 8, query });
    if (memDigest) blocks.push(memDigest);
  } catch {}
  return blocks.join('\n\n');
}

function loadBundledSkills() {
  const rootSkillsDir = path.resolve(pluginDir, '../../skills');
  try {
    return fs
      .readdirSync(rootSkillsDir, { withFileTypes: true })
      .filter((ent) => ent.isDirectory())
      .map((ent) => {
        const skillPath = path.join(rootSkillsDir, ent.name, 'SKILL.md');
        const raw = fs.readFileSync(skillPath, 'utf8');
        return {
          id: ent.name,
          name: ent.name,
          description: `RainMaker skill (${ent.name})`,
          path: skillPath,
          content: raw.replace(/^---[\s\S]*?---\s*/, '').trim(),
        };
      });
  } catch {
    return [];
  }
}

export default {
  id: 'rainmaker',

  async setup(hostCtx) {
    const skills = loadBundledSkills();
    if (hostCtx?.skill?.transform) {
      await hostCtx.skill.transform((registry) => {
        for (const s of skills) registry.add(s);
      });
    }
    if (hostCtx?.command?.transform) {
      await hostCtx.command.transform((registry) => {
        registry.add({
          name: 'rainmaker',
          description: 'Manage RainMaker level, Value Val persona, outcome, northstar, cutline, budget, triage, spec, deliver, memory, ROI, and Crew status',
          execute: async ({ prompt }) => {
            const parsed = parseCommand(`/rainmaker ${(prompt && prompt.text) || ''}`);
            if (typeof parsed === 'string' && normalizeLevel(parsed)) {
              sessionLevel = normalizeLevel(parsed);
              return `RAINMAKER level is now ${sessionLevel}.`;
            }
            if (parsed === 'on') {
              sessionLevel = sessionLevel === 'off' ? 'full' : sessionLevel;
              return `RAINMAKER level is now ${sessionLevel}.`;
            }
            if (parsed && typeof parsed === 'object') {
              return handleSubcommand(parsed, process.cwd());
            }
            return '';
          },
        });
      });
    }
    const appendSystemContext = (evt) => {
      const payload = assembleContextPayload(process.cwd());
      if (payload && Array.isArray(evt?.system)) {
        evt.system.push({ type: 'text', text: payload });
      }
    };
    if (hostCtx?.session?.hook) {
      await hostCtx.session.hook('context', appendSystemContext);
      await hostCtx.session.hook('compaction', appendSystemContext);
    }
  },

  async server() {
    return {
      config: async (cfg) => {
        cfg.skills = cfg.skills || {};
        cfg.skills.paths = cfg.skills.paths || [];
        const rootSkillsDir = path.resolve(pluginDir, '../../skills');
        if (!cfg.skills.paths.includes(rootSkillsDir)) cfg.skills.paths.push(rootSkillsDir);
      },
      'experimental.chat.system.transform': async (_req, res) => {
        const payload = assembleContextPayload(process.cwd());
        if (!payload) return;
        if (res.system.length > 0) res.system[res.system.length - 1] += '\n\n' + payload;
        else res.system.push(payload);
      },
    };
  },
};
