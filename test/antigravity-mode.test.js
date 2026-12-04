'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const installer = require('../scripts/install-all');
const { RULE_START, RULE_END } = require('../scripts/antigravity-mode');
const {
  normalizeAntigravityMode,
  resolveAntigravityMode,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
} = installer;

const ROOT = path.join(__dirname, '..');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-agy-mode-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Antigravity mode normalization, env override, and CLI flag parsing', () => {
  assert.strictEqual(normalizeAntigravityMode(undefined), 'skills');
  assert.strictEqual(normalizeAntigravityMode(null), 'skills');
  assert.strictEqual(normalizeAntigravityMode(''), 'skills');

  for (const alias of ['skills', 'skill', '1x', 'off', 'disabled', 'false', '0', 'SKILLS', ' 1X ']) {
    assert.strictEqual(normalizeAntigravityMode(alias), 'skills');
  }
  for (const alias of ['agents', 'agent', 'custom', '4x', 'on', 'enabled', 'true', '1', 'AGENTS', ' 4X ']) {
    assert.strictEqual(normalizeAntigravityMode(alias), 'agents');
  }

  assert.throws(
    () => normalizeAntigravityMode('', '--antigravity-mode', { requireValue: true }),
    /Invalid --antigravity-mode: expected skills or agents/
  );
  assert.throws(
    () => normalizeAntigravityMode('bogus', '--antigravity-mode'),
    /Invalid --antigravity-mode: expected skills or agents/
  );

  assert.strictEqual(resolveAntigravityMode({}, {}), 'skills');
  assert.strictEqual(resolveAntigravityMode({}, { CREW_ANTIGRAVITY_MODE: 'agents' }), 'agents');
  assert.strictEqual(resolveAntigravityMode({}, { CREW_ANTIGRAVITY_MODE: '4x' }), 'agents');
  assert.strictEqual(
    resolveAntigravityMode({ antigravityMode: 'skills' }, { CREW_ANTIGRAVITY_MODE: 'agents' }),
    'skills'
  );
  assert.throws(
    () => resolveAntigravityMode({}, { CREW_ANTIGRAVITY_MODE: 'nope' }),
    /Invalid CREW_ANTIGRAVITY_MODE: expected skills or agents/
  );

  assert.strictEqual(installer.parseCliArgs([]).antigravityMode, undefined);
  assert.strictEqual(installer.parseCliArgs(['--antigravity-mode=skills']).antigravityMode, 'skills');
  assert.strictEqual(installer.parseCliArgs(['--antigravity-mode=agents']).antigravityMode, 'agents');
  assert.strictEqual(installer.parseCliArgs(['--antigravity-mode=1x']).antigravityMode, 'skills');
  assert.strictEqual(installer.parseCliArgs(['--antigravity-mode=4x']).antigravityMode, 'agents');
  assert.strictEqual(installer.parseCliArgs(['--antigravity-skills']).antigravityMode, 'skills');
  assert.strictEqual(installer.parseCliArgs(['--antigravity-agents']).antigravityMode, 'agents');

  assert.throws(() => installer.parseCliArgs(['--antigravity-mode=']), /Invalid --antigravity-mode/);
  assert.throws(() => installer.parseCliArgs(['--antigravity-mode']), /Invalid --antigravity-mode/);
  assert.throws(() => installer.parseCliArgs(['--antigravity-mode=invalid']), /Invalid --antigravity-mode/);

  const badCli = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'install-all.js'), '--dry-run', '--no-pull', '--antigravity-mode=bogus'],
    { encoding: 'utf8', timeout: 8000 }
  );
  assert.strictEqual(badCli.status, 1);
  assert.match(badCli.stderr, /Invalid --antigravity-mode: expected skills or agents/);

  const helpCli = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'install-all.js'), '--help'],
    { encoding: 'utf8', timeout: 8000 }
  );
  assert.strictEqual(helpCli.status, 0);
  assert.ok(helpCli.stdout.includes('--antigravity-mode=<skills|agents>'));
  assert.ok(helpCli.stdout.includes('--antigravity-skills'));
  assert.ok(helpCli.stdout.includes('--antigravity-agents'));
});

