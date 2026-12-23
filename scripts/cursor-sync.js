'use strict';
// Cross-platform Cursor IDE / CLI sync helper (scripts/cursor-sync.js).
// Zero external dependencies, zero shell interpolation, fail-closed symlink checks,
// and idempotent multi-persona merging into ~/.cursor/hooks.json.

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  assertNotSymlinkIfExists,
  assertNoAncestorSymlinks,
  copyTreeNoFollow,
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  writeAtomicNoFollow,
} = require('../lib/fs-safe');

const MAX_CURSOR_FILE_BYTES = 1024 * 1024;
const MAX_CURSOR_HOOKS_BYTES = 512 * 1024;

const CURSOR_EVENTS = [
  { event: 'sessionStart' },
  { event: 'subagentStart' },
  { event: 'beforeSubmitPrompt' },
  { event: 'preToolUse', matcher: 'Write|Edit|MultiEdit|StrReplace|Shell|Bash' },
];

function resolveCursorRoot(home, env = process.env) {
  if (env && env.CURSOR_CONFIG_DIR && String(env.CURSOR_CONFIG_DIR).trim()) {
    return path.resolve(String(env.CURSOR_CONFIG_DIR).trim());
  }
  return path.join(home || os.homedir(), '.cursor');
}

function findCursorBinary(env = process.env) {
  const isWin = process.platform === 'win32';
  const home = (env && (env.HOME || env.USERPROFILE)) || os.homedir();
  const pathSep = isWin ? ';' : ':';
  const rawDirs = ((env && env.PATH) || '').split(pathSep).filter(Boolean);
  const extraDirs = isWin
    ? [path.join(home, 'AppData', 'Local', 'Programs', 'cursor', 'resources', 'app', 'bin')]
    : ['/usr/local/bin', '/opt/homebrew/bin', path.join(home, '.local', 'bin')];
  const dirs = [...new Set([...rawDirs, ...extraDirs])];
  const names = isWin ? ['cursor.cmd', 'cursor.exe', 'cursor-agent.cmd', 'cursor-agent.exe'] : ['cursor', 'cursor-agent'];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        if (!isWin) fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch { /* next */ }
    }
  }
  return null;
}

function mergeCursorHooksJson(existing, pluginId, pluginDir) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...existing } : {};
  base.version = 1;
  const hooks = base.hooks && typeof base.hooks === 'object' && !Array.isArray(base.hooks)
    ? { ...base.hooks }
    : {};
  const adapterPath = path.join(pluginDir, 'hooks', 'cursor-adapter.js');
  if (!adapterPath || /["\r\n\0%$]/.test(adapterPath) || adapterPath.endsWith('\\')) {
    throw new Error(`Unsafe Cursor adapter path: ${adapterPath}`);
  }
  const marker = `/${pluginId}/hooks/cursor-adapter.js`;
  const winMarker = `\\${pluginId}\\hooks\\cursor-adapter.js`;

  for (const spec of CURSOR_EVENTS) {
    const prev = Array.isArray(hooks[spec.event]) ? hooks[spec.event] : [];
    const filtered = prev.filter((item) => {
      if (!item || typeof item !== 'object') return true;
      const cmd = String(item.command || '');
      return !cmd.includes(marker) && !cmd.includes(winMarker) && item._crewPersona !== pluginId;
    });
    const entry = {
      command: `node "${adapterPath}" ${spec.event}`,
      timeout: 10,
    };
    if (spec.matcher) entry.matcher = spec.matcher;
    filtered.push(entry);
    hooks[spec.event] = filtered;
  }

  base.hooks = hooks;
  return base;
}

