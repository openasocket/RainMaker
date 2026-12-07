'use strict';
// Zero-dependency Antigravity 1x skills vs. 4x custom-agents mode helper.
// Prevents Antigravity CLI >= 1.5.17's 4x custom-agent quota billing multiplier
// while keeping switching back to native custom agents fully reversible.

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  assertNotSymlinkIfExists,
  assertNoAncestorSymlinks,
  assertNoSymlinksInTree,
  copyTreeNoFollow,
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  writeAtomicNoFollow,
} = require('../lib/fs-safe');

const MAX_GEMINI_MD_BYTES = 512 * 1024;
const MAX_MANIFEST_BYTES = 65536;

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
  assertNoAncestorSymlinks(resolvedPluginDir, 'Antigravity pluginDir');
  const agentsDir = path.join(resolvedPluginDir, 'agents');
  const disabledDir = path.join(resolvedPluginDir, 'agents.disabled');

  const pluginStat = assertNotSymlinkIfExists(resolvedPluginDir, 'Antigravity pluginDir');
  if (pluginStat && !pluginStat.isDirectory()) {
    throw new Error(`Invalid Antigravity pluginDir (not a directory): ${resolvedPluginDir}`);
  }
  const agentsStat = assertNotSymlinkIfExists(agentsDir, 'Antigravity agents directory');
  if (agentsStat && !agentsStat.isDirectory()) {
    throw new Error(`Invalid Antigravity agents path (not a directory): ${agentsDir}`);
  }
  const disabledStat = assertNotSymlinkIfExists(disabledDir, 'Antigravity agents.disabled directory');
  if (disabledStat && !disabledStat.isDirectory()) {
    throw new Error(`Invalid Antigravity agents.disabled path (not a directory): ${disabledDir}`);
  }

  assertNoSymlinksInTree(agentsDir, 'Antigravity agents directory');
  assertNoSymlinksInTree(disabledDir, 'Antigravity agents.disabled directory');

  return { resolvedPluginDir, agentsDir, disabledDir, pluginStat, agentsStat, disabledStat };
}

function syncAntigravityPluginManifests(pluginDir, mode = 'skills') {
  const resolvedMode = normalizeAntigravityMode(mode, 'mode');
  const resolvedPluginDir = path.resolve(pluginDir);
  const agentsDir = path.join(resolvedPluginDir, 'agents');
  const agentsStat = assertNotSymlinkIfExists(agentsDir, 'Antigravity agents directory');
  const agentsPresent = Boolean(agentsStat && agentsStat.isDirectory());

  const manifestPaths = [
    path.join(resolvedPluginDir, 'plugin.json'),
    path.join(resolvedPluginDir, '.cursor-plugin', 'plugin.json'),
  ];
  const manifestsUpdated = [];

  for (const manifestPath of manifestPaths) {
    const st = assertNotSymlinkIfExists(manifestPath, 'Antigravity plugin manifest');
    if (!st) continue;
    if (!st.isFile()) {
      throw new Error(`Invalid Antigravity plugin manifest (not a regular file): ${manifestPath}`);
    }
    const manifest = readPlainJsonObjectBounded(
      manifestPath,
      MAX_MANIFEST_BYTES,
      'Antigravity plugin manifest',
      resolvedPluginDir
    );
    let dirty = false;
    if (resolvedMode === 'skills' && !agentsPresent) {
      if (Object.prototype.hasOwnProperty.call(manifest, 'agents')) {
        delete manifest.agents;
        dirty = true;
      }
    } else if (resolvedMode === 'agents' && agentsPresent) {
      if (manifest.agents !== './agents') {
        manifest.agents = './agents';
        dirty = true;
      }
    }
    if (dirty) {
      writeAtomicNoFollow(manifestPath, JSON.stringify(manifest, null, 2) + '\n', {
        label: 'Antigravity plugin manifest',
        mode: 0o644,
        dirMode: 0o755,
        stopDir: resolvedPluginDir,
      });
      manifestsUpdated.push(manifestPath);
    }
  }

  return manifestsUpdated;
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
    return { mode: resolvedMode, pluginDir: resolvedPluginDir, changed: false, manifestsUpdated: [] };
  }

  if (resolvedMode === 'skills') {
    let moved = false;
    if (agentsStat && agentsStat.isDirectory()) {
      fs.mkdirSync(disabledDir, { recursive: true });
      copyTreeNoFollow(agentsDir, disabledDir, 'Antigravity agents directory', resolvedPluginDir);
      fs.rmSync(agentsDir, { recursive: true, force: true });
      moved = true;
    }
    const manifestsUpdated = syncAntigravityPluginManifests(resolvedPluginDir, resolvedMode);
    if (moved) {
      return {
        mode: resolvedMode,
        pluginDir: resolvedPluginDir,
        changed: true,
        from: agentsDir,
        to: disabledDir,
        manifestsUpdated,
      };
    }
    return {
      mode: resolvedMode,
      pluginDir: resolvedPluginDir,
      changed: manifestsUpdated.length > 0,
      manifestsUpdated,
    };
  }

  let moved = false;
  if (disabledStat && disabledStat.isDirectory()) {
    fs.mkdirSync(agentsDir, { recursive: true });
    copyTreeNoFollow(disabledDir, agentsDir, 'Antigravity agents.disabled directory', resolvedPluginDir);
    fs.rmSync(disabledDir, { recursive: true, force: true });
    moved = true;
  }
  const manifestsUpdated = syncAntigravityPluginManifests(resolvedPluginDir, resolvedMode);
  if (moved) {
    return {
      mode: resolvedMode,
      pluginDir: resolvedPluginDir,
      changed: true,
      from: disabledDir,
      to: agentsDir,
      manifestsUpdated,
    };
  }
  return {
    mode: resolvedMode,
    pluginDir: resolvedPluginDir,
    changed: manifestsUpdated.length > 0,
    manifestsUpdated,
  };
}

