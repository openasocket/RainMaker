'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CLAUDE_DEFAULT_IMPORT_LINE,
  CLAUDE_BRIDGE_START,
  CLAUDE_BRIDGE_END,
  discoverClaudeConfigRoots,
  syncSecondaryClaudeMdHygiene,
  parseCliArgs,
  syncAllHarnesses,
} = require('../scripts/install-all');
const { claudeDir, claudeSearchDirs } = require('../hooks/lib');
const { detectCrewEnsemble } = require('../hooks/ensemble');

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeIsolatedEnv(homeDir, crewDir, extra = {}) {
  const env = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    CREW_CONFIG_DIR: crewDir,
    PATH: '',
    ...extra,
  };
  if (!('CLAUDE_CONFIG_DIR' in extra)) delete env.CLAUDE_CONFIG_DIR;
  if (!('CREW_CLAUDE_NO_IMPORT' in extra)) delete env.CREW_CLAUDE_NO_IMPORT;
  if (!('CREW_MANAGED_INSTALL' in extra)) delete env.CREW_MANAGED_INSTALL;
  if (!('CODEX_HOME' in extra)) delete env.CODEX_HOME;
  if (!('CURSOR_CONFIG_DIR' in extra)) delete env.CURSOR_CONFIG_DIR;
  if (!('CREW_HARNESS' in extra)) delete env.CREW_HARNESS;
  if (!('CREW_SOLO_PERSONA' in extra)) delete env.CREW_SOLO_PERSONA;
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return env;
}

function seedCachedClaudePeer(claudeRoot, peerId, version = '1.0.0') {
  const dir = path.join(claudeRoot, 'plugins', 'cache', peerId, peerId, version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: peerId, version }), 'utf8');
  return dir;
}

