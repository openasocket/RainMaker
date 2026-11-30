'use strict';
// Zero-dependency Antigravity 1x skills vs. 4x custom-agents mode helper.
// Prevents Antigravity CLI >= 1.5.17's 4x custom-agent quota billing multiplier
// while keeping switching back to native custom agents fully reversible.

const fs = require('fs');
const os = require('os');
const path = require('path');

const SKILLS_ALIASES = new Set(['skills', 'skill', '1x', 'off', 'disabled', 'false', '0']);
const AGENTS_ALIASES = new Set(['agents', 'agent', 'custom', '4x', 'on', 'enabled', 'true', '1']);

const RULE_START = '<!-- crew-antigravity-1x:start -->';
const RULE_END = '<!-- crew-antigravity-1x:end -->';
const RULE_BLOCK = [
  RULE_START,
  '# Antigravity 1x Skills-First Delegation',
  '',
  '- Never use `define_subagent` or custom plugin agents on Antigravity (avoids >= 1.5.17 4x custom-agent quota billing).',
  '- Use inline skills or built-in `research` / `self` + read `~/.gemini/config/plugins/<persona>/agents.disabled/<role>.md` or `skills/<skill>/SKILL.md`.',
  '- Revert anytime with `--antigravity-mode=agents` (or `CREW_ANTIGRAVITY_MODE=agents`).',
  RULE_END,
].join('\n');