function makeStubBinary(binDir, name) {
  fs.mkdirSync(binDir, { recursive: true });
  if (process.platform === 'win32') {
    // Use a safe Node-shim .cmd that resolveSafeWindowsShim allows
    const jsPath = path.join(binDir, `${name}.js`);
    const cmdPath = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(jsPath, 'process.exit(0);\n', 'utf8');
    fs.writeFileSync(cmdPath, `@echo off\r\n"%~dp0${name}.js" %*\r\n`, 'utf8');
    return cmdPath;
  }
  const binPath = path.join(binDir, name);
  fs.writeFileSync(binPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return binPath;
}

test('Antigravity syncAllHarnesses round-trip (skills -> agents -> skills) and dry-run isolation', () => {
  withTempDir((tmpHome) => {
    const tmpBin = path.join(tmpHome, 'bin');
    makeStubBinary(tmpBin, 'agy');
    const agyPluginsRoot = path.join(tmpHome, '.gemini', 'config', 'plugins');
    const agyPluginDir = path.join(agyPluginsRoot, 'rainmaker');
    const geminiMdPath = path.join(tmpHome, '.gemini', 'GEMINI.md');
    const crewDir = path.join(tmpHome, 'crew-cfg');
    const xdgDir = path.join(tmpHome, 'xdg-cfg');
    const env = {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      XDG_CONFIG_HOME: xdgDir,
      CREW_CONFIG_DIR: crewDir,
      PATH: tmpBin,
    };
    delete env.CREW_ANTIGRAVITY_MODE;

    // Even if `agy` binary is present, when plugin dir does not exist / was not synced, GEMINI.md must NOT be created
    const notSyncedReport = installer.syncAllHarnesses({ dryRun: false, noPull: true, env });
    assert.strictEqual(notSyncedReport.antigravityMode, 'skills');
    assert.strictEqual(fs.existsSync(agyPluginDir), false);
    assert.strictEqual(fs.existsSync(geminiMdPath), false);

    // Seed Antigravity plugins dir and pre-existing user GEMINI.md rules
    fs.mkdirSync(agyPluginsRoot, { recursive: true });
    const userRuleHeader = '# User Custom Rules\n\nKeep this intact.\n';
    const userRuleFooter = '\n<!-- other-rule:start -->\nDo not touch.\n<!-- other-rule:end -->\n';
    fs.writeFileSync(geminiMdPath, userRuleHeader + userRuleFooter, 'utf8');

    // Dry run must leave plugin dir and GEMINI.md untouched and report mode=skills
    const dryReport = installer.syncAllHarnesses({ dryRun: true, noPull: true, env });
    assert.strictEqual(dryReport.antigravityMode, 'skills');
    const dryAgy = dryReport.results.find((r) => r.harness === 'Antigravity CLI');
    assert.strictEqual(dryAgy.detected, true);
    assert.match(dryAgy.action, /mode=skills/);
    assert.match(installer.formatSyncReport(dryReport), /Antigravity mode\s*:\s*skills/);
    assert.strictEqual(fs.existsSync(agyPluginDir), false);
    assert.strictEqual(fs.readFileSync(geminiMdPath, 'utf8'), userRuleHeader + userRuleFooter);

    // 1. Default sync -> 'skills' mode
    const skillsReport = installer.syncAllHarnesses({ dryRun: false, noPull: true, env });
    assert.strictEqual(skillsReport.antigravityMode, 'skills');
    assert.strictEqual(fs.existsSync(path.join(agyPluginDir, 'agents')), false);
    assert.strictEqual(fs.existsSync(path.join(agyPluginDir, 'agents.disabled', 'rainmaker.md')), true);
    assert.strictEqual(fs.existsSync(path.join(agyPluginDir, 'skills', 'rainmaker', 'SKILL.md')), true);
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(path.join(agyPluginDir, 'plugin.json'), 'utf8')), 'agents'),
      false,
      'installed plugin.json must strip dangling "agents" key in skills mode'
    );
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(path.join(agyPluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')), 'agents'),
      false,
      'installed .cursor-plugin/plugin.json must strip dangling "agents" key in skills mode'
    );
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8')).agents, './agents');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, '.cursor-plugin', 'plugin.json'), 'utf8')).agents, './agents');

    const mdAfterSkills = fs.readFileSync(geminiMdPath, 'utf8');
    assert.ok(mdAfterSkills.includes('Keep this intact.'));
    assert.ok(mdAfterSkills.includes('Do not touch.'));
    assert.ok(mdAfterSkills.includes(RULE_START));
    assert.ok(mdAfterSkills.includes(RULE_END));
    assert.ok(mdAfterSkills.includes('define_subagent'));
    assert.ok(mdAfterSkills.includes('agents.disabled'));

    // 2. Switch to 'agents' via env CREW_ANTIGRAVITY_MODE=agents
    const agentsReport = installer.syncAllHarnesses({
      dryRun: false,
      noPull: true,
      env: { ...env, CREW_ANTIGRAVITY_MODE: 'agents' },
    });
    assert.strictEqual(agentsReport.antigravityMode, 'agents');
    assert.strictEqual(fs.existsSync(path.join(agyPluginDir, 'agents', 'rainmaker.md')), true);
    assert.strictEqual(fs.existsSync(path.join(agyPluginDir, 'agents.disabled')), false);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(agyPluginDir, 'plugin.json'), 'utf8')).agents, './agents');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(agyPluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')).agents, './agents');

    const mdAfterAgents = fs.readFileSync(geminiMdPath, 'utf8');
    assert.ok(mdAfterAgents.includes('Keep this intact.'));
    assert.ok(mdAfterAgents.includes('Do not touch.'));
    assert.strictEqual(mdAfterAgents.includes(RULE_START), false);
    assert.strictEqual(mdAfterAgents.includes(RULE_END), false);

    // 3. Switch back to 'skills' via explicit option overriding env
    const backToSkills = installer.syncAllHarnesses({
      dryRun: false,
      noPull: true,
      antigravityMode: 'skills',
      env: { ...env, CREW_ANTIGRAVITY_MODE: 'agents' },
    });
    assert.strictEqual(backToSkills.antigravityMode, 'skills');
    assert.strictEqual(fs.existsSync(path.join(agyPluginDir, 'agents')), false);
    assert.strictEqual(fs.existsSync(path.join(agyPluginDir, 'agents.disabled', 'rainmaker.md')), true);
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(path.join(agyPluginDir, 'plugin.json'), 'utf8')), 'agents'),
      false
    );
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(path.join(agyPluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')), 'agents'),
      false
    );
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8')).agents, './agents');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, '.cursor-plugin', 'plugin.json'), 'utf8')).agents, './agents');
    const mdBack = fs.readFileSync(geminiMdPath, 'utf8');
    assert.ok(mdBack.includes(RULE_START));
    assert.ok(mdBack.includes('Keep this intact.'));
    assert.ok(mdBack.includes('Do not touch.'));

    // Repo source agents/rainmaker.md and manifests must remain intact
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'agents', 'rainmaker.md')), true);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8')).agents, './agents');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, '.cursor-plugin', 'plugin.json'), 'utf8')).agents, './agents');
  });
});

