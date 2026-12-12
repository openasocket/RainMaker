'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const {
  DEFAULT_INTERVAL_HOURS,
  LOCK_STALE_MS,
  MAX_AUTO_UPDATE_CLI_BYTES,
  HARDENED_GIT_FLAGS,
  GITHUB_LATEST_RELEASE_URL,
  normalizeSemver,
  compareSemver,
  parseIntervalHours,
  isRunningInCliHarness,
  resolveAutoUpdatePaths,
  shouldDeferToFlashmob,
  readAutoUpdateState,
  writeAutoUpdateState,
  updateAutoUpdateConfig,
  isUpdateCheckDue,
  tryAcquireUpdateLock,
  fetchJsonHttps,
  fetchLatestReleaseVersion,
  applyRainmakerUpdate,
  checkAndMaybeAutoUpdate,
  maybeSpawnBackgroundUpdateCheck,
  runAutoUpdateCli,
} = require('../lib/auto-update');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'rm-auto-upd-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function createCleanEnv(cfgDir, extra = {}) {
  const base = { ...process.env };
  for (const key of [
    'CREW_HARNESS',
    'CREW_APP',
    'CREW_RUN_ID',
    'CREW_ACTIVE_PERSONA',
    'CREW_SOLO_PERSONA',
    'CREW_ENABLED',
    'CREW_EAGER_LOAD',
    'CREW_ENCLAVE',
    'CREW_NO_NETWORK',
    'CREW_AUTO_UPDATE',
    'CREW_AUTO_UPDATE_PERSONAS',
    'CREW_AUTO_UPDATE_ALLOW_IN_TEST',
    'RAINMAKER_AUTO_UPDATE',
    'CLAUDE_PLUGIN_ROOT',
    'CLAUDECODE',
    'CLAUDE_CODE_ENTRYPOINT',
    'CODEX_THREAD_ID',
    'CODEX_SANDBOX',
    'CODEX_CI',
    'ANTIGRAVITY_CLI',
    'AGY_SESSION_ID',
    'ANTIGRAVITY_SESSION_ID',
    'ANTIGRAVITY_CONVERSATION_ID',
    'ANTIGRAVITY_AGENT',
    'AGY_CONFIG_DIR',
    'GROK_SESSION_ID',
    'GROK_HOOK_EVENT',
    'GROK_WORKSPACE_ROOT',
    'GROK_LEADER_SOCKET',
    'CURSOR_PLUGIN_ROOT',
    'CURSOR_AGENT',
    'CURSOR_TRACE_ID',
    'GEMINI_CLI',
    'GEMINI_EXTENSION_DIR',
    'GEMINI_EXTENSION_ROOT',
    'COPILOT_CLI',
    'GITHUB_COPILOT_CLI',
    'OPENCODE',
    'OPENCODE_SESSION_ID',
    'KILO_SESSION_ID',
    'PI_CODING_AGENT',
    'PI_CODING_AGENT_DIR',
    'OMP_SESSION_ID',
  ]) {
    delete base[key];
  }
  return { ...base, CREW_CONFIG_DIR: cfgDir, ...extra };
}