function lstatSafe(targetPath, label = 'path') {
  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlinked ${label}: ${targetPath}`);
  }
  return st;
}

function normalizeAntigravityMode(raw, flagName = '--antigravity-mode', opts = {}) {
  const requireValue = Boolean(opts && opts.requireValue);
  if (raw === undefined || raw === null) {
    if (requireValue) {
      throw new Error(`Invalid ${flagName}: expected skills or agents`);
    }
    return 'skills';
  }
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) {
    if (requireValue) {
      throw new Error(`Invalid ${flagName}: expected skills or agents`);
    }
    return 'skills';
  }
  if (SKILLS_ALIASES.has(normalized)) return 'skills';
  if (AGENTS_ALIASES.has(normalized)) return 'agents';
  throw new Error(`Invalid ${flagName}: expected skills or agents`);
}

function resolveAntigravityMode(options = {}, env = process.env) {
  if (options && options.antigravityMode !== undefined) {
    return normalizeAntigravityMode(options.antigravityMode, '--antigravity-mode', { requireValue: true });
  }
  if (env && typeof env.CREW_ANTIGRAVITY_MODE === 'string' && env.CREW_ANTIGRAVITY_MODE.trim()) {
    return normalizeAntigravityMode(env.CREW_ANTIGRAVITY_MODE, 'CREW_ANTIGRAVITY_MODE', { requireValue: false });
  }
  return 'skills';
}

function assertAntigravityPluginPathsSafe(pluginDir) {
  if (typeof pluginDir !== 'string' || !pluginDir.trim()) {
    throw new Error('Invalid Antigravity plugin directory');
  }
  const resolvedPluginDir = path.resolve(pluginDir);
  const agentsDir = path.join(resolvedPluginDir, 'agents');
  const disabledDir = path.join(resolvedPluginDir, 'agents.disabled');

  const pluginStat = lstatSafe(resolvedPluginDir, 'Antigravity pluginDir');
  if (pluginStat && !pluginStat.isDirectory()) {
    throw new Error(`Invalid Antigravity pluginDir (not a directory): ${resolvedPluginDir}`);
  }
  const agentsStat = lstatSafe(agentsDir, 'Antigravity agents directory');
  if (agentsStat && !agentsStat.isDirectory()) {
    throw new Error(`Invalid Antigravity agents path (not a directory): ${agentsDir}`);
  }
  const disabledStat = lstatSafe(disabledDir, 'Antigravity agents.disabled directory');
  if (disabledStat && !disabledStat.isDirectory()) {
    throw new Error(`Invalid Antigravity agents.disabled path (not a directory): ${disabledDir}`);
  }

  return { resolvedPluginDir, agentsDir, disabledDir, pluginStat, agentsStat, disabledStat };
}

function applyAntigravityPluginMode(pluginDir, mode = 'skills') {
  const resolvedMode = normalizeAntigravityMode(mode, 'mode');
  const {
    resolvedPluginDir,
    agentsDir,
    disabledDir,
    pluginStat,
    agentsStat,
    disabledStat,
  } = assertAntigravityPluginPathsSafe(pluginDir);

  if (!pluginStat) {
    return { mode: resolvedMode, pluginDir: resolvedPluginDir, changed: false };
  }

  if (resolvedMode === 'skills') {
    if (agentsStat && agentsStat.isDirectory()) {
      fs.mkdirSync(disabledDir, { recursive: true });
      fs.cpSync(agentsDir, disabledDir, { recursive: true, force: true, dereference: false });
      fs.rmSync(agentsDir, { recursive: true, force: true });
      return { mode: resolvedMode, pluginDir: resolvedPluginDir, changed: true, from: agentsDir, to: disabledDir };
    }
    return { mode: resolvedMode, pluginDir: resolvedPluginDir, changed: false };
  }

  if (disabledStat && disabledStat.isDirectory()) {
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.cpSync(disabledDir, agentsDir, { recursive: true, force: true, dereference: false });
    fs.rmSync(disabledDir, { recursive: true, force: true });
    return { mode: resolvedMode, pluginDir: resolvedPluginDir, changed: true, from: disabledDir, to: agentsDir };
  }
  return { mode: resolvedMode, pluginDir: resolvedPluginDir, changed: false };
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function removeFencedRuleBlock(text) {
  let current = text;
  while (true) {
    const startIdx = current.indexOf(RULE_START);
    if (startIdx === -1) break;
    const endIdx = current.indexOf(RULE_END, startIdx + RULE_START.length);
    if (endIdx === -1) break;

    const before = current.slice(0, startIdx).replace(/(?:\r?\n)+$/, '');
    const after = current.slice(endIdx + RULE_END.length).replace(/^(?:\r?\n)+/, '');
    if (before && after) {
      current = `${before}\n\n${after}`;
    } else if (before) {
      current = `${before}\n`;
    } else if (after) {
      current = after;
    } else {
      current = '';
    }
  }
  return current;
}

function syncAntigravityGlobalRule(home, mode = 'skills') {
  const resolvedMode = normalizeAntigravityMode(mode, 'mode');
  const resolvedHome = path.resolve(home || os.homedir());
  const geminiDir = path.join(resolvedHome, '.gemini');
  const geminiMdPath = path.join(geminiDir, 'GEMINI.md');

  const geminiDirStat = lstatSafe(geminiDir, '.gemini directory');
  if (geminiDirStat && !geminiDirStat.isDirectory()) {
    throw new Error(`Invalid .gemini path (not a directory): ${geminiDir}`);
  }
  const geminiMdStat = lstatSafe(geminiMdPath, 'GEMINI.md');
  if (geminiMdStat && !geminiMdStat.isFile()) {
    throw new Error(`Invalid GEMINI.md path (not a regular file): ${geminiMdPath}`);
  }

  if (resolvedMode === 'agents') {
    if (!geminiMdStat) {
      return { mode: resolvedMode, path: geminiMdPath, changed: false };
    }
    const existing = fs.readFileSync(geminiMdPath, 'utf8');
    const next = removeFencedRuleBlock(existing);
    if (next === existing) {
      return { mode: resolvedMode, path: geminiMdPath, changed: false };
    }
    writeFileAtomic(geminiMdPath, next);
    return { mode: resolvedMode, path: geminiMdPath, changed: true };
  }

  const existing = geminiMdStat ? fs.readFileSync(geminiMdPath, 'utf8') : '';
  const blockRe = /<!-- crew-antigravity-1x:start -->[\s\S]*?<!-- crew-antigravity-1x:end -->/;
  let next;
  if (blockRe.test(existing)) {
    next = existing.replace(blockRe, RULE_BLOCK);
    if (!next.endsWith('\n')) next += '\n';
  } else if (!existing.trim()) {
    next = RULE_BLOCK + '\n';
  } else {
    next = existing.replace(/\s+$/, '') + '\n\n' + RULE_BLOCK + '\n';
  }

  if (geminiMdStat && next === existing) {
    return { mode: resolvedMode, path: geminiMdPath, changed: false };
  }
  writeFileAtomic(geminiMdPath, next);
  return { mode: resolvedMode, path: geminiMdPath, changed: true };
}

module.exports = {
  RULE_START,
  RULE_END,
  RULE_BLOCK,
  normalizeAntigravityMode,
  resolveAntigravityMode,
  assertAntigravityPluginPathsSafe,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
};
