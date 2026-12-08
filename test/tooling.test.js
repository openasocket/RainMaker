'use strict';
const test = require('node:test');
const assert = require('node:assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tooling = require('../hooks/tooling');
const hooksLib = require('../hooks/lib');

const ROOT = path.join(__dirname, '..');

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

function makeIsolatedEnv(makeTmp, extra = {}) {
  const home = makeTmp('rm-tooling-home-');
  const xdg = path.join(home, 'xdg');
  const crewDir = path.join(home, 'crew');
  const stateDir = path.join(home, 'state');
  const crewSessionDir = path.join(home, 'crew-sessions');
  fs.mkdirSync(xdg, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(crewSessionDir, { recursive: true });

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: xdg,
    CREW_CONFIG_DIR: crewDir,
    RAINMAKER_STATE_DIR: stateDir,
    CREW_SESSION_STATE_DIR: crewSessionDir,
    PATH: '',
  };
  delete env.RAINMAKER_LEVEL;
  delete env.CREW_SOLO_PERSONA;
  delete env.CREW_ACTIVE_PERSONA;
  delete env.CREW_ENABLED;
  delete env.CREW_EAGER_LOAD;
  delete env.CREW_SLOPTIMIZE_MODE;
  delete env.CREW_GRAPH_NAVIGATION_MODE;
  delete env.CREW_SLOPTIMIZE_ENABLED;
  delete env.CREW_GRAPH_NAVIGATION_ENABLED;
  delete env.CREW_SLOPTIMIZE_PROMPT;
  delete env.CREW_GRAPH_NAVIGATION_PROMPT;
  delete env.ST_DISABLED;
  delete env.SLOP_SERVER_URL;

  return { home, xdg, crewDir, stateDir, env: { ...env, ...extra } };
}

function makeFakeExecutable(binDir, name, { executable = true } = {}) {
  fs.mkdirSync(binDir, { recursive: true });
  const isWin = process.platform === 'win32';
  const filePath = path.join(binDir, isWin ? `${name}.cmd` : name);
  fs.writeFileSync(
    filePath,
    isWin ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n',
    { mode: executable ? 0o755 : 0o644 }
  );
  if (!isWin) {
    fs.chmodSync(filePath, executable ? 0o755 : 0o644);
  }
  return filePath;
}

function runSessionStart(cwd, env, sessionId = 'TOOLING-STANDBY-TEST') {
  const res = childProcess.spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'session-start.js')], {
    input: JSON.stringify({ session_id: sessionId, source: 'startup', cwd }),
    encoding: 'utf8',
    timeout: 8000,
    env,
  });
  assert.strictEqual(res.status, 0, res.stderr);
  return res.stdout;
}