function stripTrailingNewlines(str) {
  let end = str.length;
  while (end > 0 && (str.charCodeAt(end - 1) === 10 || str.charCodeAt(end - 1) === 13)) {
    end -= 1;
  }
  return end === str.length ? str : str.slice(0, end);
}

function removeFencedRuleBlock(text) {
  let current = text;
  while (true) {
    const startIdx = current.indexOf(RULE_START);
    if (startIdx === -1) break;
    const endIdx = current.indexOf(RULE_END, startIdx + RULE_START.length);
    if (endIdx === -1) break;

    const before = stripTrailingNewlines(current.slice(0, startIdx));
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

  assertNoAncestorSymlinks(geminiMdPath, 'GEMINI.md');
  const geminiDirStat = assertNotSymlinkIfExists(geminiDir, '.gemini directory');
  if (geminiDirStat && !geminiDirStat.isDirectory()) {
    throw new Error(`Invalid .gemini path (not a directory): ${geminiDir}`);
  }
  const geminiMdStat = assertNotSymlinkIfExists(geminiMdPath, 'GEMINI.md');
  if (geminiMdStat && !geminiMdStat.isFile()) {
    throw new Error(`Invalid GEMINI.md path (not a regular file): ${geminiMdPath}`);
  }

  if (resolvedMode === 'agents') {
    if (!geminiMdStat) {
      return { mode: resolvedMode, path: geminiMdPath, changed: false };
    }
    const existing = readRegularFileBounded(geminiMdPath, MAX_GEMINI_MD_BYTES, 'GEMINI.md');
    const next = removeFencedRuleBlock(existing);
    if (next === existing) {
      return { mode: resolvedMode, path: geminiMdPath, changed: false };
    }
    writeAtomicNoFollow(geminiMdPath, next, { label: 'GEMINI.md', mode: 0o600, dirMode: 0o700 });
    return { mode: resolvedMode, path: geminiMdPath, changed: true };
  }

  const existing = geminiMdStat ? readRegularFileBounded(geminiMdPath, MAX_GEMINI_MD_BYTES, 'GEMINI.md') : '';
  const startIdx = existing.indexOf(RULE_START);
  const endIdx = startIdx !== -1 ? existing.indexOf(RULE_END, startIdx + RULE_START.length) : -1;
  let next;
  if (startIdx !== -1 && endIdx !== -1) {
    next = existing.slice(0, startIdx) + RULE_BLOCK + existing.slice(endIdx + RULE_END.length);
    if (!next.endsWith('\n')) next += '\n';
  } else if (!existing.trim()) {
    next = RULE_BLOCK + '\n';
  } else {
    next = existing.trimEnd() + '\n\n' + RULE_BLOCK + '\n';
  }

  if (geminiMdStat && next === existing) {
    return { mode: resolvedMode, path: geminiMdPath, changed: false };
  }
  writeAtomicNoFollow(geminiMdPath, next, { label: 'GEMINI.md', mode: 0o600, dirMode: 0o700 });
  return { mode: resolvedMode, path: geminiMdPath, changed: true };
}

module.exports = {
  RULE_START,
  RULE_END,
  RULE_BLOCK,
  normalizeAntigravityMode,
  resolveAntigravityMode,
  assertAntigravityPluginPathsSafe,
  syncAntigravityPluginManifests,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
};