test('1. discoverClaudeConfigRoots & syncAllHarnesses sync all valid ~/.claude-* profiles when CLAUDE_CONFIG_DIR is unset', () => {
  const tmp = makeTempDir('rm-claude-multi-');
  try {
    const home = path.join(tmp, 'home');
    const crewDir = path.join(tmp, 'crew');
    const defaultRoot = path.join(home, '.claude');
    const fycRoot = path.join(home, '.claude-fyc');
    const iquintRoot = path.join(home, '.claude-iquint');
    const notesDir = path.join(home, '.claude-notes');
    const evilTarget = path.join(tmp, 'evil-target');
    const evilLink = path.join(home, '.claude-evil');

    fs.mkdirSync(defaultRoot, { recursive: true });
    fs.mkdirSync(fycRoot, { recursive: true });
    fs.writeFileSync(path.join(fycRoot, 'settings.json'), '{}\n', 'utf8');
    fs.mkdirSync(path.join(iquintRoot, 'plugins'), { recursive: true });
    fs.mkdirSync(notesDir, { recursive: true });
    fs.writeFileSync(path.join(notesDir, 'notes.txt'), 'not a claude profile\n', 'utf8');
    fs.mkdirSync(evilTarget, { recursive: true });
    fs.writeFileSync(path.join(evilTarget, 'settings.json'), '{}\n', 'utf8');
    fs.symlinkSync(evilTarget, evilLink);

    const env = makeIsolatedEnv(home, crewDir);
    const roots = discoverClaudeConfigRoots(home, env, null);
    assert.deepEqual(roots, [defaultRoot, fycRoot, iquintRoot]);

    const dryReport = syncAllHarnesses({ noPull: true, dryRun: true, harnesses: ['claude'], env });
    const dryClaude = dryReport.results.find((r) => r.id === 'claude');
    assert.equal(dryClaude.detected, true);
    assert.deepEqual(dryClaude.profiles, ['.claude', '.claude-fyc', '.claude-iquint']);
    assert.ok(dryClaude.action.includes('across 3 profiles'));
    assert.equal(fs.existsSync(path.join(fycRoot, 'plugins')), false);

    const report = syncAllHarnesses({ noPull: true, harnesses: ['claude'], env });
    const claudeRes = report.results.find((r) => r.id === 'claude');
    assert.equal(claudeRes.detected, true);
    assert.deepEqual(claudeRes.profiles, ['.claude', '.claude-fyc', '.claude-iquint']);
    assert.ok(claudeRes.action.includes('across 3 profiles'));

    for (const root of [defaultRoot, fycRoot, iquintRoot]) {
      assert.equal(
        fs.existsSync(path.join(root, 'plugins', 'cache', 'rainmaker', 'rainmaker', report.version, 'crew-persona.json')),
        true,
        `expected cache in ${root}`
      );
      assert.equal(
        fs.existsSync(path.join(root, 'plugins', 'marketplaces', 'rainmaker', 'crew-persona.json')),
        true,
        `expected marketplace in ${root}`
      );
      const known = JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'known_marketplaces.json'), 'utf8'));
      assert.equal(known.rainmaker.installLocation, path.join(root, 'plugins', 'marketplaces', 'rainmaker'));
      const installed = JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'installed_plugins.json'), 'utf8'));
      assert.equal(installed.plugins['rainmaker@rainmaker'][0].installPath, path.join(root, 'plugins', 'cache', 'rainmaker', 'rainmaker', report.version));
      const settings = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
      assert.equal(settings.enabledPlugins['rainmaker@rainmaker'], true);
    }

    assert.equal(fs.existsSync(path.join(notesDir, 'plugins')), false);
    assert.equal(fs.existsSync(path.join(evilTarget, 'plugins')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2. explicit CLAUDE_CONFIG_DIR targets ONLY that root and leaves ~/.claude and sibling profiles untouched', () => {
  const tmp = makeTempDir('rm-claude-explicit-');
  try {
    const home = path.join(tmp, 'home');
    const crewDir = path.join(tmp, 'crew');
    const defaultRoot = path.join(home, '.claude');
    const fycRoot = path.join(home, '.claude-fyc');
    const iquintRoot = path.join(home, '.claude-iquint');

    fs.mkdirSync(defaultRoot, { recursive: true });
    fs.mkdirSync(fycRoot, { recursive: true });
    fs.writeFileSync(path.join(fycRoot, 'settings.json'), '{}\n', 'utf8');
    fs.mkdirSync(iquintRoot, { recursive: true });
    fs.writeFileSync(path.join(iquintRoot, 'settings.json'), '{}\n', 'utf8');

    const env = makeIsolatedEnv(home, crewDir, { CLAUDE_CONFIG_DIR: fycRoot });
    const roots = discoverClaudeConfigRoots(home, env, null);
    assert.deepEqual(roots, [fycRoot]);

    const report = syncAllHarnesses({ noPull: true, harnesses: ['claude'], env });
    const claudeRes = report.results.find((r) => r.id === 'claude');
    assert.equal(claudeRes.detected, true);
    assert.deepEqual(claudeRes.profiles, ['.claude-fyc']);

    assert.equal(
      fs.existsSync(path.join(fycRoot, 'plugins', 'cache', 'rainmaker', 'rainmaker', report.version, 'crew-persona.json')),
      true
    );
    assert.equal(fs.existsSync(path.join(defaultRoot, 'plugins')), false);
    assert.equal(fs.existsSync(path.join(iquintRoot, 'plugins')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3. fail-closed symlink rejection for explicit CLAUDE_CONFIG_DIR, ~/.claude, settings.json, and CLAUDE.md', () => {
  const tmp = makeTempDir('rm-claude-symlink-');
  try {
    const home = path.join(tmp, 'home');
    const crewDir = path.join(tmp, 'crew');
    fs.mkdirSync(home, { recursive: true });

    // 3a. Symlinked explicit CLAUDE_CONFIG_DIR
    const realTarget = path.join(tmp, 'real-dir');
    const symConfigDir = path.join(home, '.claude-sym');
    fs.mkdirSync(realTarget, { recursive: true });
    fs.symlinkSync(realTarget, symConfigDir);
    assert.throws(
      () => syncAllHarnesses({ noPull: true, harnesses: ['claude'], env: makeIsolatedEnv(home, crewDir, { CLAUDE_CONFIG_DIR: symConfigDir }) }),
      /Refusing symlink/i
    );
    assert.equal(fs.existsSync(path.join(realTarget, 'plugins')), false);

    // 3b. Symlinked ~/.claude when CLAUDE_CONFIG_DIR is unset
    const homeDefaultSym = path.join(tmp, 'home-default-sym');
    fs.mkdirSync(homeDefaultSym, { recursive: true });
    fs.symlinkSync(realTarget, path.join(homeDefaultSym, '.claude'));
    assert.throws(
      () => syncAllHarnesses({ noPull: true, harnesses: ['claude'], env: makeIsolatedEnv(homeDefaultSym, crewDir) }),
      /Refusing symlink/i
    );

    // 3c. Symlinked settings.json inside secondary profile
    const homeBadSettings = path.join(tmp, 'home-bad-settings');
    const secBadSettings = path.join(homeBadSettings, '.claude-fyc');
    fs.mkdirSync(path.join(homeBadSettings, '.claude'), { recursive: true });
    fs.mkdirSync(secBadSettings, { recursive: true });
    const outsideSettings = path.join(tmp, 'outside-settings.json');
    fs.writeFileSync(outsideSettings, '{"untouched":true}\n', 'utf8');
    fs.symlinkSync(outsideSettings, path.join(secBadSettings, 'settings.json'));
    assert.throws(
      () => syncAllHarnesses({ noPull: true, harnesses: ['claude'], env: makeIsolatedEnv(homeBadSettings, crewDir) }),
      /Refusing symlink/i
    );
    assert.equal(fs.readFileSync(outsideSettings, 'utf8'), '{"untouched":true}\n');

    // 3d. Symlinked CLAUDE.md inside secondary profile
    const homeBadMd = path.join(tmp, 'home-bad-md');
    const secBadMd = path.join(homeBadMd, '.claude-fyc');
    fs.mkdirSync(path.join(homeBadMd, '.claude'), { recursive: true });
    fs.mkdirSync(secBadMd, { recursive: true });
    fs.writeFileSync(path.join(secBadMd, 'settings.json'), '{}\n', 'utf8');
    const outsideMd = path.join(tmp, 'outside.md');
    fs.writeFileSync(outsideMd, '# untouched\n', 'utf8');
    fs.symlinkSync(outsideMd, path.join(secBadMd, 'CLAUDE.md'));
    assert.throws(
      () => syncAllHarnesses({ noPull: true, harnesses: ['claude'], env: makeIsolatedEnv(homeBadMd, crewDir) }),
      /Refusing symlink/i
    );
    assert.equal(fs.readFileSync(outsideMd, 'utf8'), '# untouched\n');
    assert.equal(fs.existsSync(path.join(secBadMd, 'plugins')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('4. secondary CLAUDE.md links @~/.claude/CLAUDE.md, strips duplicate managed blocks, honors CREW_CLAUDE_NO_IMPORT=1, and is idempotent', () => {
  const tmp = makeTempDir('rm-claude-md-hygiene-');
  try {
    const home = path.join(tmp, 'home');
    const crewDir = path.join(tmp, 'crew');
    const defaultRoot = path.join(home, '.claude');
    const fycRoot = path.join(home, '.claude-fyc');
    const iquintRoot = path.join(home, '.claude-iquint');
    const optOutRoot = path.join(tmp, 'claude-optout');

    fs.mkdirSync(defaultRoot, { recursive: true });
    fs.mkdirSync(fycRoot, { recursive: true });
    fs.mkdirSync(iquintRoot, { recursive: true });
    fs.mkdirSync(optOutRoot, { recursive: true });

    fs.writeFileSync(path.join(fycRoot, 'settings.json'), '{}\n', 'utf8');
    fs.writeFileSync(path.join(iquintRoot, 'settings.json'), '{}\n', 'utf8');
    fs.writeFileSync(path.join(optOutRoot, 'settings.json'), '{}\n', 'utf8');

    // Without primary ~/.claude/CLAUDE.md, secondary profiles do not create CLAUDE.md
    const noPrimaryRes = syncSecondaryClaudeMdHygiene(iquintRoot, defaultRoot, {});
    assert.equal(noPrimaryRes.changed, false);
    assert.equal(fs.existsSync(path.join(defaultRoot, 'CLAUDE.md')), false);
    assert.equal(fs.existsSync(path.join(iquintRoot, 'CLAUDE.md')), false);

    // Now seed primary ~/.claude/CLAUDE.md with user rule + managed bridge
    const primaryMdContent = `## Global User Rule\nKeep diffs tight.\n\n${CLAUDE_BRIDGE_START}\nCrew bridge\n${CLAUDE_BRIDGE_END}\n`;
    fs.writeFileSync(path.join(defaultRoot, 'CLAUDE.md'), primaryMdContent, 'utf8');
    // Seed secondary profile with profile note + duplicate bridge block
    fs.writeFileSync(
      path.join(fycRoot, 'CLAUDE.md'),
      `Profile note.\n\n${CLAUDE_BRIDGE_START}\nstale duplicate bridge\n${CLAUDE_BRIDGE_END}\n`,
      'utf8'
    );

    syncAllHarnesses({ noPull: true, harnesses: ['claude'], env: makeIsolatedEnv(home, crewDir) });

    // Primary CLAUDE.md must remain untouched
    assert.equal(fs.readFileSync(path.join(defaultRoot, 'CLAUDE.md'), 'utf8'), primaryMdContent);

    // fycRoot gets @~/.claude/CLAUDE.md, keeps profile note, strips duplicate bridge
    const fycMd = fs.readFileSync(path.join(fycRoot, 'CLAUDE.md'), 'utf8');
    assert.ok(fycMd.startsWith(`${CLAUDE_DEFAULT_IMPORT_LINE}\n`));
    assert.ok(fycMd.includes('Profile note.'));
    assert.equal(fycMd.includes(CLAUDE_BRIDGE_START), false);

    // iquintRoot gets minimal @~/.claude/CLAUDE.md\n
    assert.equal(fs.readFileSync(path.join(iquintRoot, 'CLAUDE.md'), 'utf8'), `${CLAUDE_DEFAULT_IMPORT_LINE}\n`);

    // Second pass is strictly idempotent
    const secondRun = syncSecondaryClaudeMdHygiene(fycRoot, defaultRoot, {});
    assert.equal(secondRun.changed, false);
    assert.equal(secondRun.inheritedDefaultClaudeMd, true);

    // Opt-out via CREW_CLAUDE_NO_IMPORT=1 skips adding @~/.claude/CLAUDE.md
    fs.writeFileSync(path.join(optOutRoot, 'CLAUDE.md'), 'Isolated profile note.\n', 'utf8');
    const optOutRes = syncSecondaryClaudeMdHygiene(optOutRoot, defaultRoot, { CREW_CLAUDE_NO_IMPORT: '1' });
    assert.equal(optOutRes.changed, false);
    assert.equal(optOutRes.inheritedDefaultClaudeMd, false);
    const optOutMd = fs.readFileSync(path.join(optOutRoot, 'CLAUDE.md'), 'utf8');
    assert.equal(optOutMd, 'Isolated profile note.\n');
    assert.equal(optOutMd.includes(CLAUDE_DEFAULT_IMPORT_LINE), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('5. --no-hooks and CREW_MANAGED_INSTALL=1 keep plugins cached, hooks disabled, and disable-model-invocation: true intact', () => {
  const tmp = makeTempDir('rm-claude-nohooks-');
  try {
    assert.equal(parseCliArgs(['--no-hooks']).noHooks, true);
    assert.equal(parseCliArgs([]).noHooks, false);

    const home = path.join(tmp, 'home');
    const crewDir = path.join(tmp, 'crew');
    const defaultRoot = path.join(home, '.claude');
    const fycRoot = path.join(home, '.claude-fyc');
    const cursorRoot = path.join(home, '.cursor');

    fs.mkdirSync(defaultRoot, { recursive: true });
    fs.mkdirSync(fycRoot, { recursive: true });
    fs.writeFileSync(path.join(fycRoot, 'settings.json'), '{}\n', 'utf8');
    fs.mkdirSync(cursorRoot, { recursive: true });

    const report1 = syncAllHarnesses({
      noPull: true,
      noHooks: true,
      harnesses: ['claude', 'cursor'],
      env: makeIsolatedEnv(home, crewDir),
    });
    assert.equal(report1.noHooks, true);

    for (const root of [defaultRoot, fycRoot]) {
      const settings = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
      assert.equal(settings.enabledPlugins['rainmaker@rainmaker'], false);

      const skillsDir = path.join(root, 'plugins', 'cache', 'rainmaker', 'rainmaker', report1.version, 'skills');
      const skillEntries = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory());
      assert.ok(skillEntries.length >= 6);
      for (const ent of skillEntries) {
        const md = fs.readFileSync(path.join(skillsDir, ent.name, 'SKILL.md'), 'utf8');
        assert.match(md, /^disable-model-invocation:\s*true$/m, `skills/${ent.name}/SKILL.md must preserve disable-model-invocation: true`);
      }
    }
    assert.equal(fs.existsSync(path.join(cursorRoot, 'hooks.json')), false);

    // Also verify CREW_MANAGED_INSTALL=1 triggers noHooks mode without CLI flag
    const home2 = path.join(tmp, 'home2');
    fs.mkdirSync(path.join(home2, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(home2, '.cursor'), { recursive: true });
    const report2 = syncAllHarnesses({
      noPull: true,
      harnesses: ['claude', 'cursor'],
      env: makeIsolatedEnv(home2, path.join(tmp, 'crew2'), { CREW_MANAGED_INSTALL: '1' }),
    });
    assert.equal(report2.noHooks, true);
    const settings2 = JSON.parse(fs.readFileSync(path.join(home2, '.claude', 'settings.json'), 'utf8'));
    assert.equal(settings2.enabledPlugins['rainmaker@rainmaker'], false);
    assert.equal(fs.existsSync(path.join(home2, '.cursor', 'hooks.json')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('6. hooks resolve CLAUDE_CONFIG_DIR first with safe read-only fallback to ~/.claude and symlink refusal', () => {
  const tmp = makeTempDir('rm-claude-hook-fallback-');
  try {
    const home = path.join(tmp, 'home');
    const crewDir = path.join(tmp, 'crew');
    const workDir = path.join(tmp, 'work');
    const defaultRoot = path.join(home, '.claude');
    const secondaryRoot = path.join(home, '.claude-iquint');

    fs.mkdirSync(defaultRoot, { recursive: true });
    fs.mkdirSync(secondaryRoot, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });

    seedCachedClaudePeer(defaultRoot, 'neckbeard');
    seedCachedClaudePeer(defaultRoot, 'dealmaker');
    seedCachedClaudePeer(secondaryRoot, 'edgelord');
    fs.writeFileSync(
      path.join(secondaryRoot, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'dealmaker@dealmaker': false } }),
      'utf8'
    );

    // Symlinked peer cache inside ~/.claude must be ignored safely
    const externalDir = path.join(tmp, 'external-hipster');
    fs.mkdirSync(externalDir, { recursive: true });
    fs.symlinkSync(externalDir, path.join(defaultRoot, 'plugins', 'cache', 'hipster'));

    const defaultEnv = makeIsolatedEnv(home, crewDir);
    assert.equal(claudeDir(defaultEnv), defaultRoot);
    assert.deepEqual(claudeSearchDirs(defaultEnv), [defaultRoot]);

    const secEnv = makeIsolatedEnv(home, crewDir, { CLAUDE_CONFIG_DIR: secondaryRoot, CREW_HARNESS: 'claude' });
    assert.equal(claudeDir(secEnv), secondaryRoot);
    assert.deepEqual(claudeSearchDirs(secEnv), [secondaryRoot, defaultRoot]);

    const ensemble = detectCrewEnsemble('rainmaker', workDir, secEnv);
    assert.ok(ensemble.installedPeers.includes('rainmaker'));
    assert.ok(ensemble.installedPeers.includes('edgelord'), 'peer in active CLAUDE_CONFIG_DIR must be detected');
    assert.ok(ensemble.installedPeers.includes('neckbeard'), 'peer in fallback ~/.claude must be detected');
    assert.equal(ensemble.installedPeers.includes('dealmaker'), false, 'explicit disable in active CLAUDE_CONFIG_DIR must block fallback');
    assert.equal(ensemble.installedPeers.includes('hipster'), false, 'symlinked peer cache must be ignored');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