test('zero-byte standby output when st and crew-graph are absent or disabled, plus hooks/lib parity', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-tooling-ws-');
    const binDir = makeTmp('rm-tooling-bin-');
    const { env: baseEnv } = makeIsolatedEnv(makeTmp);

    // 1. Both absent (empty PATH, no local graph): 0 bytes from formatToolingContext and standby SessionStart
    assert.strictEqual(tooling.findExecutableOnPath('st', baseEnv), null);
    assert.strictEqual(tooling.findCrewGraphExecutable(baseEnv), null);
    assert.strictEqual(tooling.findExecutableOnPath('rustygraphify', baseEnv), null);

    const absentRt = tooling.resolveToolingRuntime(ws, baseEnv);
    assert.strictEqual(absentRt.sloptimize.mode, 'auto');
    assert.strictEqual(absentRt.sloptimize.active, false);
    assert.strictEqual(absentRt.sloptimize.disabled, false);
    assert.strictEqual(absentRt.sloptimize.binaryPath, null);
    assert.strictEqual(absentRt.sloptimize.promptPath, null);
    assert.strictEqual(absentRt.sloptimize.reason, 'st-not-found');

    assert.strictEqual(absentRt.graphNavigation.mode, 'auto');
    assert.strictEqual(absentRt.graphNavigation.active, false);
    assert.strictEqual(absentRt.graphNavigation.disabled, false);
    assert.strictEqual(absentRt.graphNavigation.hasCrewGraph, false);
    assert.strictEqual(absentRt.graphNavigation.ownedByFlashmob, false);
    assert.strictEqual(absentRt.graphNavigation.promptPath, null);
    assert.strictEqual(absentRt.graphNavigation.reason, 'unconfigured');

    const absentCtx = tooling.formatToolingContext(ws, baseEnv);
    assert.strictEqual(absentCtx, '');
    assert.strictEqual(Buffer.byteLength(absentCtx, 'utf8'), 0);

    const standbyAbsentOut = runSessionStart(ws, baseEnv, 'STANDBY-ABSENT');
    assert.strictEqual(standbyAbsentOut, '');
    assert.strictEqual(Buffer.byteLength(standbyAbsentOut, 'utf8'), 0);

    // 2. Fake binaries + local graph present, but disabled via modes and ST_DISABLED=1 -> standby SessionStart still emits 0 bytes
    makeFakeExecutable(binDir, 'st');
    makeFakeExecutable(binDir, 'crew-graph');
    fs.mkdirSync(path.join(ws, '.crew'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.crew', 'graph.json'), '{}', 'utf8');

    const disabledEnv = {
      ...baseEnv,
      PATH: binDir,
      CREW_SLOPTIMIZE_MODE: 'disabled',
      CREW_GRAPH_NAVIGATION_MODE: 'disabled',
    };
    const disabledRt = tooling.resolveToolingRuntime(ws, disabledEnv);
    assert.strictEqual(disabledRt.sloptimize.active, false);
    assert.strictEqual(disabledRt.sloptimize.disabled, true);
    assert.strictEqual(disabledRt.sloptimize.binaryPath, null);
    assert.strictEqual(disabledRt.sloptimize.promptPath, null);
    assert.strictEqual(disabledRt.graphNavigation.active, false);
    assert.strictEqual(disabledRt.graphNavigation.disabled, true);
    assert.strictEqual(disabledRt.graphNavigation.promptPath, null);

    const standbyDisabledOut = runSessionStart(ws, disabledEnv, 'STANDBY-DISABLED');
    assert.strictEqual(standbyDisabledOut, '');
    assert.strictEqual(Buffer.byteLength(standbyDisabledOut, 'utf8'), 0);

    const stDisabledEnv = {
      ...baseEnv,
      PATH: binDir,
      ST_DISABLED: '1',
      CREW_GRAPH_NAVIGATION_MODE: 'disabled',
    };
    const stDisabledRt = tooling.resolveToolingRuntime(ws, stDisabledEnv);
    assert.strictEqual(stDisabledRt.sloptimize.active, false);
    assert.strictEqual(stDisabledRt.sloptimize.disabled, true);
    assert.strictEqual(stDisabledRt.sloptimize.binaryPath, null);
    assert.strictEqual(stDisabledRt.sloptimize.reason, 'st-disabled-env');
    assert.strictEqual(runSessionStart(ws, stDisabledEnv, 'STANDBY-ST-DISABLED'), '');

    // 3. hooks/lib.js backward-compatible re-exports preserve identical references/behavior
    for (const fnName of [
      'normalizeToolingMode',
      'rainmakerConfigPath',
      'findExecutableOnPath',
      'findCrewGraphExecutable',
      'readGraphOwner',
      'probeLocalGraphFile',
      'resolveGraphOwnership',
      'readToolingConfig',
      'resolveToolingRuntime',
      'formatToolingContext',
    ]) {
      assert.strictEqual(hooksLib[fnName], tooling[fnName], `hooks/lib.${fnName} must re-export hooks/tooling.${fnName}`);
    }
  });
});