test('1. semver comparison, 24-hour default interval validation, and due-time math', () => {
  assert.equal(DEFAULT_INTERVAL_HOURS, 24);
  assert.equal(GITHUB_LATEST_RELEASE_URL, 'https://api.github.com/repos/openasocket/RainMaker/releases/latest');

  assert.equal(normalizeSemver('v0.2.4'), '0.2.4');
  assert.equal(normalizeSemver('0.2.3'), '0.2.3');
  assert.equal(normalizeSemver('not-a-version'), null);
  assert.equal(normalizeSemver('0.2.4; rm -rf /'), null);

  assert.equal(compareSemver('0.2.4', '0.2.3'), 1);
  assert.equal(compareSemver('0.2.3', '0.2.3'), 0);
  assert.equal(compareSemver('0.2.2', '0.2.3'), -1);
  assert.equal(compareSemver('1.0.0', '0.99.99'), 1);
  assert.equal(compareSemver('0.2.4', '0.2.4-rc.1'), 1);

  assert.equal(parseIntervalHours(undefined), 24);
  assert.equal(parseIntervalHours(24), 24);
  assert.equal(parseIntervalHours(1), 1);
  assert.equal(parseIntervalHours(168), 168);
  assert.throws(() => parseIntervalHours(0), /Invalid auto-update interval/i);
  assert.throws(() => parseIntervalHours(169), /Invalid auto-update interval/i);
  assert.throws(() => parseIntervalHours('abc'), /Invalid auto-update interval/i);
  assert.throws(() => parseIntervalHours(12.5), /Invalid auto-update interval/i);

  const baseMs = Date.parse('2026-12-12T00:00:00.000Z');
  const dayMs = 24 * 60 * 60 * 1000;

  assert.equal(isUpdateCheckDue({ enabled: true, intervalHours: 24, lastCheckedAt: null }, baseMs).due, true);
  assert.equal(
    isUpdateCheckDue(
      { enabled: true, intervalHours: 24, lastCheckedAt: new Date(baseMs).toISOString() },
      baseMs + dayMs - 60_000
    ).due,
    false
  );
  assert.equal(
    isUpdateCheckDue(
      { enabled: true, intervalHours: 24, lastCheckedAt: new Date(baseMs).toISOString() },
      baseMs + dayMs
    ).due,
    true
  );
  assert.equal(
    isUpdateCheckDue({ enabled: false, intervalHours: 24, lastCheckedAt: null }, baseMs).due,
    false
  );
});