test('applyAntigravityPluginMode strips and restores "agents" in installed plugin manifests directly', () => {
  withTempDir((tmpDir) => {
    const pluginDir = path.join(tmpDir, 'rainmaker');
    fs.mkdirSync(path.join(pluginDir, 'agents'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, '.cursor-plugin'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'agents', 'rainmaker.md'), '# agent\n', 'utf8');
    fs.copyFileSync(path.join(ROOT, 'plugin.json'), path.join(pluginDir, 'plugin.json'));
    fs.copyFileSync(path.join(ROOT, '.cursor-plugin', 'plugin.json'), path.join(pluginDir, '.cursor-plugin', 'plugin.json'));

    const toSkills = applyAntigravityPluginMode(pluginDir, 'skills');
    assert.strictEqual(toSkills.changed, true);
    assert.strictEqual(fs.existsSync(path.join(pluginDir, 'agents')), false);
    assert.strictEqual(fs.existsSync(path.join(pluginDir, 'agents.disabled', 'rainmaker.md')), true);
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')), 'agents'),
      false
    );
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(path.join(pluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')), 'agents'),
      false
    );

    const toAgents = applyAntigravityPluginMode(pluginDir, 'agents');
    assert.strictEqual(toAgents.changed, true);
    assert.strictEqual(fs.existsSync(path.join(pluginDir, 'agents', 'rainmaker.md')), true);
    assert.strictEqual(fs.existsSync(path.join(pluginDir, 'agents.disabled')), false);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')).agents, './agents');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(pluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')).agents, './agents');

    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8')).agents, './agents');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ROOT, '.cursor-plugin', 'plugin.json'), 'utf8')).agents, './agents');
  });
});