test('tri-state precedence (env > persisted config > Crew registry.json > auto) and invalid mode fail-closed handling', () => {
  withTempDirs((makeTmp) => {
    const promptsDir = makeTmp('rm-tooling-prompts-');
    const regSlopPrompt = path.join(promptsDir, 'reg-slop.md');
    const regExecSlopPrompt = path.join(promptsDir, 'reg-exec-slop.md');
    const regGraphPrompt = path.join(promptsDir, 'reg-graph.md');
    const cfgSlopPrompt = path.join(promptsDir, 'cfg-slop.md');
    const cfgGraphPrompt = path.join(promptsDir, 'cfg-graph.md');
    const envSlopPrompt = path.join(promptsDir, 'env-slop.md');
    const envGraphPrompt = path.join(promptsDir, 'env-graph.md');

    for (const p of [regSlopPrompt, regExecSlopPrompt, regGraphPrompt, cfgSlopPrompt, cfgGraphPrompt, envSlopPrompt, envGraphPrompt]) {
      fs.writeFileSync(p, '# Prompt\n', 'utf8');
    }

    const { crewDir, env } = makeIsolatedEnv(makeTmp);

    // Layer 4: default 'auto'
    const defaultCfg = tooling.readToolingConfig(env);
    assert.deepStrictEqual(defaultCfg, {
      sloptimize: 'auto',
      graphNavigation: 'auto',
      sloptimizePromptPath: null,
      graphNavigationPromptPath: null,
    });
    const defaultOpts = tooling.resolveToolingOptions({ env });
    assert.strictEqual(defaultOpts.sloptimize, 'auto');
    assert.strictEqual(defaultOpts.graphNavigation, 'auto');

    // Layer 3: Crew $CREW_CONFIG_DIR/registry.json overrides auto
    fs.writeFileSync(
      path.join(crewDir, 'registry.json'),
      JSON.stringify({
        executiveModel: {
          sloptimizePromptPath: regExecSlopPrompt,
          graphNavigationPromptPath: regGraphPrompt,
          toolingIntegration: {
            sloptimize: 'enabled',
            graphNavigation: 'disabled',
            sloptimizePromptPath: regSlopPrompt,
          },
        },
      }),
      'utf8'
    );
    const fromRegistry = tooling.readToolingConfig(env);
    assert.strictEqual(fromRegistry.sloptimize, 'enabled');
    assert.strictEqual(fromRegistry.graphNavigation, 'disabled');
    assert.strictEqual(fromRegistry.sloptimizePromptPath, regSlopPrompt);
    assert.strictEqual(fromRegistry.graphNavigationPromptPath, regGraphPrompt);

    // Layer 2: persisted RainMaker config overrides registry.json and preserves unrelated fields
    const cfgPath = tooling.rainmakerConfigPath(env);
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify({ defaultLevel: 'paranoid', persona: 'valentino' }) + '\n', 'utf8');

    const dryPersist = tooling.persistToolingConfig({
      env,
      dryRun: true,
      sloptimizeMode: 'disabled',
      graphNavigationMode: 'enabled',
    });
    assert.strictEqual(dryPersist.persisted, false);
    assert.strictEqual(dryPersist.dryRun, true);
    assert.strictEqual(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).tooling, undefined);

    const persistedRes = tooling.persistToolingConfig({
      env: { ...env, CREW_SLOPTIMIZE_PROMPT: cfgSlopPrompt, CREW_GRAPH_NAVIGATION_PROMPT: cfgGraphPrompt },
      sloptimizeMode: 'disabled',
      graphNavigationMode: 'enabled',
    });
    assert.strictEqual(persistedRes.persisted, true);
    const savedRaw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.strictEqual(savedRaw.defaultLevel, 'paranoid');
    assert.strictEqual(savedRaw.persona, 'valentino');

    const fromPersisted = tooling.readToolingConfig(env);
    assert.strictEqual(fromPersisted.sloptimize, 'disabled');
    assert.strictEqual(fromPersisted.graphNavigation, 'enabled');
    assert.strictEqual(fromPersisted.sloptimizePromptPath, cfgSlopPrompt);
    assert.strictEqual(fromPersisted.graphNavigationPromptPath, cfgGraphPrompt);

    // Layer 1: env vars override persisted config & registry.json; ST_DISABLED=1 forces disabled in resolveToolingOptions/Runtime
    const envOverride = {
      ...env,
      CREW_SLOPTIMIZE_MODE: 'enabled',
      CREW_GRAPH_NAVIGATION_MODE: 'auto',
      CREW_SLOPTIMIZE_PROMPT: envSlopPrompt,
      CREW_GRAPH_NAVIGATION_PROMPT: envGraphPrompt,
    };
    const fromEnv = tooling.readToolingConfig(envOverride);
    assert.strictEqual(fromEnv.sloptimize, 'enabled');
    assert.strictEqual(fromEnv.graphNavigation, 'auto');
    assert.strictEqual(fromEnv.sloptimizePromptPath, envSlopPrompt);
    assert.strictEqual(fromEnv.graphNavigationPromptPath, envGraphPrompt);

    const cliOverride = tooling.resolveToolingOptions({
      env: envOverride,
      sloptimizeMode: 'disabled',
      graphNavigationMode: 'enabled',
    });
    assert.strictEqual(cliOverride.sloptimize, 'disabled');
    assert.strictEqual(cliOverride.graphNavigation, 'enabled');

    // ST_DISABLED=1 overrides persisted 'enabled'
    tooling.persistToolingConfig({ env, sloptimizeMode: 'enabled', graphNavigationMode: 'auto' });
    const stDisabledOpts = tooling.resolveToolingOptions({ env: { ...env, ST_DISABLED: '1' } });
    assert.strictEqual(stDisabledOpts.sloptimize, 'disabled');
    const stDisabledRt = tooling.resolveToolingRuntime(promptsDir, { ...env, ST_DISABLED: '1' });
    assert.strictEqual(stDisabledRt.sloptimize.active, false);
    assert.strictEqual(stDisabledRt.sloptimize.disabled, true);

    // Invalid mode fail-closed handling
    assert.strictEqual(tooling.normalizeToolingMode('bogus', { allowEmpty: false }), null);
    assert.strictEqual(tooling.normalizeToolingMode('', { allowEmpty: false }), null);
    assert.strictEqual(tooling.normalizeToolingMode(undefined, { allowEmpty: true }), 'auto');
    assert.strictEqual(tooling.normalizeToolingMode('ON', { allowEmpty: false }), 'enabled');
    assert.strictEqual(tooling.normalizeToolingMode('0', { allowEmpty: false }), 'disabled');

    assert.throws(() => tooling.parseToolingModeStrict('bogus', '--sloptimize', { allowEmpty: false }), /Invalid --sloptimize/);
    assert.throws(() => tooling.parseToolingModeStrict('', '--graph-nav', { allowEmpty: false }), /Invalid --graph-nav/);

    assert.throws(() => tooling.resolveToolingOptions({ sloptimizeMode: 'bogus', env }), /Invalid --sloptimize/);
    assert.throws(() => tooling.resolveToolingOptions({ graphNavigationMode: 'nope', env }), /Invalid --graph-nav/);
    assert.throws(
      () => tooling.resolveToolingOptions({ env: { ...env, CREW_SLOPTIMIZE_MODE: 'bogus' } }),
      /Invalid CREW_SLOPTIMIZE_MODE/
    );
    assert.throws(
      () => tooling.resolveToolingOptions({ env: { ...env, CREW_GRAPH_NAVIGATION_MODE: 'invalid' } }),
      /Invalid CREW_GRAPH_NAVIGATION_MODE/
    );

    // Invalid modes in readToolingConfig fall back safely to lower valid layers / auto; unsafe prompt paths rejected
    const fallbackCfg = tooling.readToolingConfig({
      ...env,
      CREW_SLOPTIMIZE_MODE: 'invalid-mode',
      CREW_SLOPTIMIZE_PROMPT: `${envSlopPrompt}\ninjected`,
      CREW_GRAPH_NAVIGATION_PROMPT: promptsDir, // directory, not regular file
    });
    assert.strictEqual(fallbackCfg.sloptimize, 'enabled'); // falls back to valid persisted config
    assert.strictEqual(fallbackCfg.sloptimizePromptPath, cfgSlopPrompt); // skips invalid env prompt
    assert.strictEqual(fallbackCfg.graphNavigationPromptPath, cfgGraphPrompt); // skips directory prompt
  });
});