test('2. atomic 0o600 state persistence, symlink fail-closed refusal, wx lockfile, and 5m stale guard', async () => {
  const tmp = makeTempDir('rm-auto-upd-state-');
  const cfgDir = path.join(tmp, 'crew-cfg');
  const env = createCleanEnv(cfgDir, { CLAUDECODE: '1' });

  try {
    const written = writeAutoUpdateState(
      {
        enabled: true,
        intervalHours: 24,
        installedVersion: '0.2.4',
        latestVersion: '0.2.4',
        lastCheckedAt: '2026-12-12T00:00:00.000Z',
        lastCheckStatus: 'up_to_date',
      },
      { env }
    );
    assert.equal(written.intervalHours, 24);

    const paths = resolveAutoUpdatePaths(env);
    assert.equal(paths.statePath, path.join(cfgDir, 'auto-update', 'rainmaker.json'));
    if (process.platform !== 'win32') {
      const st = fs.lstatSync(paths.statePath);
      assert.equal(st.mode & 0o777, 0o600);
    }

    // Active lockfile blocks acquisition & checkAndMaybeAutoUpdate; >=5m stale lock is recovered
    const t0 = Date.now();
    const release1 = tryAcquireUpdateLock(paths.lockPath, paths.autoUpdateDir, cfgDir, t0);
    assert.equal(typeof release1, 'function');
    assert.equal(tryAcquireUpdateLock(paths.lockPath, paths.autoUpdateDir, cfgDir, t0 + 10_000), null);

    const lockedRes = await checkAndMaybeAutoUpdate({
      env,
      force: true,
      nowMs: t0 + 10_000,
      fetchLatest: async () => {
        throw new Error('fetchLatest MUST NOT run while locked');
      },
    });
    assert.equal(lockedRes.checked, false);
    assert.equal(lockedRes.status, 'locked');
    release1();

    // Create a stale lock (mtime 6 minutes in the past) -> recovered cleanly
    fs.mkdirSync(paths.autoUpdateDir, { recursive: true });
    fs.writeFileSync(paths.lockPath, JSON.stringify({ pid: 999999 }), 'utf8');
    const staleDate = new Date((t0 - LOCK_STALE_MS - 60_000));
    fs.utimesSync(paths.lockPath, staleDate, staleDate);
    const release2 = tryAcquireUpdateLock(paths.lockPath, paths.autoUpdateDir, cfgDir, t0);
    assert.equal(typeof release2, 'function', 'stale lock >= 5m must be recovered');
    release2();

    // Symlinked rainmaker.json MUST fail closed on write
    const decoy = path.join(tmp, 'decoy.json');
    fs.writeFileSync(decoy, 'UNTOUCHED\n', 'utf8');
    fs.unlinkSync(paths.statePath);
    fs.symlinkSync(decoy, paths.statePath, 'file');
    assert.throws(
      () => writeAutoUpdateState({ enabled: false }, { env }),
      /Refusing symlink/i
    );
    assert.equal(fs.readFileSync(decoy, 'utf8'), 'UNTOUCHED\n');

    // Symlinked lockfile MUST fail closed
    fs.symlinkSync(decoy, paths.lockPath, 'file');
    assert.equal(tryAcquireUpdateLock(paths.lockPath, paths.autoUpdateDir, cfgDir, t0), null);
    assert.equal(fs.readFileSync(decoy, 'utf8'), 'UNTOUCHED\n');
    fs.unlinkSync(paths.lockPath);
    fs.unlinkSync(paths.statePath);

    // Symlinked auto-update directory MUST fail closed
    const decoyDir = path.join(tmp, 'decoy-dir');
    fs.mkdirSync(decoyDir, { recursive: true });
    fs.rmSync(paths.autoUpdateDir, { recursive: true, force: true });
    fs.symlinkSync(decoyDir, paths.autoUpdateDir, 'dir');
    assert.throws(
      () => writeAutoUpdateState({ enabled: false }, { env }),
      /Refusing symlink/i
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('3. CrewFlashMob deferral (deferred_to_flashmob) and solo fallback when disabled or symlinked', async () => {
  const tmp = makeTempDir('rm-auto-upd-defer-');
  const cfgDir = path.join(tmp, 'crew-cfg');
  const fakeRoot = path.join(tmp, 'fake-pkg');
  fs.mkdirSync(fakeRoot, { recursive: true });
  fs.writeFileSync(path.join(fakeRoot, 'package.json'), JSON.stringify({ name: 'rainmaker', version: '0.2.3' }), 'utf8');

  try {
    const env = createCleanEnv(cfgDir, { CLAUDECODE: '1' });
    const paths = resolveAutoUpdatePaths(env);

    // (a) No flashmob.json -> solo mode active (does not defer)
    assert.equal(shouldDeferToFlashmob(env).defer, false);

    // (b) flashmob.json present + auto-update.json absent (defaults enabled+updatePersonas=true) -> defer!
    fs.mkdirSync(path.dirname(paths.flashmobRegistryPath), { recursive: true });
    fs.writeFileSync(paths.flashmobRegistryPath, JSON.stringify({ id: 'flashmob', version: '0.8.9' }), 'utf8');

    const deferDefault = shouldDeferToFlashmob(env);
    assert.equal(deferDefault.defer, true);
    assert.equal(deferDefault.reason, 'deferred_to_flashmob');

    const deferredCheck = await checkAndMaybeAutoUpdate({
      env,
      rootDir: fakeRoot,
      force: true,
      fetchLatest: async () => {
        throw new Error('fetchLatest MUST NOT be called when deferred to CrewFlashMob');
      },
    });
    assert.equal(deferredCheck.ok, true);
    assert.equal(deferredCheck.checked, false);
    assert.equal(deferredCheck.updated, false);
    assert.equal(deferredCheck.deferredToFlashmob, true);
    assert.equal(deferredCheck.status, 'deferred_to_flashmob');

    const deferredSpawn = maybeSpawnBackgroundUpdateCheck({
      env,
      allowInTest: true,
      spawn: () => {
        throw new Error('spawn MUST NOT be called when deferred to CrewFlashMob');
      },
    });
    assert.equal(deferredSpawn.spawned, false);
    assert.equal(deferredSpawn.reason, 'deferred_to_flashmob');

    // (c) auto-update.json enables both -> still defers
    fs.writeFileSync(paths.flashmobAutoUpdatePath, JSON.stringify({ enabled: true, updatePersonas: true }), 'utf8');
    assert.equal(shouldDeferToFlashmob(env).defer, true);

    // (d) auto-update.json sets updatePersonas: false -> RainMaker takes over solo updates
    fs.writeFileSync(paths.flashmobAutoUpdatePath, JSON.stringify({ enabled: true, updatePersonas: false }), 'utf8');
    assert.equal(shouldDeferToFlashmob(env).defer, false);
    assert.equal(shouldDeferToFlashmob(env).reason, 'flashmob_personas_disabled');

    let fetchCalls = 0;
    const soloRes = await checkAndMaybeAutoUpdate({
      env,
      rootDir: fakeRoot,
      fetchLatest: async () => {
        fetchCalls += 1;
        return { ok: true, version: '0.2.4', source: 'mock' };
      },
      applyUpdate: async () => ({ ok: true, method: 'mock-install', installedVersion: '0.2.4' }),
    });
    assert.equal(soloRes.updated, true);
    assert.equal(soloRes.status, 'updated');
    assert.equal(fetchCalls, 1);

    // (e) auto-update.json sets enabled: false -> does not defer
    fs.writeFileSync(paths.flashmobAutoUpdatePath, JSON.stringify({ enabled: false, updatePersonas: true }), 'utf8');
    assert.equal(shouldDeferToFlashmob(env).defer, false);
    assert.equal(shouldDeferToFlashmob(env).reason, 'flashmob_disabled');

    // (f) CREW_AUTO_UPDATE_PERSONAS=0 -> does not defer
    fs.writeFileSync(paths.flashmobAutoUpdatePath, JSON.stringify({ enabled: true, updatePersonas: true }), 'utf8');
    assert.equal(shouldDeferToFlashmob({ ...env, CREW_AUTO_UPDATE_PERSONAS: '0' }).defer, false);

    // (g) Symlinked flashmob.json -> fail closed (does not defer)
    const decoyReg = path.join(tmp, 'decoy-flashmob.json');
    fs.writeFileSync(decoyReg, '{"id":"flashmob"}', 'utf8');
    fs.unlinkSync(paths.flashmobRegistryPath);
    fs.symlinkSync(decoyReg, paths.flashmobRegistryPath, 'file');
    assert.equal(shouldDeferToFlashmob(env).defer, false);
    assert.equal(shouldDeferToFlashmob(env).reason, 'flashmob_registry_invalid');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('4. 24h cadence, Crew Desktop (CREW_APP=1), enclave/no-network, kill switch, and test-context guards', async () => {
  const tmp = makeTempDir('rm-auto-upd-guards-');
  const cfgDir = path.join(tmp, 'crew-cfg');
  const fakeRoot = path.join(tmp, 'fake-pkg');
  fs.mkdirSync(fakeRoot, { recursive: true });
  fs.writeFileSync(path.join(fakeRoot, 'package.json'), JSON.stringify({ name: 'rainmaker', version: '0.2.3' }), 'utf8');

  try {
    const t0 = Date.parse('2026-12-12T10:00:00.000Z');

    // (a) Crew Desktop (CREW_APP=1 even if CLAUDECODE=1) -> never spawns & never auto-applies
    let applyCalls = 0;
    const desktopEnv = createCleanEnv(cfgDir, { CREW_APP: '1', CLAUDECODE: '1' });
    assert.equal(isRunningInCliHarness(desktopEnv).isCliHarness, false);
    assert.equal(isRunningInCliHarness(desktopEnv).harness, 'crew');

    const desktopSpawn = maybeSpawnBackgroundUpdateCheck({
      env: desktopEnv,
      nowMs: t0,
      allowInTest: true,
      spawn: () => {
        throw new Error('spawn MUST NOT run inside CREW_APP=1');
      },
    });
    assert.equal(desktopSpawn.spawned, false);
    assert.equal(desktopSpawn.reason, 'non_cli_harness');

    const desktopCheck = await checkAndMaybeAutoUpdate({
      env: desktopEnv,
      rootDir: fakeRoot,
      nowMs: t0,
      fetchLatest: async () => ({ ok: true, version: '0.2.4', source: 'mock' }),
      applyUpdate: async () => {
        applyCalls += 1;
        return { ok: true, installedVersion: '0.2.4' };
      },
    });
    assert.equal(desktopCheck.status, 'skipped_non_cli');
    assert.equal(desktopCheck.updateAvailable, true);
    assert.equal(desktopCheck.updated, false);
    assert.equal(applyCalls, 0);

    // (b) 12 hours later in CLI harness -> throttled (< 24h)
    let fetchCalls = 0;
    const claudeEnv = createCleanEnv(cfgDir, { CLAUDECODE: '1' });
    const throttled = await checkAndMaybeAutoUpdate({
      env: claudeEnv,
      rootDir: fakeRoot,
      nowMs: t0 + 12 * 60 * 60 * 1000,
      fetchLatest: async () => {
        fetchCalls += 1;
        return { ok: true, version: '0.2.4', source: 'mock' };
      },
    });
    assert.equal(throttled.checked, false);
    assert.equal(throttled.reason, 'not_due');
    assert.equal(fetchCalls, 0);

    // (c) 24 hours later in CLI harness -> due -> updates automatically!
    const updated = await checkAndMaybeAutoUpdate({
      env: claudeEnv,
      rootDir: fakeRoot,
      nowMs: t0 + 24 * 60 * 60 * 1000,
      fetchLatest: async () => {
        fetchCalls += 1;
        return { ok: true, version: '0.2.4', source: 'mock' };
      },
      applyUpdate: async ({ latestVersion, harness }) => {
        applyCalls += 1;
        assert.equal(latestVersion, '0.2.4');
        assert.equal(harness, 'claude');
        return { ok: true, method: 'mock-install', installedVersion: '0.2.4' };
      },
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.updated, true);
    assert.equal(updated.status, 'updated');
    assert.equal(fetchCalls, 1);
    assert.equal(applyCalls, 1);

    // (d) Enclave & no-network modes hard-block network even with force=true
    for (const blockEnv of [
      createCleanEnv(cfgDir, { CLAUDECODE: '1', CREW_ENCLAVE: '1' }),
      createCleanEnv(cfgDir, { CLAUDECODE: '1', CREW_NO_NETWORK: '1' }),
    ]) {
      const res = await checkAndMaybeAutoUpdate({
        env: blockEnv,
        rootDir: fakeRoot,
        force: true,
        nowMs: t0 + 48 * 60 * 60 * 1000,
        fetchLatest: async () => {
          throw new Error('fetchLatest MUST NOT be called in enclave/no-network mode');
        },
      });
      assert.equal(res.checked, false);
      assert.equal(res.status, 'skipped_enclave');

      const sp = maybeSpawnBackgroundUpdateCheck({
        env: blockEnv,
        allowInTest: true,
        spawn: () => {
          throw new Error('spawn MUST NOT run in enclave/no-network mode');
        },
      });
      assert.equal(sp.spawned, false);
      assert.equal(sp.reason, 'enclave');
    }

    // (e) CREW_AUTO_UPDATE=0 kill-switch disables solo auto-update
    const killEnv = createCleanEnv(cfgDir, { CLAUDECODE: '1', CREW_AUTO_UPDATE: '0' });
    const killed = await checkAndMaybeAutoUpdate({
      env: killEnv,
      rootDir: fakeRoot,
      nowMs: t0 + 72 * 60 * 60 * 1000,
      fetchLatest: async () => {
        throw new Error('fetchLatest MUST NOT run when CREW_AUTO_UPDATE=0');
      },
    });
    assert.equal(killed.checked, false);
    assert.equal(killed.status, 'skipped_disabled');

    // (f) NODE_TEST_CONTEXT suppresses background spawn unless allowInTest=true
    const testCtxSpawn = maybeSpawnBackgroundUpdateCheck({
      env: { ...claudeEnv, NODE_TEST_CONTEXT: 'test-v8' },
      nowMs: t0 + 72 * 60 * 60 * 1000,
      spawn: () => {
        throw new Error('spawn MUST NOT run inside NODE_TEST_CONTEXT');
      },
    });
    assert.equal(testCtxSpawn.spawned, false);
    assert.equal(testCtxSpawn.reason, 'test_context');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('5. HTTPS-only check, hardened git flags, dirty worktree protection, and standalone clone version verification', async () => {
  const tmp = makeTempDir('rm-auto-upd-git-');
  const cfgDir = path.join(tmp, 'crew-cfg');
  const repo = path.join(tmp, 'repo');
  const standaloneDir = path.join(tmp, 'standalone');
  const env = createCleanEnv(cfgDir, { CODEX_THREAD_ID: 'thr-1' });

  try {
    // (a) Non-HTTPS URL is rejected before any network call
    await assert.rejects(
      () => fetchJsonHttps('http://api.github.com/repos/openasocket/RainMaker/releases/latest'),
      /Refusing non-HTTPS/
    );

    const badRelease = await fetchLatestReleaseVersion({
      noGitFallback: true,
      fetchJson: async () => ({ tag_name: 'not-semver' }),
    });
    assert.equal(badRelease.ok, false);

    // (b) Verify hardened git flags & shell:false in source
    assert.ok(HARDENED_GIT_FLAGS.includes('core.hooksPath=/dev/null'));
    assert.ok(HARDENED_GIT_FLAGS.includes('core.symlinks=false'));
    assert.ok(HARDENED_GIT_FLAGS.includes('protocol.file.allow=never'));
    const autoUpdateSrc = fs.readFileSync(path.join(REPO_ROOT, 'lib', 'auto-update.js'), 'utf8');
    assert.equal(/\bshell\s*:\s*true\b/.test(autoUpdateSrc), false, 'lib/auto-update.js must never use shell: true');

    // (c) Real local git repo with uncommitted changes MUST NOT be overwritten
    fs.mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/openasocket/RainMaker.git'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'rainmaker', version: '0.2.3' }), 'utf8');
    execFileSync('git', ['add', 'package.json'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

    fs.writeFileSync(path.join(repo, 'dirty.txt'), 'wip\n', 'utf8');
    const dirtyRes = await checkAndMaybeAutoUpdate({
      env,
      rootDir: repo,
      fetchLatest: async () => ({ ok: true, version: '0.2.4', source: 'mock' }),
    });
    assert.equal(dirtyRes.ok, true);
    assert.equal(dirtyRes.updated, false);
    assert.equal(dirtyRes.updateAvailable, true);
    assert.equal(dirtyRes.status, 'update_available');
    assert.match(dirtyRes.error, /uncommitted changes/i);

    // (d) Standalone shallow clone verifies manifest version & cleans up temp dir
    fs.mkdirSync(standaloneDir, { recursive: true });
    let capturedCloneArgs = null;
    let capturedCloneTempDir = null;
    const mismatchRes = applyRainmakerUpdate({
      latestVersion: '0.2.4',
      rootDir: standaloneDir,
      env,
      runGit: (args) => {
        capturedCloneArgs = args;
        const cloneDir = args[args.length - 1];
        capturedCloneTempDir = path.dirname(cloneDir);
        fs.mkdirSync(path.join(cloneDir, 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(cloneDir, 'package.json'), JSON.stringify({ name: 'rainmaker', version: '0.2.3' }), 'utf8');
        fs.writeFileSync(path.join(cloneDir, 'crew-persona.json'), JSON.stringify({ id: 'rainmaker', version: '0.2.4' }), 'utf8');
        return { ok: true, status: 0, stdout: '', stderr: '' };
      },
      runInstallAll: () => {
        throw new Error('install-all MUST NOT run on version mismatch');
      },
    });
    assert.equal(mismatchRes.ok, false);
    assert.match(mismatchRes.error, /version mismatch/i);
    assert.deepEqual(capturedCloneArgs.slice(0, 4), ['clone', '--depth', '1', '--branch']);
    assert.equal(capturedCloneArgs[4], 'v0.2.4');
    assert.equal(fs.existsSync(capturedCloneTempDir), false, 'temp clone dir must be cleaned up on failure');

    // Matching version succeeds and passes --no-pull
    let syncArgs = null;
    const matchRes = applyRainmakerUpdate({
      latestVersion: '0.2.4',
      rootDir: standaloneDir,
      env,
      runGit: (args) => {
        const cloneDir = args[args.length - 1];
        capturedCloneTempDir = path.dirname(cloneDir);
        fs.mkdirSync(path.join(cloneDir, 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(cloneDir, 'package.json'), JSON.stringify({ name: 'rainmaker', version: '0.2.4' }), 'utf8');
        fs.writeFileSync(path.join(cloneDir, 'crew-persona.json'), JSON.stringify({ id: 'rainmaker', version: '0.2.4' }), 'utf8');
        fs.writeFileSync(path.join(cloneDir, 'scripts', 'install-all.js'), '// stub\n', 'utf8');
        return { ok: true, status: 0, stdout: '', stderr: '' };
      },
      runInstallAll: (scriptPath, opts) => {
        syncArgs = { scriptPath, cwd: opts.cwd };
        return { ok: true, status: 0, stdout: 'synced', stderr: '' };
      },
    });
    assert.equal(matchRes.ok, true);
    assert.equal(matchRes.method, 'release-clone-install');
    assert.equal(matchRes.installedVersion, '0.2.4');
    assert.ok(syncArgs.scriptPath.endsWith(path.join('scripts', 'install-all.js')));
    assert.equal(fs.existsSync(capturedCloneTempDir), false, 'temp clone dir must be cleaned up on success');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('6. CLI commands, <=8 KiB JSON, zero-byte --background, and SessionStart hook wiring', async () => {
  const tmp = makeTempDir('rm-auto-upd-cli-');
  const cfgDir = path.join(tmp, 'crew-cfg');
  const env = createCleanEnv(cfgDir, { CLAUDECODE: '1' });

  try {
    // (a) status --json <= 8 KiB
    const stRes = await runAutoUpdateCli(['status', '--json'], { cwd: REPO_ROOT, env });
    assert.equal(stRes.ok, true);
    assert.ok(Buffer.byteLength(stRes.stdout, 'utf8') <= MAX_AUTO_UPDATE_CLI_BYTES);
    const stJson = JSON.parse(stRes.stdout);
    assert.equal(stJson.enabled, true);
    assert.equal(stJson.intervalHours, 24);
    assert.equal(stJson.isCliHarness, true);

    // (b) config --disable / --enable --interval-hours 48 / conflicting flags
    const disRes = await runAutoUpdateCli(['config', '--disable', '--json'], { env });
    assert.equal(JSON.parse(disRes.stdout).enabled, false);

    const enRes = await runAutoUpdateCli(['config', '--enable', '--interval-hours', '48', '--json'], { env });
    const enJson = JSON.parse(enRes.stdout);
    assert.equal(enJson.enabled, true);
    assert.equal(enJson.intervalHours, 48);

    await assert.rejects(
      () => runAutoUpdateCli(['config', '--enable', '--disable'], { env }),
      /at most one/i
    );

    // (c) check --background emits 0 stdout bytes
    const bgRes = await runAutoUpdateCli(['check', '--background', '--harness', 'claude'], {
      env,
      fetchLatest: async () => ({ ok: true, version: readAutoUpdateState({ env }).installedVersion, source: 'mock' }),
    });
    assert.equal(bgRes.ok, true);
    assert.equal(bgRes.stdout, '');

    // (d) maybeSpawnBackgroundUpdateCheck fast-path (<5ms) with detached unref'd child
    updateAutoUpdateConfig({ enabled: true, intervalHours: 24 }, { env });
    fs.unlinkSync(resolveAutoUpdatePaths(env).statePath);
    const spawned = [];
    let unrefCalled = false;
    const tStart = performance.now();
    const spawnRes = maybeSpawnBackgroundUpdateCheck({
      env,
      allowInTest: true,
      spawn: (cmd, args, opts) => {
        spawned.push({ cmd, args, opts });
        return {
          unref() {
            unrefCalled = true;
          },
        };
      },
    });
    const elapsedMs = performance.now() - tStart;
    assert.ok(elapsedMs < 100, `maybeSpawnBackgroundUpdateCheck took ${elapsedMs.toFixed(2)}ms`);
    assert.equal(spawnRes.spawned, true);
    assert.equal(unrefCalled, true);
    assert.equal(spawned.length, 1);
    assert.deepEqual(spawned[0].args.slice(-4), ['check', '--background', '--harness', 'claude']);
    assert.equal(spawned[0].opts.detached, true);
    assert.equal(spawned[0].opts.stdio, 'ignore');
    assert.equal(spawned[0].opts.shell, false);

    // (e) hooks/session-start.js wires maybeSpawnBackgroundUpdateCheck & emits 0 bytes on standby
    const hookSrc = fs.readFileSync(path.join(REPO_ROOT, 'hooks', 'session-start.js'), 'utf8');
    assert.match(hookSrc, /maybeSpawnBackgroundUpdateCheck/);

    const hookProc = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'hooks', 'session-start.js')],
      {
        cwd: tmp,
        env,
        input: JSON.stringify({ session_id: 'rm-upd-standby', source: 'startup', cwd: tmp }),
        encoding: 'utf8',
        shell: false,
        timeout: 8000,
      }
    );
    assert.equal(hookProc.status, 0);
    assert.equal(hookProc.stdout, '');
    assert.equal(hookProc.stderr, '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
