'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const installer = require('../scripts/install-all');

const ROOT = path.join(__dirname, '..');
const INSTALLER_PATH = path.join(ROOT, 'scripts', 'install-all.js');
const CANONICAL_HARNESSES = [
  'claude',
  'codex',
  'copilot',
  'grok',
  'antigravity',
  'gemini',
  'pi',
  'opencode',
  'cursor',
];

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-harness-target-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeIsolatedEnv(homeDir, crewDir) {
  const env = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    CREW_CONFIG_DIR: crewDir,
    PATH: '',
  };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.CURSOR_CONFIG_DIR;
  delete env.CREW_SLOPTIMIZE_MODE;
  delete env.CREW_GRAPH_NAVIGATION_MODE;
  delete env.CREW_ANTIGRAVITY_MODE;
  return env;
}

function seedAllHarnesses(homeDir) {
  const sentinels = {};

  // Claude
  fs.mkdirSync(path.join(homeDir, '.claude', 'plugins'), { recursive: true });
  const claudeSettings = path.join(homeDir, '.claude', 'settings.json');
  fs.writeFileSync(claudeSettings, JSON.stringify({ theme: 'dark' }, null, 2) + '\n', 'utf8');

  // Codex
  const codexDir = path.join(homeDir, '.codex');
  fs.mkdirSync(codexDir, { recursive: true });
  const codexToml = path.join(codexDir, 'config.toml');
  sentinels.codexToml = 'model = "gpt-5"\n';
  fs.writeFileSync(codexToml, sentinels.codexToml, 'utf8');

  // Grok
  const grokDir = path.join(homeDir, '.grok');
  fs.mkdirSync(path.join(grokDir, 'installed-plugins'), { recursive: true });
  const grokToml = path.join(grokDir, 'config.toml');
  sentinels.grokToml = '[plugins]\nenabled = ["other"]\n';
  fs.writeFileSync(grokToml, sentinels.grokToml, 'utf8');

  // Antigravity
  const agyPlugins = path.join(homeDir, '.gemini', 'config', 'plugins');
  fs.mkdirSync(agyPlugins, { recursive: true });
  const geminiMd = path.join(homeDir, '.gemini', 'GEMINI.md');
  sentinels.geminiMd = '# User Gemini Rules\n';
  fs.writeFileSync(geminiMd, sentinels.geminiMd, 'utf8');

  // Gemini CLI
  fs.mkdirSync(path.join(homeDir, '.gemini', 'extensions'), { recursive: true });

  // Pi
  fs.mkdirSync(path.join(homeDir, '.pi', 'agent', 'extensions'), { recursive: true });

  // OpenCode
  fs.mkdirSync(path.join(homeDir, '.config', 'opencode'), { recursive: true });

  // Cursor
  const cursorDir = path.join(homeDir, '.cursor');
  fs.mkdirSync(cursorDir, { recursive: true });
  const cursorHooks = path.join(cursorDir, 'hooks.json');
  sentinels.cursorHooks = '{"version":1,"hooks":{}}\n';
  fs.writeFileSync(cursorHooks, sentinels.cursorHooks, 'utf8');

  return sentinels;
}

test('crew-persona.json declares installerTargets with all 9 canonical harnesses', () => {
  const persona = JSON.parse(fs.readFileSync(path.join(ROOT, 'crew-persona.json'), 'utf8'));
  assert.deepStrictEqual(persona.installerTargets, {
    schemaVersion: 1,
    flag: '--harness',
    format: 'csv',
    harnesses: CANONICAL_HARNESSES,
  });
});

test('install-all.js --harness / --harnesses CLI parsing, validation, and --help docs', () => {
  assert.strictEqual(installer.parseCliArgs([]).harnesses, undefined);
  assert.deepStrictEqual(installer.parseCliArgs(['--harness', 'claude']).harnesses, ['claude']);
  assert.deepStrictEqual(installer.parseCliArgs(['--harness=claude,codex']).harnesses, ['claude', 'codex']);
  assert.deepStrictEqual(installer.parseCliArgs(['--harnesses', 'pi,opencode']).harnesses, ['pi', 'opencode']);
  assert.deepStrictEqual(installer.parseCliArgs(['--harnesses=grok,gemini,cursor']).harnesses, ['grok', 'gemini', 'cursor']);
  assert.deepStrictEqual(
    installer.parseCliArgs(['--harness', 'CLAUDE,codex', '--harnesses=codex,antigravity', '--harness', 'copilot']).harnesses,
    ['claude', 'codex', 'antigravity', 'copilot']
  );

  for (const badArgs of [
    ['--harness', 'bogus'],
    ['--harness=bogus'],
    ['--harnesses', 'bogus'],
    ['--harnesses=bogus'],
    ['--harness='],
    ['--harnesses='],
    ['--harness'],
    ['--harnesses'],
    ['--harness', 'claude,'],
    ['--harness', ',claude'],
    ['--harness', 'claude,,codex'],
    ['--harness', '--dry-run'],
  ]) {
    assert.throws(() => installer.parseCliArgs(badArgs), /harness/i, `expected rejection for ${JSON.stringify(badArgs)}`);
  }

  const badCli = spawnSync(process.execPath, [INSTALLER_PATH, '--dry-run', '--no-pull', '--harness', 'bogus'], {
    encoding: 'utf8',
    timeout: 8000,
  });
  assert.strictEqual(badCli.status, 1);
  assert.match(badCli.stderr, /Unknown harness "bogus"/);

  const helpCli = spawnSync(process.execPath, [INSTALLER_PATH, '--help'], {
    encoding: 'utf8',
    timeout: 8000,
  });
  assert.strictEqual(helpCli.status, 0);
  assert.ok(helpCli.stdout.includes('--harness <id[,id...]>'), '--help must document --harness <id[,id...]>');
});