test('symlinked config/prompt refusal via lib/fs-safe.js, PATH validation, and zero shell invocation', () => {
  withTempDirs((makeTmp) => {
    const decoyDir = makeTmp('rm-tooling-decoy-');
    const decoyCfg = path.join(decoyDir, 'decoy-config.json');
    fs.writeFileSync(
      decoyCfg,
      JSON.stringify({ tooling: { sloptimize: 'disabled', graphNavigation: 'disabled' } }) + '\n',
      'utf8'
    );
    const decoyPrompt = path.join(decoyDir, 'decoy-prompt.md');
    fs.writeFileSync(decoyPrompt, '# Decoy Prompt\n', 'utf8');

    // 1. Symlinked RainMaker config.json refused on read and write
    const { env: env1 } = makeIsolatedEnv(makeTmp);
    const cfgPath1 = tooling.rainmakerConfigPath(env1);
    fs.mkdirSync(path.dirname(cfgPath1), { recursive: true });
    fs.symlinkSync(decoyCfg, cfgPath1, 'file');

    const cfgFromSymlink = tooling.readToolingConfig(env1);
    assert.strictEqual(cfgFromSymlink.sloptimize, 'auto');
    assert.strictEqual(cfgFromSymlink.graphNavigation, 'auto');

    assert.throws(
      () => tooling.persistToolingConfig({ env: env1, sloptimizeMode: 'enabled' }),
      /Refusing symlinked/
    );
    assert.strictEqual(JSON.parse(fs.readFileSync(decoyCfg, 'utf8')).tooling.sloptimize, 'disabled');

    // 2. Symlinked ancestor directory for RainMaker config refused on persist and ignored on read
    const { xdg: xdg2, env: env2 } = makeIsolatedEnv(makeTmp);
    fs.symlinkSync(decoyDir, path.join(xdg2, 'rainmaker'), 'dir');
    assert.throws(
      () => tooling.persistToolingConfig({ env: env2, sloptimizeMode: 'enabled' }),
      /Refusing symlinked/
    );

    // 3. Symlinked Crew registry.json ignored via lib/fs-safe.js
    const { crewDir: crew3, env: env3 } = makeIsolatedEnv(makeTmp);
    const decoyRegistry = path.join(decoyDir, 'decoy-registry.json');
    fs.writeFileSync(
      decoyRegistry,
      JSON.stringify({ executiveModel: { toolingIntegration: { sloptimize: 'disabled' } } }),
      'utf8'
    );
    fs.symlinkSync(decoyRegistry, path.join(crew3, 'registry.json'), 'file');
    const regRead = tooling.readCrewRegistryTooling(env3);
    assert.strictEqual(regRead.sloptimize, undefined);
    assert.strictEqual(tooling.readToolingConfig(env3).sloptimize, 'auto');

    // 4. Symlinked prompt files & symlinked ancestor prompt directory rejected
    const { env: env4 } = makeIsolatedEnv(makeTmp);
    const linkDir = makeTmp('rm-tooling-links-');
    const symPrompt = path.join(linkDir, 'sym-slop.md');
    fs.symlinkSync(decoyPrompt, symPrompt, 'file');
    const symParentDir = path.join(linkDir, 'sym-parent');
    fs.symlinkSync(decoyDir, symParentDir, 'dir');

    assert.strictEqual(tooling.sanitizeRegularPromptFile(symPrompt), null);
    assert.strictEqual(tooling.sanitizeRegularPromptFile(path.join(symParentDir, 'decoy-prompt.md')), null);
    assert.strictEqual(tooling.sanitizeRegularPromptFile('bad\0path.md'), null);

    const cfgWithSymPrompt = tooling.readToolingConfig({
      ...env4,
      CREW_SLOPTIMIZE_PROMPT: symPrompt,
      CREW_GRAPH_NAVIGATION_PROMPT: path.join(symParentDir, 'decoy-prompt.md'),
    });
    assert.strictEqual(cfgWithSymPrompt.sloptimizePromptPath, null);
    assert.strictEqual(cfgWithSymPrompt.graphNavigationPromptPath, null);

    // 5. Symlinked graph files (.crew/graph.json, .propellerhead-graph/graph.json, rustygraphify-out/graph.json) & graph-owner.json fail closed
    const ws = makeTmp('rm-tooling-graph-ws-');
    const binDir = makeTmp('rm-tooling-graph-bin-');
    makeFakeExecutable(binDir, 'crew-graph');
    const nonExecBin = makeFakeExecutable(binDir, 'st', { executable: false });
    if (process.platform !== 'win32') {
      assert.strictEqual(tooling.findExecutableOnPath('st', { PATH: binDir }), null);
      assert.ok(fs.existsSync(nonExecBin));
    }
    // Reject path-traversal or slash-containing binary names
    assert.strictEqual(tooling.findExecutableOnPath('../st', { PATH: binDir }), null);
    assert.strictEqual(tooling.findExecutableOnPath('sub/crew-graph', { PATH: binDir }), null);
    assert.strictEqual(tooling.findExecutableOnPath('sub\\crew-graph', { PATH: binDir }), null);

    const targetGraph = path.join(decoyDir, 'graph.json');
    fs.writeFileSync(targetGraph, '{}', 'utf8');
    fs.mkdirSync(path.join(ws, '.crew'), { recursive: true });
    fs.symlinkSync(targetGraph, path.join(ws, '.crew', 'graph.json'), 'file');

    const symGraphRt = tooling.resolveToolingRuntime(ws, { ...env4, PATH: binDir });
    assert.strictEqual(symGraphRt.graphNavigation.hasLocalGraph, false);
    assert.strictEqual(symGraphRt.graphNavigation.active, false);

    // Symlinked graph-owner.json is refused fail-closed
    const decoyOwner = path.join(decoyDir, 'graph-owner.json');
    fs.writeFileSync(decoyOwner, JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob' }), 'utf8');
    const { crewDir: crew4, env: envOwnerSym } = makeIsolatedEnv(makeTmp);
    fs.symlinkSync(decoyOwner, path.join(crew4, 'graph-owner.json'), 'file');
    const symOwner = tooling.readGraphOwner(envOwnerSym);
    assert.strictEqual(symOwner.symlinkRejected, true);
    assert.strictEqual(symOwner.ownedByFlashmob, false);
    assert.throws(() => tooling.readGraphOwner(envOwnerSym, { strict: true }), /Refusing symlinked/);

    // 6. Zero shell / child_process / network invocation (static & dynamic guard)
    const source = fs.readFileSync(path.join(ROOT, 'hooks', 'tooling.js'), 'utf8');
    assert.strictEqual(/\bchild_process\b/.test(source), false, 'hooks/tooling.js must not import child_process');
    assert.strictEqual(/\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(/.test(source), false, 'hooks/tooling.js must not invoke shells/subprocesses');
    assert.strictEqual(/(?:\b(?:fetch|https?)\s*\(|require\(\s*['"](?:node:)?https?['"]\s*\))/.test(source), false, 'hooks/tooling.js must not perform network calls');

    const originals = {
      spawn: childProcess.spawn,
      spawnSync: childProcess.spawnSync,
      exec: childProcess.exec,
      execSync: childProcess.execSync,
      execFile: childProcess.execFile,
      execFileSync: childProcess.execFileSync,
    };
    for (const key of Object.keys(originals)) {
      childProcess[key] = () => {
        throw new Error(`Unexpected child_process.${key} invocation from hooks/tooling.js`);
      };
    }
    try {
      tooling.findExecutableOnPath('crew-graph', { PATH: binDir });
      tooling.findCrewGraphExecutable({ ...env4, PATH: binDir });
      tooling.readGraphOwner(env4);
      tooling.probeLocalGraphFile(ws);
      tooling.resolveGraphOwnership(ws, env4);
      tooling.readToolingConfig(env4);
      tooling.resolveToolingOptions({ env: env4 });
      tooling.persistToolingConfig({ env: env4, sloptimizeMode: 'auto', graphNavigationMode: 'auto' });
      tooling.resolveToolingRuntime(ws, { ...env4, PATH: binDir });
      tooling.formatToolingContext(ws, { ...env4, PATH: binDir });
    } finally {
      for (const key of Object.keys(originals)) {
        childProcess[key] = originals[key];
      }
    }
  });
});

test('graph discovery precedence (.crew/graph.json -> .propellerhead-graph/graph.json -> rustygraphify-out/graph.json) and Option A ownership deferral', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-prec-ws-');
    const binDir = makeTmp('rm-prec-bin-');
    const { crewDir, env } = makeIsolatedEnv(makeTmp);
    makeFakeExecutable(binDir, 'crew-graph');
    const activeEnv = { ...env, PATH: binDir };

    // 1. Legacy rustygraphify-out/graph.json fallback
    fs.mkdirSync(path.join(ws, 'rustygraphify-out'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'rustygraphify-out', 'graph.json'), '{}', 'utf8');
    let probe = tooling.probeLocalGraphFile(ws);
    assert.strictEqual(probe.exists, true);
    assert.strictEqual(probe.relPath, 'rustygraphify-out/graph.json');
    assert.strictEqual(probe.source, 'rustygraphify');
    assert.strictEqual(probe.legacy, true);

    // 2. Legacy .propellerhead-graph/graph.json overrides rustygraphify-out/graph.json
    fs.mkdirSync(path.join(ws, '.propellerhead-graph'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.propellerhead-graph', 'graph.json'),
      JSON.stringify({
        schema: 'propellerhead.code-graph.v1',
        nodes: [{ id: 'n1', file: 'a.js' }],
        edges: [{ from: 'a.js', to: 'b.js' }],
      }),
      'utf8'
    );
    probe = tooling.probeLocalGraphFile(ws);
    assert.strictEqual(probe.relPath, '.propellerhead-graph/graph.json');
    assert.strictEqual(probe.source, 'propeller-graph');
    assert.strictEqual(probe.schema, 'propellerhead.code-graph.v1');
    assert.strictEqual(probe.legacy, true);

    // 3. Canonical .crew/graph.json overrides both legacy paths; solo owner defaults to rainmaker
    fs.mkdirSync(path.join(ws, '.crew'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.crew', 'graph.json'),
      JSON.stringify({
        schema: 'crew.code-graph.v1',
        owner: 'rainmaker',
        nodes: [{ id: 'n1', file: 'a.js' }],
        edges: [{ from: 'a.js', to: 'b.js' }],
      }),
      'utf8'
    );
    let rt = tooling.resolveToolingRuntime(ws, activeEnv);
    assert.strictEqual(rt.graphNavigation.localGraphPath, '.crew/graph.json');
    assert.strictEqual(rt.graphNavigation.localGraphSource, 'crew-graph');
    assert.strictEqual(rt.graphNavigation.ownedByFlashmob, false);
    assert.strictEqual(rt.graphNavigation.canWriteGraph, true);
    assert.strictEqual(rt.graphNavigation.graphOwner, 'rainmaker');
    assert.strictEqual(rt.graphNavigation.refreshCommand, 'crew-graph build --json --owner rainmaker --respect-owner');

    // 4. Local .crew/graph.json owner="crew-flashmob" triggers read-only deferral even without global graph-owner.json
    fs.writeFileSync(
      path.join(ws, '.crew', 'graph.json'),
      JSON.stringify({ schema: 'crew.code-graph.v1', owner: 'crew-flashmob' }),
      'utf8'
    );
    rt = tooling.resolveToolingRuntime(ws, activeEnv);
    assert.strictEqual(rt.graphNavigation.ownedByFlashmob, true);
    assert.strictEqual(rt.graphNavigation.canWriteGraph, false);
    assert.strictEqual(rt.graphNavigation.graphOwner, 'crew-flashmob');
    assert.strictEqual(rt.graphNavigation.refreshCommand, 'crew-flashmob graph refresh');

    // 5. Global $CREW_CONFIG_DIR/graph-owner.json owner="crew-flashmob" triggers deferral regardless of local graph owner
    fs.writeFileSync(
      path.join(ws, '.crew', 'graph.json'),
      JSON.stringify({ schema: 'crew.code-graph.v1', owner: 'rainmaker' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(crewDir, 'graph-owner.json'),
      JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob' }),
      'utf8'
    );
    rt = tooling.resolveToolingRuntime(ws, activeEnv);
    assert.strictEqual(rt.graphNavigation.ownedByFlashmob, true);
    assert.strictEqual(rt.graphNavigation.canWriteGraph, false);
    assert.strictEqual(rt.graphNavigation.refreshCommand, 'crew-flashmob graph refresh');
    assert.ok(tooling.formatToolingContext(ws, activeEnv).includes('CrewFlashMob owns .crew/graph.json'));
  });
});
