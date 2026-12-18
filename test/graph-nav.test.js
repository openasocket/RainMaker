'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const installer = require('../scripts/install-all');
const {
  normalizeToolingMode: normalizeHookToolingMode,
  rainmakerConfigPath: hookConfigPath,
  findExecutableOnPath,
  readToolingConfig,
  resolveToolingRuntime,
  formatToolingContext,
} = require('../hooks/lib');

const ROOT = path.join(__dirname, '..');

function p(rel) {
  return path.join(ROOT, rel);
}

function readText(rel) {
  return fs.readFileSync(p(rel), 'utf8');
}

function extractPointerBlock(text, labelPattern) {
  const lines = text.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => labelPattern.test(line));
  assert.notStrictEqual(startIdx, -1, `expected pointer line matching ${labelPattern}`);

  const block = [lines[startIdx]];
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) break;
    if (/^(?:#|\d+\.\s|\-\s\*\*)/.test(line)) break;
    block.push(line);
  }
  return block;
}

function withTempDirs(fn) {
  const dirs = [];
  const makeTmp = (prefix) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  try {
    return fn(makeTmp);
  } finally {
    for (const dir of dirs) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
}

function makeFakeExecutable(binDir, name) {
  fs.mkdirSync(binDir, { recursive: true });
  const isWin = process.platform === 'win32';
  const filePath = path.join(binDir, isWin ? `${name}.cmd` : name);
  fs.writeFileSync(
    filePath,
    isWin ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n',
    { mode: 0o755 }
  );
  return filePath;
}

function runSessionStart(cwd, env) {
  const res = spawnSync(process.execPath, [p('hooks/session-start.js')], {
    input: JSON.stringify({ session_id: 'TOOLING-TEST', source: 'startup', cwd }),
    encoding: 'utf8',
    timeout: 8000,
    env: {
      ...process.env,
      RAINMAKER_LEVEL: '',
      CREW_SOLO_PERSONA: 'rainmaker',
      ...env,
    },
  });
  assert.strictEqual(res.status, 0, res.stderr);
  return res.stdout;
}

test('standalone instructions enforce bootstrap-before-skip crew-graph gate, GRAPH-ABSENT signaling, and lazy-load contract for SlopTimize and Graph Nav', () => {
  const graphTokens = [
    'CREW_GRAPH_NAVIGATION_MODE=disabled',
    'command -v crew-graph',
    '.crew/graph.json',
    'crew-flashmob graph build',
    'graph-owner.json',
    'owner=crew-flashmob',
    'crew-graph build --json --owner rainmaker --respect-owner',
    'graph-navigation.md',
    '$CREW_GRAPH_NAVIGATION_PROMPT',
    'executiveModel.graphNavigationPromptPath',
    '$CREW_CONFIG_DIR/registry.json',
    'GRAPH-ABSENT: reason=<...>',
  ];
  const slopTokens = [
    'ST_DISABLED=1',
    'CREW_SLOPTIMIZE_MODE=disabled',
    'command -v st',
    'sloptimize.md',
    '$CREW_SLOPTIMIZE_PROMPT',
    'executiveModel.sloptimizePromptPath',
    '$CREW_CONFIG_DIR/registry.json',
  ];

  for (const rel of ['AGENTS.md', 'skills/rainmaker/SKILL.md', 'agents/rainmaker.md']) {
    const text = readText(rel);

    const graphLines = extractPointerBlock(text, /\*\*Graph Nav(?:igation)?\b/i);
    assert.ok(graphLines.length <= 4, `${rel} graph-nav pointer must stay <= 4 lines (got ${graphLines.length})`);
    const graphText = graphLines.join('\n');
    for (const token of graphTokens) {
      assert.ok(graphText.includes(token), `${rel} graph-nav block missing "${token}"`);
    }
    assert.strictEqual(
      graphText.includes('test -f .crew/graph.json'),
      false,
      `${rel} must not gate out build behind self-defeating "test -f .crew/graph.json"`
    );
    assert.ok(
      graphText.indexOf('command -v crew-graph') < graphText.indexOf('.crew/graph.json'),
      `${rel} must check "command -v crew-graph" before checking missing .crew/graph.json`
    );
    assert.match(graphText, /skip.*non-code\/PM/i, `${rel} must explicitly skip non-code/PM tasks`);
    assert.match(graphText, /literal-grep/i, `${rel} must explicitly skip literal-grep tasks`);
    assert.match(graphText, /ONLY when .*active/i, `${rel} must gate graph lazy-load on active env`);
    assert.match(graphText, /GRAPH-ABSENT/, `${rel} must instruct emitting GRAPH-ABSENT on code-repo skip/failure`);

    const slopLines = extractPointerBlock(text, /\*\*SlopTimize\b/i);
    assert.ok(slopLines.length <= 4, `${rel} sloptimize pointer must stay <= 4 lines (got ${slopLines.length})`);
    const slopText = slopLines.join('\n');
    for (const token of slopTokens) {
      assert.ok(slopText.includes(token), `${rel} sloptimize block missing "${token}"`);
    }
    assert.match(slopText, /zero `st` prefixing/i, `${rel} must enforce zero st prefixing when disabled/absent`);
    assert.match(slopText, /ONLY when active/i, `${rel} must gate st usage on active env`);
  }

  const roiDoc = readText('skills/rainmaker-roi/SKILL.md');
  assert.ok(roiDoc.includes('st gain'), 'skills/rainmaker-roi/SKILL.md must reference st gain');
  assert.ok(roiDoc.includes('st gain --graph-tools'), 'skills/rainmaker-roi/SKILL.md must reference st gain --graph-tools');
  assert.ok(roiDoc.includes('.crew/graph.json'), 'skills/rainmaker-roi/SKILL.md must reference .crew/graph.json');
  assert.ok(roiDoc.includes('command -v st'), 'skills/rainmaker-roi/SKILL.md must gate telemetry on command -v st');
  assert.ok(roiDoc.includes('ST_DISABLED!=1'), 'skills/rainmaker-roi/SKILL.md must respect ST_DISABLED!=1');
  assert.ok(roiDoc.includes('CREW_SLOPTIMIZE_MODE!=disabled'), 'skills/rainmaker-roi/SKILL.md must respect CREW_SLOPTIMIZE_MODE!=disabled');
  assert.match(roiDoc, /separate from estimates/i, 'skills/rainmaker-roi/SKILL.md must separate benchmark data from estimates');
  assert.match(roiDoc, /skip cleanly when unconfigured or disabled/i, 'skills/rainmaker-roi/SKILL.md must skip cleanly when unconfigured or disabled');
});

test('installer CLI flag parsing, validation, and --dry-run JSON reporting', () => {
  const defaults = installer.parseCliArgs([]);
  assert.strictEqual(defaults.sloptimizeMode, undefined);
  assert.strictEqual(defaults.graphNavigationMode, undefined);

  const enabled = installer.parseCliArgs(['--sloptimize', '--graph-nav=enabled']);
  assert.strictEqual(enabled.sloptimizeMode, 'enabled');
  assert.strictEqual(enabled.graphNavigationMode, 'enabled');

  const disabled = installer.parseCliArgs(['--no-sloptimize', '--no-graph-nav']);
  assert.strictEqual(disabled.sloptimizeMode, 'disabled');
  assert.strictEqual(disabled.graphNavigationMode, 'disabled');

  const explicitAuto = installer.parseCliArgs(['--sloptimize=auto', '--graph-nav=auto']);
  assert.strictEqual(explicitAuto.sloptimizeMode, 'auto');
  assert.strictEqual(explicitAuto.graphNavigationMode, 'auto');

  assert.throws(() => installer.parseCliArgs(['--sloptimize=invalid']), /Invalid --sloptimize/);
  assert.throws(() => installer.parseCliArgs(['--sloptimize=']), /Invalid --sloptimize/);
  assert.throws(() => installer.parseCliArgs(['--graph-nav=bogus']), /Invalid --graph-nav/);
  assert.throws(() => installer.parseCliArgs(['--graph-nav=']), /Invalid --graph-nav/);
  assert.throws(() => installer.parseCliArgs(['--bogus-flag']), /Unknown installer option/);

  for (const badFlag of ['--sloptimize=invalid', '--graph-nav=bogus', '--bogus-flag']) {
    const errRes = spawnSync(process.execPath, [p('scripts/install-all.js'), '--dry-run', '--no-pull', badFlag], {
      encoding: 'utf8',
      timeout: 8000,
    });
    assert.strictEqual(errRes.status, 1, `${badFlag} must exit 1`);
    assert.ok(errRes.stderr.trim().length > 0, `${badFlag} must print error to stderr`);
  }

  withTempDirs((makeTmp) => {
    const dryHome = makeTmp('rm-cli-home-');
    const dryXdg = path.join(dryHome, 'xdg');
    const dryCrew = path.join(dryHome, 'crew');
    const dryRes = spawnSync(
      process.execPath,
      [p('scripts/install-all.js'), '--dry-run', '--no-pull', '--json', '--sloptimize=enabled', '--graph-nav=disabled'],
      {
        encoding: 'utf8',
        timeout: 8000,
        env: { ...process.env, HOME: dryHome, USERPROFILE: dryHome, XDG_CONFIG_HOME: dryXdg, CREW_CONFIG_DIR: dryCrew, PATH: '' },
      }
    );
    assert.strictEqual(dryRes.status, 0, dryRes.stderr);
    const report = JSON.parse(dryRes.stdout);
    assert.strictEqual(report.dryRun, true);
    assert.strictEqual(report.tooling.sloptimize, 'enabled');
    assert.strictEqual(report.tooling.graphNavigation, 'disabled');
    assert.strictEqual(report.tooling.persisted, false);
    assert.strictEqual(fs.existsSync(dryXdg), false, '--dry-run must not create XDG_CONFIG_HOME');
    assert.strictEqual(fs.existsSync(dryCrew), false, '--dry-run must not create CREW_CONFIG_DIR');
  });
});

test('CREW_SLOPTIMIZE_MODE and CREW_GRAPH_NAVIGATION_MODE env inheritance and CLI override persistence', () => {
  withTempDirs((makeTmp) => {
    const home = makeTmp('rm-inh-home-');
    const xdg = makeTmp('rm-inh-xdg-');
    const crewDir = makeTmp('rm-inh-crew-');
    const promptsDir = makeTmp('rm-inh-prompts-');

    const slopPrompt = path.join(promptsDir, 'sloptimize.md');
    const graphPrompt = path.join(promptsDir, 'graph-navigation.md');
    fs.writeFileSync(slopPrompt, '# SlopTimize\n', 'utf8');
    fs.writeFileSync(graphPrompt, '# Graph Nav\n', 'utf8');

    // Seed existing RainMaker config.json to verify defaultLevel/persona are preserved
    const cfgPath = installer.rainmakerConfigPath({ HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdg });
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify({ defaultLevel: 'paranoid', persona: 'valentino' }, null, 2) + '\n', 'utf8');

    // 1. Crew-forwarded env vars propagate cleanly on install
    const inheritedRes = spawnSync(
      process.execPath,
      [p('scripts/install-all.js'), '--no-pull', '--json'],
      {
        encoding: 'utf8',
        timeout: 20000,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          XDG_CONFIG_HOME: xdg,
          CREW_CONFIG_DIR: crewDir,
          PATH: '',
          CREW_SLOPTIMIZE_MODE: 'disabled',
          CREW_GRAPH_NAVIGATION_MODE: 'enabled',
          CREW_SLOPTIMIZE_PROMPT: slopPrompt,
          CREW_GRAPH_NAVIGATION_PROMPT: graphPrompt,
          ST_DISABLED: '1',
        },
      }
    );
    assert.strictEqual(inheritedRes.status, 0, inheritedRes.stderr);
    const inheritedReport = JSON.parse(inheritedRes.stdout);
    assert.strictEqual(inheritedReport.tooling.persisted, true);
    assert.strictEqual(inheritedReport.tooling.sloptimize, 'disabled');
    assert.strictEqual(inheritedReport.tooling.graphNavigation, 'enabled');
    assert.strictEqual(inheritedReport.tooling.sloptimizePromptPath, slopPrompt);
    assert.strictEqual(inheritedReport.tooling.graphNavigationPromptPath, graphPrompt);

    const savedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.strictEqual(savedCfg.defaultLevel, 'paranoid');
    assert.strictEqual(savedCfg.persona, 'valentino');
    assert.strictEqual(savedCfg.tooling.sloptimize, 'disabled');
    assert.strictEqual(savedCfg.tooling.graphNavigation, 'enabled');
    assert.strictEqual(savedCfg.tooling.sloptimizePromptPath, slopPrompt);
    assert.strictEqual(savedCfg.tooling.graphNavigationPromptPath, graphPrompt);

    // 2. Explicit CLI flags override Crew env vars
    const overrideRes = spawnSync(
      process.execPath,
      [p('scripts/install-all.js'), '--no-pull', '--json', '--sloptimize=enabled', '--no-graph-nav'],
      {
        encoding: 'utf8',
        timeout: 20000,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          XDG_CONFIG_HOME: xdg,
          CREW_CONFIG_DIR: crewDir,
          PATH: '',
          CREW_SLOPTIMIZE_MODE: 'disabled',
          CREW_GRAPH_NAVIGATION_MODE: 'enabled',
          CREW_SLOPTIMIZE_PROMPT: slopPrompt,
          CREW_GRAPH_NAVIGATION_PROMPT: graphPrompt,
        },
      }
    );
    assert.strictEqual(overrideRes.status, 0, overrideRes.stderr);
    const overrideReport = JSON.parse(overrideRes.stdout);
    assert.strictEqual(overrideReport.tooling.sloptimize, 'enabled');
    assert.strictEqual(overrideReport.tooling.graphNavigation, 'disabled');

    // 3. Fallback inheritance from $CREW_CONFIG_DIR/registry.json when neither CLI nor config.json nor env overrides are set
    const freshXdg = makeTmp('rm-inh-xdg2-');
    const freshCrew = makeTmp('rm-inh-crew2-');
    fs.writeFileSync(
      path.join(freshCrew, 'registry.json'),
      JSON.stringify({
        executiveModel: {
          sloptimizePromptPath: slopPrompt,
          graphNavigationPromptPath: graphPrompt,
          toolingIntegration: { sloptimize: 'enabled', graphNavigation: 'disabled' },
        },
      }),
      'utf8'
    );
    const resolvedFromRegistry = installer.resolveToolingOptions({
      env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: freshXdg, CREW_CONFIG_DIR: freshCrew, PATH: '' },
    });
    assert.strictEqual(resolvedFromRegistry.sloptimize, 'enabled');
    assert.strictEqual(resolvedFromRegistry.graphNavigation, 'disabled');
    assert.strictEqual(resolvedFromRegistry.sloptimizePromptPath, slopPrompt);
    assert.strictEqual(resolvedFromRegistry.graphNavigationPromptPath, graphPrompt);
  });
});