test('install-all.js --harness claude targets ONLY claude and strips installerTargets from drop-in descriptor', () => {
  withTempDir((tmpBase) => {
    const home = path.join(tmpBase, 'home');
    const crewDir = path.join(tmpBase, 'crew');
    const sentinels = seedAllHarnesses(home);
    const env = makeIsolatedEnv(home, crewDir);

    const res = spawnSync(
      process.execPath,
      [INSTALLER_PATH, '--no-pull', '--json', '--harness', 'claude'],
      { env, encoding: 'utf8', timeout: 10000 }
    );
    assert.strictEqual(res.status, 0, res.stderr);
    const report = JSON.parse(res.stdout);

    assert.deepStrictEqual(report.selectedHarnesses, ['claude']);

    // Only Claude was detected/synced; all others skipped as not selected
    const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));
    assert.strictEqual(byId.claude.detected, true);
    assert.strictEqual(byId.claude.harness, 'Claude Code');
    for (const other of ['codex', 'grok', 'antigravity', 'gemini', 'copilot', 'pi', 'opencode', 'cursor']) {
      assert.strictEqual(byId[other].detected, false, `${other} must not be detected when unselected`);
      assert.strictEqual(byId[other].selected, false, `${other} must be marked unselected`);
      assert.strictEqual(byId[other].action, 'skipped (not selected)');
      assert.ok(byId[other].harness && !String(byId[other].harness).includes('undefined'), `${other} must have display label`);
    }

    // Claude files were synced
    assert.strictEqual(
      fs.existsSync(path.join(home, '.claude', 'plugins', 'cache', 'rainmaker', 'rainmaker', report.version, 'crew-persona.json')),
      true
    );

    // Every unselected harness directory/file remained completely untouched
    assert.strictEqual(fs.existsSync(path.join(home, '.codex', 'plugins')), false);
    assert.strictEqual(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'), sentinels.codexToml);
    assert.strictEqual(fs.readFileSync(path.join(home, '.grok', 'config.toml'), 'utf8'), sentinels.grokToml);
    assert.deepStrictEqual(fs.readdirSync(path.join(home, '.grok', 'installed-plugins')), []);
    assert.strictEqual(fs.existsSync(path.join(home, '.gemini', 'config', 'plugins', 'rainmaker')), false);
    assert.strictEqual(fs.readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8'), sentinels.geminiMd);
    assert.strictEqual(fs.existsSync(path.join(home, '.gemini', 'extensions', 'rainmaker')), false);
    assert.strictEqual(fs.existsSync(path.join(home, '.config', 'opencode', 'plugins')), false);
    assert.strictEqual(fs.existsSync(path.join(home, '.cursor', 'plugins')), false);
    assert.strictEqual(fs.readFileSync(path.join(home, '.cursor', 'hooks.json'), 'utf8'), sentinels.cursorHooks);

    // Drop-in registry descriptor strips installerTargets while repo crew-persona.json retains it
    const dropInPath = path.join(crewDir, 'registry', 'personas', 'rainmaker.json');
    assert.strictEqual(fs.existsSync(dropInPath), true);
    const dropIn = JSON.parse(fs.readFileSync(dropInPath, 'utf8'));
    assert.strictEqual('installerTargets' in dropIn, false, 'installerTargets must be stripped from drop-in persona JSON');
    assert.strictEqual(dropIn.id, 'rainmaker');

    const repoPersona = JSON.parse(fs.readFileSync(path.join(ROOT, 'crew-persona.json'), 'utf8'));
    assert.ok(repoPersona.installerTargets, 'repo crew-persona.json must retain installerTargets');

    // Formatted report has proper labels for all 9 harnesses and never prints undefined
    const formatted = installer.formatSyncReport(report);
    assert.strictEqual(/\bundefined\b/i.test(formatted), false);
    for (const label of Object.values(installer.HARNESS_LABELS)) {
      assert.ok(formatted.includes(label), `formatted report missing label "${label}"`);
    }
  });
});

test('install-all.js --harness pi leaves opencode untouched and --harness cursor uses proper Cursor label', () => {
  withTempDir((tmpBase) => {
    const home = path.join(tmpBase, 'home');
    const crewDir = path.join(tmpBase, 'crew');
    seedAllHarnesses(home);
    const env = makeIsolatedEnv(home, crewDir);

    const piReport = installer.syncAllHarnesses({ noPull: true, harnesses: ['pi'], env });
    const piById = Object.fromEntries(piReport.results.map((r) => [r.id, r]));
    assert.strictEqual(piById.pi.detected, true);
    assert.strictEqual(piById.opencode.detected, false);
    assert.strictEqual(piById.opencode.action, 'skipped (not selected)');
    assert.strictEqual(fs.existsSync(path.join(home, '.config', 'opencode', 'plugins', 'rainmaker.mjs')), false);

    const cursorReport = installer.syncAllHarnesses({ noPull: true, harnesses: ['cursor'], env });
    const cursorById = Object.fromEntries(cursorReport.results.map((r) => [r.id, r]));
    assert.strictEqual(cursorById.cursor.detected, true);
    assert.strictEqual(cursorById.cursor.harness, 'Cursor');
    assert.strictEqual(cursorById.claude.action, 'skipped (not selected)');
    assert.strictEqual(fs.existsSync(path.join(home, '.cursor', 'plugins', 'rainmaker', 'package.json')), true);
    assert.strictEqual(fs.existsSync(path.join(home, '.claude', 'plugins', 'cache')), false);
  });
});