function syncCursorHarness({ rootDir, pluginId, version, env = process.env, home, dryRun = false, noHooks = false, syncItems = [] }) {
  const resolvedHome = home || (env && (env.HOME || env.USERPROFILE)) || os.homedir();
  const cursorRoot = resolveCursorRoot(resolvedHome, env);
  const binPath = findCursorBinary(env);
  const hasDir = fs.existsSync(cursorRoot);

  if (!binPath && !hasDir) {
    return {
      harness: 'Cursor',
      id: 'cursor',
      detected: false,
      status: 'skipped',
      pruned: [],
      targets: [],
      copiedCount: 0,
      action: 'skipped (not installed)',
    };
  }

  if (dryRun) {
    return {
      harness: 'Cursor',
      id: 'cursor',
      detected: true,
      binary: binPath || cursorRoot,
      status: 'would-sync',
      pruned: [],
      targets: [cursorRoot],
      copiedCount: 0,
      action: noHooks
        ? `would sync plugin, rules, skills & agents (hooks skipped) -> v${version}`
        : `would sync plugin, rules, skills, agents & hooks -> v${version}`,
    };
  }

  assertNoAncestorSymlinks(cursorRoot, 'cursor root');
  fs.mkdirSync(cursorRoot, { recursive: true });

  const pluginsDir = path.join(cursorRoot, 'plugins');
  const pluginDest = path.join(pluginsDir, pluginId);
  assertNotSymlinkIfExists(pluginsDir, 'cursor plugins dir');
  assertNotSymlinkIfExists(pluginDest, 'cursor plugin dir');
  fs.mkdirSync(pluginDest, { recursive: true });

  const items = syncItems.length > 0
    ? syncItems
    : ['AGENTS.md', 'README.md', 'package.json', 'crew-persona.json', '.cursor-plugin', 'rules', 'skills', 'agents', 'hooks', 'lib', 'assets'];
  for (const item of items) {
    const src = path.join(rootDir, item);
    if (!fs.existsSync(src)) continue;
    copyTreeNoFollow(src, path.join(pluginDest, item), `cursor plugin item (${item})`, cursorRoot);
  }

  // Sync skills into ~/.cursor/skills/<skill-name>
  const srcSkills = path.join(rootDir, 'skills');
  if (fs.existsSync(srcSkills)) {
    const destSkills = path.join(cursorRoot, 'skills');
    assertNotSymlinkIfExists(destSkills, 'cursor skills dir');
    fs.mkdirSync(destSkills, { recursive: true });
    for (const ent of fs.readdirSync(srcSkills, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (!fs.existsSync(path.join(srcSkills, ent.name, 'SKILL.md'))) continue;
      const target = path.join(destSkills, ent.name);
      assertNotSymlinkIfExists(target, 'cursor skill dir');
      copyTreeNoFollow(path.join(srcSkills, ent.name), target, 'cursor skill dir', cursorRoot);
    }
  }

  // Sync agents into ~/.cursor/agents/
  const srcAgents = path.join(rootDir, 'agents');
  if (fs.existsSync(srcAgents)) {
    const destAgents = path.join(cursorRoot, 'agents');
    assertNotSymlinkIfExists(destAgents, 'cursor agents dir');
    fs.mkdirSync(destAgents, { recursive: true });
    for (const ent of fs.readdirSync(srcAgents, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
      const target = path.join(destAgents, ent.name);
      assertNotSymlinkIfExists(target, 'cursor agent file');
      const content = readRegularFileBounded(path.join(srcAgents, ent.name), MAX_CURSOR_FILE_BYTES, 'cursor agent file');
      writeAtomicNoFollow(target, content, { label: 'cursor agent file', mode: 0o644, dirMode: 0o755, stopDir: cursorRoot });
    }
  }

  // Sync Cursor MDC rule into ~/.cursor/rules/<pluginId>.mdc
  const srcRules = path.join(rootDir, 'rules');
  if (fs.existsSync(srcRules)) {
    const destRules = path.join(cursorRoot, 'rules');
    assertNotSymlinkIfExists(destRules, 'cursor rules dir');
    fs.mkdirSync(destRules, { recursive: true });
    for (const ent of fs.readdirSync(srcRules, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.mdc')) continue;
      const target = path.join(destRules, ent.name);
      assertNotSymlinkIfExists(target, 'cursor rule file');
      const content = readRegularFileBounded(path.join(srcRules, ent.name), MAX_CURSOR_FILE_BYTES, 'cursor rule file');
      writeAtomicNoFollow(target, content, { label: 'cursor rule file', mode: 0o644, dirMode: 0o755, stopDir: cursorRoot });
    }
  }

  // Idempotently merge Cursor hooks into ~/.cursor/hooks.json unless --no-hooks / managed install
  if (!noHooks) {
    const hooksFile = path.join(cursorRoot, 'hooks.json');
    const existingHooksStat = assertNotSymlinkIfExists(hooksFile, 'cursor hooks.json');
    const existingHooks = existingHooksStat
      ? readPlainJsonObjectBounded(hooksFile, MAX_CURSOR_HOOKS_BYTES, 'cursor hooks.json', cursorRoot)
      : {};
    const mergedHooks = mergeCursorHooksJson(existingHooks, pluginId, pluginDest);
    writeAtomicNoFollow(hooksFile, JSON.stringify(mergedHooks, null, 2) + '\n', {
      label: 'cursor hooks.json',
      mode: 0o600,
      dirMode: 0o700,
      stopDir: cursorRoot,
    });
  }

  return {
    harness: 'Cursor',
    id: 'cursor',
    detected: true,
    binary: binPath || cursorRoot,
    status: 'synced',
    pruned: [],
    targets: [pluginDest],
    copiedCount: items.length,
    action: noHooks
      ? `synced plugin, rules, skills & agents (hooks skipped) -> v${version}`
      : `synced plugin, rules, skills, agents & hooks -> v${version}`,
  };
}

module.exports = {
  CURSOR_EVENTS,
  resolveCursorRoot,
  findCursorBinary,
  mergeCursorHooksJson,
  syncCursorHarness,
};