test('environment-validated lazy-load and clean opt-out for SlopTimize and Graph Nav in hooks runtime', () => {
  withTempDirs((makeTmp) => {
    const home = makeTmp('rm-rt-home-');
    const xdg = makeTmp('rm-rt-xdg-');
    const crewDir = makeTmp('rm-rt-crew-');
    const stateDir = makeTmp('rm-rt-state-');
    const binDir = makeTmp('rm-rt-bin-');
    const ws = makeTmp('rm-rt-ws-');
    const promptsDir = makeTmp('rm-rt-prompts-');

    const slopPrompt = path.join(promptsDir, 'sloptimize.md');
    const graphPrompt = path.join(promptsDir, 'graph-navigation.md');
    fs.writeFileSync(slopPrompt, '# SlopTimize Guide\n', 'utf8');
    fs.writeFileSync(graphPrompt, '# Graph Nav Guide\n', 'utf8');

    const baseEnv = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: xdg,
      CREW_CONFIG_DIR: crewDir,
      RAINMAKER_STATE_DIR: stateDir,
      CREW_SLOPTIMIZE_PROMPT: slopPrompt,
      CREW_GRAPH_NAVIGATION_PROMPT: graphPrompt,
      PATH: '',
    };

    // 1. Unconfigured auto mode with empty PATH: both inactive, prompt paths omitted, no Tooling line in session-start
    assert.strictEqual(findExecutableOnPath('st', baseEnv), null);
    const emptyRt = resolveToolingRuntime(ws, baseEnv);
    assert.strictEqual(emptyRt.sloptimize.mode, 'auto');
    assert.strictEqual(emptyRt.sloptimize.active, false);
    assert.strictEqual(emptyRt.sloptimize.disabled, false);
    assert.strictEqual(emptyRt.sloptimize.promptPath, null);
    assert.strictEqual(emptyRt.graphNavigation.active, false);
    assert.strictEqual(emptyRt.graphNavigation.promptPath, null);
    assert.strictEqual(formatToolingContext(ws, baseEnv), '');

    const emptyOut = runSessionStart(ws, baseEnv);
    assert.strictEqual(emptyOut.includes('Tooling:'), false);
    assert.ok(Math.ceil(Buffer.byteLength(emptyOut, 'utf8') / 3.5) <= 1100);

    // 2. Fake st on PATH without repo graph: SlopTimize active, Graph Nav remains inactive
    makeFakeExecutable(binDir, 'st');
    const stOnlyEnv = { ...baseEnv, PATH: binDir };
    const stOnlyRt = resolveToolingRuntime(ws, stOnlyEnv);
    assert.strictEqual(stOnlyRt.sloptimize.active, true);
    assert.strictEqual(stOnlyRt.sloptimize.promptPath, slopPrompt);
    assert.strictEqual(stOnlyRt.graphNavigation.active, false);
    assert.strictEqual(stOnlyRt.graphNavigation.promptPath, null);

    // 3. Fake crew-graph + no local graph: Graph Nav still inactive
    makeFakeExecutable(binDir, 'crew-graph');
    assert.strictEqual(resolveToolingRuntime(ws, stOnlyEnv).graphNavigation.active, false);

    // 4. Add .crew/graph.json (solo owner=rainmaker): both active, session-start stays <= 1100t and leaks zero raw paths
    fs.mkdirSync(path.join(ws, '.crew'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.crew', 'graph.json'),
      JSON.stringify({
        schema: 'crew.code-graph.v1',
        owner: 'rainmaker',
        nodes: [{ id: 'n1', file: 'hooks/tooling.js' }],
        edges: [{ from: 'hooks/lib.js', to: 'hooks/tooling.js' }],
      }),
      'utf8'
    );
    const bothRt = resolveToolingRuntime(ws, stOnlyEnv);
    assert.strictEqual(bothRt.sloptimize.active, true);
    assert.strictEqual(bothRt.graphNavigation.active, true);
    assert.strictEqual(bothRt.graphNavigation.hasCrewGraph, true);
    assert.strictEqual(bothRt.graphNavigation.localGraphPath, '.crew/graph.json');
    assert.strictEqual(bothRt.graphNavigation.localGraphSource, 'crew-graph');
    assert.strictEqual(bothRt.graphNavigation.ownedByFlashmob, false);
    assert.strictEqual(bothRt.graphNavigation.canWriteGraph, true);
    assert.strictEqual(bothRt.graphNavigation.refreshCommand, 'crew-graph build --json --owner rainmaker --respect-owner');
    assert.strictEqual(bothRt.graphNavigation.promptPath, graphPrompt);

    const bothOut = runSessionStart(ws, stOnlyEnv);
    const bothCtx = JSON.parse(bothOut).hookSpecificOutput.additionalContext;
    assert.ok(bothCtx.includes('SlopTimize active'), 'session-start must announce active SlopTimize');
    assert.ok(bothCtx.includes('$CREW_SLOPTIMIZE_PROMPT'), 'session-start must reference symbolic $CREW_SLOPTIMIZE_PROMPT');
    assert.ok(bothCtx.includes('Graph Nav active'), 'session-start must announce active Graph Nav');
    assert.ok(bothCtx.includes('$CREW_GRAPH_NAVIGATION_PROMPT'), 'session-start must reference symbolic $CREW_GRAPH_NAVIGATION_PROMPT');
    assert.strictEqual(bothCtx.includes(promptsDir), false, 'session-start must never leak raw local prompt paths');
    assert.strictEqual(bothCtx.includes(home), false, 'session-start must never leak raw local home paths');
    const bothTokens = Math.ceil(Buffer.byteLength(bothOut, 'utf8') / 3.5);
    assert.ok(bothTokens <= 1100, `solo session-start with both tools active must stay <= 1100t (got ${bothTokens}t)`);

    // 4b. CrewFlashMob claims $CREW_CONFIG_DIR/graph-owner.json -> RainMaker yields writes and delegates refresh
    fs.writeFileSync(
      path.join(crewDir, 'graph-owner.json'),
      JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob', binary: 'crew-graph', storePath: '.crew/graph.json' }),
      'utf8'
    );
    const ownedRt = resolveToolingRuntime(ws, stOnlyEnv);
    assert.strictEqual(ownedRt.graphNavigation.active, true);
    assert.strictEqual(ownedRt.graphNavigation.ownedByFlashmob, true);
    assert.strictEqual(ownedRt.graphNavigation.canWriteGraph, false);
    assert.strictEqual(ownedRt.graphNavigation.graphOwner, 'crew-flashmob');
    assert.strictEqual(ownedRt.graphNavigation.refreshCommand, 'crew-flashmob graph refresh');
    const ownedOut = runSessionStart(ws, stOnlyEnv);
    const ownedCtx = JSON.parse(ownedOut).hookSpecificOutput.additionalContext;
    assert.ok(ownedCtx.includes('CrewFlashMob owns .crew/graph.json'));
    assert.ok(ownedCtx.includes('crew-flashmob graph refresh'));
    assert.strictEqual(ownedCtx.includes(home), false);
    fs.rmSync(path.join(crewDir, 'graph-owner.json'), { force: true });

    // 5. Clean opt-out via persisted config (`--no-sloptimize` / `--no-graph-nav`)
    installer.persistToolingConfig({
      env: baseEnv,
      sloptimizeMode: 'disabled',
      graphNavigationMode: 'disabled',
    });
    const persistedCfg = readToolingConfig(stOnlyEnv);
    assert.strictEqual(persistedCfg.sloptimize, 'disabled');
    assert.strictEqual(persistedCfg.graphNavigation, 'disabled');

    const disabledRt = resolveToolingRuntime(ws, stOnlyEnv);
    assert.strictEqual(disabledRt.sloptimize.active, false);
    assert.strictEqual(disabledRt.sloptimize.disabled, true);
    assert.strictEqual(disabledRt.sloptimize.promptPath, null);
    assert.strictEqual(disabledRt.graphNavigation.active, false);
    assert.strictEqual(disabledRt.graphNavigation.disabled, true);
    assert.strictEqual(disabledRt.graphNavigation.promptPath, null);

    const disabledOut = runSessionStart(ws, stOnlyEnv);
    const disabledCtx = JSON.parse(disabledOut).hookSpecificOutput.additionalContext;
    assert.match(disabledCtx, /SlopTimize disabled.*zero `st` prefixing/);
    assert.match(disabledCtx, /Graph Nav disabled/);

    // 6. ST_DISABLED=1 overrides even persisted sloptimize='enabled'
    installer.persistToolingConfig({
      env: baseEnv,
      sloptimizeMode: 'enabled',
      graphNavigationMode: 'auto',
    });
    const stDisabledRt = resolveToolingRuntime(ws, { ...stOnlyEnv, ST_DISABLED: '1' });
    assert.strictEqual(stDisabledRt.sloptimize.active, false);
    assert.strictEqual(stDisabledRt.sloptimize.disabled, true);
    assert.strictEqual(stDisabledRt.sloptimize.promptPath, null);
    assert.strictEqual(stDisabledRt.graphNavigation.active, true);

    // 7. Persisted sloptimize='enabled' with missing st binary never prefixes st
    const absentStRt = resolveToolingRuntime(ws, baseEnv);
    assert.strictEqual(absentStRt.sloptimize.active, false);
    assert.strictEqual(absentStRt.sloptimize.reason, 'st-not-found');
    assert.strictEqual(normalizeHookToolingMode('invalid', { allowEmpty: false }), null);
    assert.strictEqual(hookConfigPath(baseEnv), installer.rainmakerConfigPath(baseEnv));
  });
});