test('Antigravity mode fails closed on symlinked agents, agents.disabled, pluginDir, .gemini, and GEMINI.md', () => {
  withTempDir((tmpDir) => {
    const decoyDir = path.join(tmpDir, 'decoy-dir');
    const decoyFile = path.join(tmpDir, 'decoy.md');
    fs.mkdirSync(decoyDir, { recursive: true });
    fs.writeFileSync(decoyFile, 'decoy\n', 'utf8');

    // Symlinked agents directory in pluginDir
    const pluginA = path.join(tmpDir, 'plugin-a');
    fs.mkdirSync(pluginA, { recursive: true });
    fs.symlinkSync(decoyDir, path.join(pluginA, 'agents'), 'dir');
    assert.throws(() => applyAntigravityPluginMode(pluginA, 'skills'), /Refusing symlinked/);

    // Symlinked agents.disabled directory
    const pluginB = path.join(tmpDir, 'plugin-b');
    fs.mkdirSync(pluginB, { recursive: true });
    fs.symlinkSync(decoyDir, path.join(pluginB, 'agents.disabled'), 'dir');
    assert.throws(() => applyAntigravityPluginMode(pluginB, 'agents'), /Refusing symlinked/);

    // Nested symlink inside agents/
    const pluginNestedAgents = path.join(tmpDir, 'plugin-nested-agents');
    fs.mkdirSync(path.join(pluginNestedAgents, 'agents', 'sub'), { recursive: true });
    fs.symlinkSync(decoyFile, path.join(pluginNestedAgents, 'agents', 'sub', 'evil.md'), 'file');
    assert.throws(() => applyAntigravityPluginMode(pluginNestedAgents, 'skills'), /Refusing symlinked nested entry/);
    assert.strictEqual(fs.readFileSync(decoyFile, 'utf8'), 'decoy\n');

    // Nested symlink inside agents.disabled/
    const pluginNestedDisabled = path.join(tmpDir, 'plugin-nested-disabled');
    fs.mkdirSync(path.join(pluginNestedDisabled, 'agents.disabled', 'sub'), { recursive: true });
    fs.symlinkSync(decoyFile, path.join(pluginNestedDisabled, 'agents.disabled', 'sub', 'evil.md'), 'file');
    assert.throws(() => applyAntigravityPluginMode(pluginNestedDisabled, 'agents'), /Refusing symlinked nested entry/);
    assert.strictEqual(fs.readFileSync(decoyFile, 'utf8'), 'decoy\n');

    // Symlinked pluginDir itself
    const pluginLink = path.join(tmpDir, 'plugin-link');
    fs.symlinkSync(decoyDir, pluginLink, 'dir');
    assert.throws(() => applyAntigravityPluginMode(pluginLink, 'skills'), /Refusing symlinked/);

    // Symlinked GEMINI.md
    const homeBadMd = path.join(tmpDir, 'home-bad-md');
    fs.mkdirSync(path.join(homeBadMd, '.gemini'), { recursive: true });
    fs.symlinkSync(decoyFile, path.join(homeBadMd, '.gemini', 'GEMINI.md'), 'file');
    assert.throws(() => syncAntigravityGlobalRule(homeBadMd, 'skills'), /Refusing symlinked/);
    assert.throws(() => syncAntigravityGlobalRule(homeBadMd, 'agents'), /Refusing symlinked/);
    assert.strictEqual(fs.readFileSync(decoyFile, 'utf8'), 'decoy\n');

    // Symlinked .gemini directory
    const homeBadGemini = path.join(tmpDir, 'home-bad-gemini');
    fs.mkdirSync(homeBadGemini, { recursive: true });
    fs.symlinkSync(decoyDir, path.join(homeBadGemini, '.gemini'), 'dir');
    assert.throws(() => syncAntigravityGlobalRule(homeBadGemini, 'skills'), /Refusing symlinked/);

    // Symlinked agents inside syncAllHarnesses
    const homeSyncBad = path.join(tmpDir, 'home-sync-bad');
    const syncBinDir = path.join(homeSyncBad, 'bin');
    makeStubBinary(syncBinDir, 'agy');
    const syncPluginDir = path.join(homeSyncBad, '.gemini', 'config', 'plugins', 'rainmaker');
    fs.mkdirSync(syncPluginDir, { recursive: true });
    fs.symlinkSync(decoyDir, path.join(syncPluginDir, 'agents'), 'dir');
    assert.throws(
      () => installer.syncAllHarnesses({
        dryRun: false,
        noPull: true,
        env: { ...process.env, HOME: homeSyncBad, USERPROFILE: homeSyncBad, CREW_CONFIG_DIR: path.join(tmpDir, 'crew'), PATH: syncBinDir },
      }),
      /Refusing symlinked/
    );

    // Nested symlink inside agents.disabled during syncAllHarnesses
    const homeSyncNestedBad = path.join(tmpDir, 'home-sync-nested-bad');
    const nestedBinDir = path.join(homeSyncNestedBad, 'bin');
    makeStubBinary(nestedBinDir, 'agy');
    const nestedPluginDir = path.join(homeSyncNestedBad, '.gemini', 'config', 'plugins', 'rainmaker');
    fs.mkdirSync(path.join(nestedPluginDir, 'agents.disabled', 'nested'), { recursive: true });
    fs.symlinkSync(decoyFile, path.join(nestedPluginDir, 'agents.disabled', 'nested', 'evil.md'), 'file');
    assert.throws(
      () => installer.syncAllHarnesses({
        dryRun: false,
        noPull: true,
        env: { ...process.env, HOME: homeSyncNestedBad, USERPROFILE: homeSyncNestedBad, CREW_CONFIG_DIR: path.join(tmpDir, 'crew'), PATH: nestedBinDir },
      }),
      /Refusing symlinked nested entry/
    );
  });
});