test('zero eager full-guide prompt bloat and zero hardcoded local paths in committed files', () => {
  const fullGuideMarkers = [
    '## 2. Tool Routing',
    '## 3. Scope, Verification & Refresh',
    '## 2. Everyday Usage (Token-Condensed Shell Output)',
    '## 3. Recovery & Inspection',
    'st rustygraphify query',
    'st rustygraphify explain',
    'st rustygraphify scan --update --no-llm',
    'st search --no-graph',
    'st tee --key',
  ];

  for (const rel of [
    'AGENTS.md',
    'skills/rainmaker/SKILL.md',
    'agents/rainmaker.md',
    'rules/rainmaker.mdc',
    '.github/copilot-instructions.md',
  ]) {
    const text = readText(rel);
    for (const marker of fullGuideMarkers) {
      assert.strictEqual(text.includes(marker), false, `${rel} must not eagerly inline full guide (${marker})`);
    }
  }

  const localHomeRe = new RegExp('/' + '(?:Users|home)/' + '(?!\\.\\.\\.)');
  const workspaceMarker = 'dev-' + 'shit';
  const binaryExtRe = /\.(?:png|jpg|jpeg|gif|webp|ico|icns|woff2?|ttf|pdf)$/i;
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);
  const filesToScan = Array.from(
    new Set([
      ...tracked,
      '.gitignore',
      'test/graph-nav.test.js',
      'scripts/install-all.js',
      'hooks/lib.js',
      'hooks/session-start.js',
    ])
  );

  const privateRgfUrl = 'openasocket/' + 'rustygraphify';
  for (const rel of filesToScan) {
    if (binaryExtRe.test(rel)) continue;
    const abs = p(rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    assert.strictEqual(localHomeRe.test(text), false, `${rel} must not contain hardcoded local home directory paths`);
    assert.strictEqual(text.includes(workspaceMarker), false, `${rel} must not contain local workspace paths`);
    assert.strictEqual(text.toLowerCase().includes(privateRgfUrl), false, `${rel} must not leak private ${privateRgfUrl} URL`);
  }
});

test('.gitignore protects /.crew/graph.json, /.propellerhead-graph/, /rustygraphify-out/, /.sloptimize/, and .crew/flashmob/', () => {
  assert.strictEqual(fs.existsSync(p('.gitignore')), true, '.gitignore must exist at repo root');
  const gitignore = readText('.gitignore');
  assert.match(gitignore, /^\/\.crew\/graph\.json$/m, '.gitignore must protect /.crew/graph.json');
  assert.match(gitignore, /^\/\.propellerhead-graph\/?$/m, '.gitignore must protect /.propellerhead-graph/');
  assert.match(gitignore, /^\/rustygraphify-out\/?$/m, '.gitignore must protect /rustygraphify-out/');
  assert.match(gitignore, /^\/\.sloptimize\/?$/m, '.gitignore must protect /.sloptimize/');
  assert.match(gitignore, /^\.crew\/flashmob\/?$/m, '.gitignore must protect .crew/flashmob/');

  const ignored = execFileSync(
    'git',
    [
      'check-ignore',
      '--no-index',
      '.crew/graph.json',
      '.propellerhead-graph/graph.json',
      'rustygraphify-out/graph.json',
      '.sloptimize/state.json',
      '.crew/flashmob/audit/board.md',
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
    }
  )
    .trim()
    .split(/\r?\n/);
  assert.deepStrictEqual(ignored, [
    '.crew/graph.json',
    '.propellerhead-graph/graph.json',
    'rustygraphify-out/graph.json',
    '.sloptimize/state.json',
    '.crew/flashmob/audit/board.md',
  ]);
});
