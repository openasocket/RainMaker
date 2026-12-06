'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const datasets = require('../engine/datasets');
const roi = require('../engine/roi-calc');

const ROOT = path.join(__dirname, '..');
const DATASETS_CLI = path.join(ROOT, 'engine', 'datasets.js');
const ROI_CLI = path.join(ROOT, 'engine', 'roi-calc.js');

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

function makeCleanEnv(makeTmp, extra = {}) {
  const home = makeTmp('rm-ds-home-');
  const xdg = path.join(home, 'xdg');
  const crewDir = path.join(home, 'crew');
  fs.mkdirSync(xdg, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: xdg,
    CREW_CONFIG_DIR: crewDir,
    GIT_TERMINAL_PROMPT: '0',
    ...extra,
  };
  return { home, xdg, crewDir, env };
}

function runDatasetsCli(args, { cwd = ROOT, env = process.env } = {}) {
  return spawnSync(process.execPath, [DATASETS_CLI, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
}

function runRoiCli(args, { cwd = ROOT, env = process.env } = {}) {
  return spawnSync(process.execPath, [ROI_CLI, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
}

function sha256(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function createMirror(dir, {
  dataset,
  version = '2026-12-01',
  files = {},
  entryFile = null,
  manifestType = 'manifest.json',
  overrideChecksums = {},
} = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const manifestEntries = [];
  for (const [relPath, content] of Object.entries(files)) {
    const dest = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    fs.writeFileSync(dest, buf);
    const digest = overrideChecksums[relPath] !== undefined ? overrideChecksums[relPath] : sha256(buf);
    manifestEntries.push({
      path: relPath,
      sha256: digest,
      bytes: buf.length,
    });
  }

  if (manifestType === 'SHA256SUMS') {
    const lines = manifestEntries.map((e) => `${e.sha256}  ${e.path}`).join('\n') + '\n';
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), lines, 'utf8');
  } else {
    const manifestObj = {
      schemaVersion: 1,
      ...(dataset ? { dataset } : {}),
      ...(version ? { version } : {}),
      ...(entryFile ? { entryFile } : {}),
      files: manifestEntries,
    };
    fs.writeFileSync(path.join(dir, manifestType), JSON.stringify(manifestObj, null, 2) + '\n', 'utf8');
  }
  return dir;
}

function makeFakeCrewBinary(binDir, jsSource) {
  fs.mkdirSync(binDir, { recursive: true });
  const scriptPath = path.join(binDir, 'fake-crew-impl.js');
  fs.writeFileSync(scriptPath, jsSource, 'utf8');

  const isWin = process.platform === 'win32';
  const binPath = path.join(binDir, isWin ? 'crew.cmd' : 'crew');
  if (isWin) {
    fs.writeFileSync(binPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8');
  } else {
    fs.writeFileSync(binPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 });
    fs.chmodSync(binPath, 0o755);
  }
  return binPath;
}

test('1. --list --json and --status --json expose all 4 dataset descriptors cleanly when unsynced', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-ds-list-');
    const { crewDir, env } = makeCleanEnv(makeTmp, { PATH: '' });

    const listRes = runDatasetsCli(['--list', '--json'], { cwd: ws, env });
    assert.strictEqual(listRes.status, 0, listRes.stderr);
    assert.ok(Buffer.byteLength(listRes.stdout, 'utf8') <= 8192, 'list stdout must be <= 8192 bytes');
    const listOut = JSON.parse(listRes.stdout);
    assert.strictEqual(listOut.ok, true);
    assert.strictEqual(listOut.mode, 'list');
    assert.strictEqual(listOut.count, 4);

    const expectedIds = [
      'litellm-model-pricing',
      'us-census-naics-bls',
      'saas-pricing-benchmarks',
      'sec-edgar-snapshots',
    ];
    assert.deepStrictEqual(listOut.datasets.map((d) => d.id), expectedIds);
    for (const desc of listOut.datasets) {
      assert.strictEqual(typeof desc.title, 'string');
      assert.ok(desc.title.length > 0);
      assert.strictEqual(typeof desc.owner, 'string');
      assert.ok(desc.owner.length > 0);
      assert.strictEqual(typeof desc.format, 'string');
      assert.ok(desc.format.length > 0);
      assert.strictEqual(typeof desc.defaultFile, 'string');
      assert.ok(desc.defaultFile.length > 0);
      assert.strictEqual(typeof desc.primaryKey, 'string');
      assert.ok(desc.primaryKey.length > 0);
      assert.strictEqual(desc.enclaveAllowed, true);
      assert.strictEqual(typeof desc.description, 'string');
      assert.ok(desc.description.length > 0);
      assert.ok(Array.isArray(desc.fields) && desc.fields.length > 0);
    }

    const statusRes = runDatasetsCli(['--status', '--json'], { cwd: ws, env });
    assert.strictEqual(statusRes.status, 0, statusRes.stderr);
    assert.ok(Buffer.byteLength(statusRes.stdout, 'utf8') <= 8192, 'status stdout must be <= 8192 bytes');
    const statusOut = JSON.parse(statusRes.stdout);
    assert.strictEqual(statusOut.ok, true);
    assert.strictEqual(statusOut.mode, 'status');
    assert.strictEqual(statusOut.totalDatasets, 4);
    assert.strictEqual(statusOut.syncedCount, 0);
    assert.strictEqual(statusOut.verifiedCount, 0);
    assert.strictEqual(statusOut.tamperedCount, 0);
    assert.strictEqual(statusOut.datasetsRoot, path.join(crewDir, 'datasets'));
    assert.deepStrictEqual(statusOut.datasets.map((d) => d.id), expectedIds);
    for (const entry of statusOut.datasets) {
      assert.strictEqual(entry.synced, false);
      assert.strictEqual(entry.verified, false);
      assert.strictEqual(entry.status, 'unsynced');
      assert.strictEqual(entry.version, null);
    }

    const verifyUnsynced = runDatasetsCli(['--verify', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(verifyUnsynced.status, 1);
    const verifyUnsyncedOut = JSON.parse(verifyUnsynced.stdout);
    assert.strictEqual(verifyUnsyncedOut.ok, false);
    assert.strictEqual(verifyUnsyncedOut.code, 'DATASET_NOT_SYNCED');

    const queryUnsynced = runDatasetsCli(['--query', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(queryUnsynced.status, 1);
    const queryUnsyncedOut = JSON.parse(queryUnsynced.stdout);
    assert.strictEqual(queryUnsyncedOut.ok, false);
    assert.strictEqual(queryUnsyncedOut.code, 'DATASET_NOT_SYNCED');
  });
});

test('2. Atomic --import-mirror + --verify + --query with SHA-256 verification and fail-closed tamper refusal', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-ds-import-');
    const { crewDir, env } = makeCleanEnv(makeTmp, { PATH: '' });

    // A. JSON object-map dataset (litellm-model-pricing) via manifest.json
    const mirrorA = makeTmp('rm-ds-mirror-a-');
    const pricingContent = JSON.stringify({
      'claude-sonnet-4-5': {
        litellm_provider: 'anthropic',
        input_cost_per_token: 0.000003,
        output_cost_per_token: 0.000015,
        cache_read_input_token_cost: 0.0000003,
        max_input_tokens: 200000,
      },
      'claude-opus-4-5': {
        litellm_provider: 'anthropic',
        input_cost_per_token: 0.000015,
        output_cost_per_token: 0.000075,
      },
      'gpt-5': {
        litellm_provider: 'openai',
        input_cost_per_token: 0.000005,
        output_cost_per_token: 0.00002,
      },
    }, null, 2) + '\n';

    createMirror(mirrorA, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-01',
      entryFile: 'model_prices.json',
      files: { 'model_prices.json': pricingContent },
    });

    const impA = runDatasetsCli(['--import-mirror', mirrorA, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(impA.status, 0, impA.stderr);
    const impAOut = JSON.parse(impA.stdout);
    assert.strictEqual(impAOut.ok, true);
    assert.strictEqual(impAOut.mode, 'import-mirror');
    assert.strictEqual(impAOut.dataset, 'litellm-model-pricing');
    assert.strictEqual(impAOut.version, '2026-12-01');
    assert.strictEqual(impAOut.verified, true);

    const currentPath = path.join(crewDir, 'datasets', 'litellm-model-pricing', 'current.json');
    assert.ok(fs.existsSync(currentPath), 'current.json must exist after verified import');
    const originalCurrentRaw = fs.readFileSync(currentPath, 'utf8');
    const currentParsed = JSON.parse(originalCurrentRaw);
    assert.match(currentParsed.manifestSha256, /^[a-f0-9]{64}$/);
    assert.ok(Array.isArray(currentParsed.files) && currentParsed.files.length === 1);

    const verOne = runDatasetsCli(['--verify', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(verOne.status, 0, verOne.stderr);
    assert.strictEqual(JSON.parse(verOne.stdout).verified, true);

    const verAll = runDatasetsCli(['--verify', '--json'], { cwd: ws, env });
    assert.strictEqual(verAll.status, 0, verAll.stderr);
    const verAllOut = JSON.parse(verAll.stdout);
    assert.strictEqual(verAllOut.ok, true);
    assert.strictEqual(verAllOut.syncedCount, 1);
    assert.strictEqual(verAllOut.verifiedCount, 1);
    assert.strictEqual(verAllOut.tamperedCount, 0);

    const qAnthropic = runDatasetsCli(
      ['--query', '--dataset', 'litellm-model-pricing', '--filter', 'provider=anthropic', '--limit', '5', '--json'],
      { cwd: ws, env }
    );
    assert.strictEqual(qAnthropic.status, 0, qAnthropic.stderr);
    const qAnthropicOut = JSON.parse(qAnthropic.stdout);
    assert.strictEqual(qAnthropicOut.ok, true);
    assert.strictEqual(qAnthropicOut.querySource, 'local-fallback');
    assert.strictEqual(qAnthropicOut.totalMatched, 2);
    assert.strictEqual(qAnthropicOut.returnedCount, 2);
    assert.ok(qAnthropicOut.records.every((r) => r.provider === 'anthropic'));

    // B. JSONL dataset (us-census-naics-bls) via SHA256SUMS manifest
    const mirrorB = makeTmp('rm-ds-mirror-b-');
    const naicsJsonl = [
      JSON.stringify({ naics: '511210', industry: 'Software Publishers', establishments: 14200, median_wage_usd: 132000, year: 2025 }),
      JSON.stringify({ naics: '541511', industry: 'Custom Computer Programming Services', establishments: 68100, median_wage_usd: 118000, year: 2025 }),
      JSON.stringify({ naics: '518210', industry: 'Computing Infrastructure and Software Hosting', establishments: 11500, median_wage_usd: 121000, year: 2025 }),
    ].join('\n') + '\n';
    createMirror(mirrorB, {
      dataset: 'us-census-naics-bls',
      manifestType: 'SHA256SUMS',
      files: { 'data.jsonl': naicsJsonl },
    });

    const impB = runDatasetsCli(['--import-mirror', mirrorB, '--dataset', 'us-census-naics-bls', '--version', 'v2025.1', '--json'], { cwd: ws, env });
    assert.strictEqual(impB.status, 0, impB.stderr);
    assert.strictEqual(JSON.parse(impB.stdout).verified, true);

    const qNaics = runDatasetsCli(
      ['--query', '--dataset', 'us-census-naics-bls', '--filter', 'industry~=software', '--limit', '2', '--json'],
      { cwd: ws, env }
    );
    assert.strictEqual(qNaics.status, 0, qNaics.stderr);
    const qNaicsOut = JSON.parse(qNaics.stdout);
    assert.strictEqual(qNaicsOut.totalRecords, 3);
    assert.strictEqual(qNaicsOut.totalMatched, 2);
    assert.strictEqual(qNaicsOut.returnedCount, 2);
    assert.ok(qNaicsOut.records.every((r) => /software/i.test(r.industry)));

    // C. Tampered fresh mirror fails closed without creating current.json
    const badFreshMirror = makeTmp('rm-ds-bad-fresh-');
    createMirror(badFreshMirror, {
      dataset: 'saas-pricing-benchmarks',
      version: '2026-12-01',
      files: { 'data.jsonl': JSON.stringify({ segment: 'smb', arpu_usd: 49 }) + '\n' },
      overrideChecksums: { 'data.jsonl': '0'.repeat(64) },
    });

    const badImp = runDatasetsCli(['--import-mirror', badFreshMirror, '--dataset', 'saas-pricing-benchmarks', '--json'], { cwd: ws, env });
    assert.strictEqual(badImp.status, 1);
    const badImpOut = JSON.parse(badImp.stdout);
    assert.strictEqual(badImpOut.ok, false);
    assert.strictEqual(badImpOut.code, 'CHECKSUM_MISMATCH');

    const saasCurrent = path.join(crewDir, 'datasets', 'saas-pricing-benchmarks', 'current.json');
    assert.strictEqual(fs.existsSync(saasCurrent), false, 'tampered import must not activate current.json');
    const saasStatus = JSON.parse(runDatasetsCli(['--status', '--dataset', 'saas-pricing-benchmarks', '--json'], { cwd: ws, env }).stdout);
    assert.strictEqual(saasStatus.datasets[0].synced, false);
    assert.strictEqual(saasStatus.datasets[0].status, 'unsynced');

    // D. Tampered upgrade over already-synced dataset preserves existing current.json
    const badUpgradeMirror = makeTmp('rm-ds-bad-upgrade-');
    createMirror(badUpgradeMirror, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-02',
      files: { 'model_prices.json': '{"tampered":true}\n' },
      overrideChecksums: { 'model_prices.json': 'f'.repeat(64) },
    });
    const badUpgradeRes = runDatasetsCli(['--import-mirror', badUpgradeMirror, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(badUpgradeRes.status, 1);
    assert.strictEqual(JSON.parse(badUpgradeRes.stdout).code, 'CHECKSUM_MISMATCH');
    assert.strictEqual(fs.readFileSync(currentPath, 'utf8'), originalCurrentRaw);
    assert.strictEqual(runDatasetsCli(['--verify', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env }).status, 0);

    // E. Post-import on-disk tampering of payload and manifest fails closed
    const installedPayload = path.join(crewDir, 'datasets', 'litellm-model-pricing', '2026-12-01', 'model_prices.json');
    const savedPayload = fs.readFileSync(installedPayload, 'utf8');
    fs.writeFileSync(installedPayload, savedPayload.replace('0.000003', '0.999999'), 'utf8');

    const verTampered = runDatasetsCli(['--verify', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(verTampered.status, 1);
    assert.strictEqual(JSON.parse(verTampered.stdout).code, 'CHECKSUM_MISMATCH');

    const qTampered = runDatasetsCli(['--query', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(qTampered.status, 1);
    assert.strictEqual(JSON.parse(qTampered.stdout).code, 'CHECKSUM_MISMATCH');

    const statusTampered = runDatasetsCli(['--status', '--json'], { cwd: ws, env });
    assert.strictEqual(statusTampered.status, 1);
    const statusTamperedOut = JSON.parse(statusTampered.stdout);
    assert.strictEqual(statusTamperedOut.ok, false);
    assert.strictEqual(statusTamperedOut.tamperedCount, 1);
    const pricingStatus = statusTamperedOut.datasets.find((d) => d.id === 'litellm-model-pricing');
    assert.strictEqual(pricingStatus.status, 'tampered');
    assert.strictEqual(pricingStatus.verified, false);
    assert.strictEqual(pricingStatus.code, 'CHECKSUM_MISMATCH');

    // F. Tampered manifest.json is also caught by current.json manifestSha256
    fs.writeFileSync(installedPayload, savedPayload, 'utf8');
    const installedManifest = path.join(crewDir, 'datasets', 'litellm-model-pricing', '2026-12-01', 'manifest.json');
    const savedManifest = fs.readFileSync(installedManifest, 'utf8');
    fs.writeFileSync(installedManifest, savedManifest + ' ', 'utf8');
    const verManifestTampered = runDatasetsCli(['--verify', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(verManifestTampered.status, 1);
    assert.strictEqual(JSON.parse(verManifestTampered.stdout).code, 'CHECKSUM_MISMATCH');

    // G. Scrubbed crew datasets query bridge (shell: false, env scrubbing) and tampered pre-bridge refusal
    const taintedEnv = {
      ...env,
      CREW_TEST_KEEP: '1',
      NODE_OPTIONS: '--require /evil.js',
      LD_PRELOAD: '/evil.so',
      LD_AUDIT: '/evil-audit.so',
      DYLD_INSERT_LIBRARIES: '/evil.dylib',
      DYLD_FALLBACK_LIBRARY_PATH: '/evil/fallback',
      BASH_ENV: '/evil.sh',
      GIT_SSH_COMMAND: 'evil-ssh',
    };
    let captured = null;
    const bridgeRes = datasets.queryDataset({
      dataset: 'us-census-naics-bls',
      filters: ['naics=511210'],
      limit: 5,
      env: taintedEnv,
      crewBin: '/fake/bin/crew',
      spawnSync: (bin, args, opts) => {
        captured = { bin, args, opts };
        return {
          status: 0,
          stdout: JSON.stringify({
            version: 'v2025.1',
            totalMatched: 1,
            records: [{ naics: '511210', industry: 'Software Publishers' }],
          }),
          stderr: '',
        };
      },
    });
    assert.ok(captured);
    assert.strictEqual(captured.bin, '/fake/bin/crew');
    assert.deepStrictEqual(captured.args, ['datasets', 'query', '--dataset', 'us-census-naics-bls', '--filter', 'naics=511210', '--limit', '5', '--json']);
    assert.strictEqual(captured.opts.shell, false);
    assert.strictEqual(captured.opts.env.CREW_TEST_KEEP, '1');
    for (const badKey of ['NODE_OPTIONS', 'LD_PRELOAD', 'LD_AUDIT', 'DYLD_INSERT_LIBRARIES', 'DYLD_FALLBACK_LIBRARY_PATH', 'BASH_ENV', 'GIT_SSH_COMMAND']) {
      assert.strictEqual(Object.prototype.hasOwnProperty.call(captured.opts.env, badKey), false, `${badKey} must be scrubbed`);
    }
    assert.strictEqual(bridgeRes.querySource, 'crew-cli');

    // Tampered local dataset must fail closed before invoking crew bridge
    let bridgeCalledOnTampered = false;
    assert.throws(
      () => datasets.queryDataset({
        dataset: 'litellm-model-pricing',
        env: taintedEnv,
        crewBin: '/fake/bin/crew',
        spawnSync: () => {
          bridgeCalledOnTampered = true;
          return { status: 0, stdout: '{"records":[]}' };
        },
      }),
      (err) => err && err.code === 'CHECKSUM_MISMATCH'
    );
    assert.strictEqual(bridgeCalledOnTampered, false);
  });
});

test('3. Symlinked dataset dirs/files and .. path traversal attempts are rejected before read or write', () => {
  // Part A: Path traversal & prototype-pollution filter rejections
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-ds-trav-');
    const { crewDir, env } = makeCleanEnv(makeTmp, { PATH: '' });

    for (const badArgs of [
      ['--status', '--dataset', '../etc/passwd', '--json'],
      ['--verify', '--dataset', 'litellm-model-pricing/../../escape', '--json'],
    ]) {
      const res = runDatasetsCli(badArgs, { cwd: ws, env });
      assert.strictEqual(res.status, 1);
      assert.strictEqual(JSON.parse(res.stdout).code, 'PATH_TRAVERSAL_REFUSED');
    }

    const validMirror = makeTmp('rm-ds-trav-mirror-');
    createMirror(validMirror, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-01',
      files: { 'model_prices.json': '{"gpt-5":{"input_cost_per_token":0.000005}}\n' },
    });
    const badVerRes = runDatasetsCli(
      ['--import-mirror', validMirror, '--dataset', 'litellm-model-pricing', '--version', '../escape', '--json'],
      { cwd: ws, env }
    );
    assert.strictEqual(badVerRes.status, 1);
    assert.strictEqual(JSON.parse(badVerRes.stdout).code, 'PATH_TRAVERSAL_REFUSED');
    assert.strictEqual(fs.existsSync(path.join(crewDir, 'datasets', 'litellm-model-pricing', 'current.json')), false);

    // Mirror manifest listing .. traversal or absolute path
    const travManifestMirror = makeTmp('rm-ds-trav-man-');
    const decoyText = '{"evil":true}\n';
    fs.writeFileSync(path.join(travManifestMirror, 'outside.json'), decoyText, 'utf8');
    fs.writeFileSync(
      path.join(travManifestMirror, 'manifest.json'),
      JSON.stringify({
        dataset: 'litellm-model-pricing',
        version: '2026-12-01',
        files: [{ path: '../outside.json', sha256: sha256(decoyText) }],
      }),
      'utf8'
    );
    const travManifestRes = runDatasetsCli(
      ['--import-mirror', travManifestMirror, '--dataset', 'litellm-model-pricing', '--json'],
      { cwd: ws, env }
    );
    assert.strictEqual(travManifestRes.status, 1);
    assert.strictEqual(JSON.parse(travManifestRes.stdout).code, 'PATH_TRAVERSAL_REFUSED');
    assert.strictEqual(fs.existsSync(path.join(crewDir, 'datasets', 'litellm-model-pricing', 'current.json')), false);

    const absManifestMirror = makeTmp('rm-ds-abs-man-');
    fs.writeFileSync(
      path.join(absManifestMirror, 'manifest.json'),
      JSON.stringify({
        dataset: 'litellm-model-pricing',
        version: '2026-12-01',
        files: [{ path: '/etc/hosts', sha256: 'a'.repeat(64) }],
      }),
      'utf8'
    );
    const absManifestRes = runDatasetsCli(
      ['--import-mirror', absManifestMirror, '--dataset', 'litellm-model-pricing', '--json'],
      { cwd: ws, env }
    );
    assert.strictEqual(absManifestRes.status, 1);
    assert.strictEqual(JSON.parse(absManifestRes.stdout).code, 'PATH_TRAVERSAL_REFUSED');

    // Hand-written current.json with traversal version
    const dsDir = path.join(crewDir, 'datasets', 'litellm-model-pricing');
    fs.mkdirSync(dsDir, { recursive: true });
    fs.writeFileSync(
      path.join(dsDir, 'current.json'),
      JSON.stringify({
        dataset: 'litellm-model-pricing',
        version: '../escape',
        files: [{ path: 'model_prices.json', sha256: 'a'.repeat(64) }],
      }),
      'utf8'
    );
    const curTravRes = runDatasetsCli(['--verify', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(curTravRes.status, 1);
    assert.strictEqual(JSON.parse(curTravRes.stdout).code, 'PATH_TRAVERSAL_REFUSED');

    // Prototype-pollution filter rejection
    for (const badFilter of ['__proto__.polluted=1', 'constructor.prototype=1']) {
      const fRes = runDatasetsCli(
        ['--query', '--dataset', 'litellm-model-pricing', '--filter', badFilter, '--json'],
        { cwd: ws, env }
      );
      assert.strictEqual(fRes.status, 2);
      assert.strictEqual(JSON.parse(fRes.stdout).code, 'CLI_ARG_ERROR');
    }
  });

  // Part B: Symlinked datasets root & dataset directory
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-ds-symroot-');
    const { crewDir, env } = makeCleanEnv(makeTmp, { PATH: '' });
    const extRoot = makeTmp('rm-ds-ext-root-');
    const validMirror = makeTmp('rm-ds-sym-mirror-');
    createMirror(validMirror, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-01',
      files: { 'model_prices.json': '{"gpt-5":{"input_cost_per_token":0.000005}}\n' },
    });

    const datasetsRoot = path.join(crewDir, 'datasets');
    fs.symlinkSync(extRoot, datasetsRoot, 'dir');

    const rootStatus = runDatasetsCli(['--status', '--json'], { cwd: ws, env });
    assert.strictEqual(rootStatus.status, 1);
    assert.strictEqual(JSON.parse(rootStatus.stdout).code, 'SYMLINK_REFUSED');

    const rootImport = runDatasetsCli(['--import-mirror', validMirror, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(rootImport.status, 1);
    assert.strictEqual(JSON.parse(rootImport.stdout).code, 'SYMLINK_REFUSED');
    assert.deepStrictEqual(fs.readdirSync(extRoot), [], 'symlinked datasets root must not be written to');

    // Replace root symlink with real dir and test symlinked dataset dir
    fs.unlinkSync(datasetsRoot);
    fs.mkdirSync(datasetsRoot, { recursive: true });
    const dsDir = path.join(datasetsRoot, 'litellm-model-pricing');
    fs.symlinkSync(extRoot, dsDir, 'dir');

    for (const args of [
      ['--status', '--json'],
      ['--verify', '--dataset', 'litellm-model-pricing', '--json'],
      ['--import-mirror', validMirror, '--dataset', 'litellm-model-pricing', '--json'],
    ]) {
      const r = runDatasetsCli(args, { cwd: ws, env });
      assert.strictEqual(r.status, 1);
      assert.strictEqual(JSON.parse(r.stdout).code, 'SYMLINK_REFUSED');
    }
    assert.deepStrictEqual(fs.readdirSync(extRoot), [], 'symlinked dataset dir must not be written to');
  });

  // Part C: Symlinked current.json, version dir, payload file, mirror dir, mirror file, and --out
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-ds-symentry-');
    const { crewDir, env } = makeCleanEnv(makeTmp, { PATH: '' });
    const decoyDir = makeTmp('rm-ds-decoy-dir-');
    const decoyJson = path.join(decoyDir, 'decoy.json');
    fs.writeFileSync(decoyJson, '{"decoy":true}\n', 'utf8');

    const validMirror = makeTmp('rm-ds-valid-m-');
    const payloadStr = '{"gpt-5":{"input_cost_per_token":0.000005}}\n';
    createMirror(validMirror, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-01',
      files: { 'model_prices.json': payloadStr },
    });
    assert.strictEqual(runDatasetsCli(['--import-mirror', validMirror, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env }).status, 0);

    const dsDir = path.join(crewDir, 'datasets', 'litellm-model-pricing');
    const verDir = path.join(dsDir, '2026-12-01');
    const payloadPath = path.join(verDir, 'model_prices.json');
    const currentPath = path.join(dsDir, 'current.json');

    // 1. Symlinked payload file
    const savedPayload = fs.readFileSync(payloadPath, 'utf8');
    fs.unlinkSync(payloadPath);
    fs.symlinkSync(decoyJson, payloadPath, 'file');
    for (const args of [
      ['--verify', '--dataset', 'litellm-model-pricing', '--json'],
      ['--query', '--dataset', 'litellm-model-pricing', '--json'],
    ]) {
      const r = runDatasetsCli(args, { cwd: ws, env });
      assert.strictEqual(r.status, 1);
      assert.strictEqual(JSON.parse(r.stdout).code, 'SYMLINK_REFUSED');
    }
    fs.unlinkSync(payloadPath);
    fs.writeFileSync(payloadPath, savedPayload, 'utf8');

    // 2. Symlinked current.json
    const savedCurrent = fs.readFileSync(currentPath, 'utf8');
    fs.unlinkSync(currentPath);
    fs.symlinkSync(decoyJson, currentPath, 'file');
    for (const args of [
      ['--verify', '--dataset', 'litellm-model-pricing', '--json'],
      ['--query', '--dataset', 'litellm-model-pricing', '--json'],
      ['--status', '--json'],
    ]) {
      const r = runDatasetsCli(args, { cwd: ws, env });
      assert.strictEqual(r.status, 1);
      assert.strictEqual(JSON.parse(r.stdout).code, 'SYMLINK_REFUSED');
    }
    fs.unlinkSync(currentPath);
    fs.writeFileSync(currentPath, savedCurrent, 'utf8');

    // 3. Symlinked version dir
    fs.rmSync(verDir, { recursive: true, force: true });
    fs.symlinkSync(decoyDir, verDir, 'dir');
    const symVerRes = runDatasetsCli(['--verify', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(symVerRes.status, 1);
    assert.strictEqual(JSON.parse(symVerRes.stdout).code, 'SYMLINK_REFUSED');

    // Re-import clean bundle for --out symlink check
    fs.unlinkSync(verDir);
    fs.unlinkSync(currentPath);
    assert.strictEqual(runDatasetsCli(['--import-mirror', validMirror, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env }).status, 0);

    // 4. Symlinked mirror directory & symlinked file inside regular mirror
    const symMirrorDir = path.join(makeTmp('rm-ds-symm-wrap-'), 'sym-mirror');
    fs.symlinkSync(validMirror, symMirrorDir, 'dir');
    const symMirRes = runDatasetsCli(['--import-mirror', symMirrorDir, '--dataset', 'saas-pricing-benchmarks', '--json'], { cwd: ws, env });
    assert.strictEqual(symMirRes.status, 1);
    assert.strictEqual(JSON.parse(symMirRes.stdout).code, 'SYMLINK_REFUSED');
    assert.strictEqual(fs.existsSync(path.join(crewDir, 'datasets', 'saas-pricing-benchmarks', 'current.json')), false);

    const fileSymMirror = makeTmp('rm-ds-filesym-mirror-');
    const symPayload = path.join(fileSymMirror, 'data.jsonl');
    const targetData = JSON.stringify({ segment: 'ent', arpu_usd: 999 }) + '\n';
    const targetFile = path.join(decoyDir, 'real-data.jsonl');
    fs.writeFileSync(targetFile, targetData, 'utf8');
    fs.symlinkSync(targetFile, symPayload, 'file');
    fs.writeFileSync(
      path.join(fileSymMirror, 'manifest.json'),
      JSON.stringify({
        dataset: 'saas-pricing-benchmarks',
        version: '2026-12-01',
        files: [{ path: 'data.jsonl', sha256: sha256(targetData) }],
      }),
      'utf8'
    );
    const symFileMirRes = runDatasetsCli(['--import-mirror', fileSymMirror, '--dataset', 'saas-pricing-benchmarks', '--json'], { cwd: ws, env });
    assert.strictEqual(symFileMirRes.status, 1);
    assert.strictEqual(JSON.parse(symFileMirRes.stdout).code, 'SYMLINK_REFUSED');
    assert.strictEqual(fs.existsSync(path.join(crewDir, 'datasets', 'saas-pricing-benchmarks', 'current.json')), false);

    // 5. Symlinked --out path refused without modifying target
    const outSymlink = path.join(ws, 'out-link.json');
    fs.symlinkSync(decoyJson, outSymlink, 'file');
    const outSymRes = runDatasetsCli(
      ['--query', '--dataset', 'litellm-model-pricing', '--out', 'out-link.json', '--json'],
      { cwd: ws, env }
    );
    assert.strictEqual(outSymRes.status, 1);
    assert.match(JSON.parse(outSymRes.stdout).error, /Refusing symlinked/);
    assert.strictEqual(fs.readFileSync(decoyJson, 'utf8'), '{"decoy":true}\n');
  });
});

test('4. --enclave permits local status, verify, and query on synced bundles while refusing remote network sources', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-ds-enclave-');
    const binDir = makeTmp('rm-ds-enc-bin-');
    const markerFile = path.join(ws, 'crew-invoked.txt');
    makeFakeCrewBinary(
      binDir,
      `const fs = require('fs');
       fs.writeFileSync(${JSON.stringify(markerFile)}, 'called', 'utf8');
       process.exit(99);`
    );

    const { env } = makeCleanEnv(makeTmp, { PATH: binDir });
    const mirror = makeTmp('rm-ds-enc-mirror-');
    createMirror(mirror, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-01',
      files: {
        'model_prices.json': JSON.stringify({
          'claude-sonnet-4-5': { litellm_provider: 'anthropic', input_cost_per_token: 0.000003, output_cost_per_token: 0.000015 },
        }) + '\n',
      },
    });

    const impRes = runDatasetsCli(['--import-mirror', mirror, '--dataset', 'litellm-model-pricing', '--enclave', '--json'], { cwd: ws, env });
    assert.strictEqual(impRes.status, 0, impRes.stderr);
    const impOut = JSON.parse(impRes.stdout);
    assert.strictEqual(impOut.ok, true);
    assert.strictEqual(impOut.enclave, true);

    const stRes = runDatasetsCli(['--status', '--enclave', '--json'], { cwd: ws, env });
    assert.strictEqual(stRes.status, 0, stRes.stderr);
    const stOut = JSON.parse(stRes.stdout);
    assert.strictEqual(stOut.ok, true);
    assert.strictEqual(stOut.enclave, true);
    assert.strictEqual(stOut.verifiedCount, 1);

    const verRes = runDatasetsCli(['--verify', '--dataset', 'litellm-model-pricing', '--enclave', '--json'], { cwd: ws, env });
    assert.strictEqual(verRes.status, 0, verRes.stderr);
    const verOut = JSON.parse(verRes.stdout);
    assert.strictEqual(verOut.ok, true);
    assert.strictEqual(verOut.enclave, true);
    assert.strictEqual(verOut.verified, true);

    const qRes = runDatasetsCli(['--query', '--dataset', 'litellm-model-pricing', '--enclave', '--json'], { cwd: ws, env });
    assert.strictEqual(qRes.status, 0, qRes.stderr);
    const qOut = JSON.parse(qRes.stdout);
    assert.strictEqual(qOut.ok, true);
    assert.strictEqual(qOut.enclave, true);
    assert.strictEqual(qOut.querySource, 'local-enclave');
    assert.strictEqual(qOut.returnedCount, 1);
    assert.strictEqual(fs.existsSync(markerFile), false, '--enclave must not invoke external crew binary');

    // CREW_ENCLAVE=1 env var activates the same local-enclave posture
    const envEnclave = { ...env, CREW_ENCLAVE: '1' };
    const qEnvRes = runDatasetsCli(['--query', '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env: envEnclave });
    assert.strictEqual(qEnvRes.status, 0, qEnvRes.stderr);
    const qEnvOut = JSON.parse(qEnvRes.stdout);
    assert.strictEqual(qEnvOut.enclave, true);
    assert.strictEqual(qEnvOut.querySource, 'local-enclave');
    assert.strictEqual(fs.existsSync(markerFile), false, 'CREW_ENCLAVE=1 must not invoke external crew binary');

    // Remote sources refused in enclave mode and non-enclave mode
    const httpsUrl = ['https', '://example.com/bundle'].join('');
    const gitSshUrl = 'git@example.com:crew/datasets.git';
    for (const args of [
      ['--sync', '--enclave', '--json'],
      ['--import-mirror', httpsUrl, '--dataset', 'litellm-model-pricing', '--enclave', '--json'],
      ['--import-mirror', gitSshUrl, '--dataset', 'litellm-model-pricing', '--enclave', '--json'],
      ['--query', '--dataset', 'litellm-model-pricing', '--url', httpsUrl, '--enclave', '--json'],
    ]) {
      const r = runDatasetsCli(args, { cwd: ws, env });
      assert.strictEqual(r.status, 1);
      const out = JSON.parse(r.stdout);
      assert.strictEqual(out.ok, false);
      assert.strictEqual(out.code, 'ENCLAVE_NETWORK_REFUSED');
    }

    for (const args of [
      ['--sync', '--json'],
      ['--import-mirror', httpsUrl, '--dataset', 'litellm-model-pricing', '--json'],
    ]) {
      const r = runDatasetsCli(args, { cwd: ws, env });
      assert.strictEqual(r.status, 1);
      const out = JSON.parse(r.stdout);
      assert.strictEqual(out.ok, false);
      assert.strictEqual(out.code, 'REMOTE_SOURCE_REFUSED');
    }
  });
});

test('5. Query output honors <= 8192-byte stdout cap and spills oversized results only to --out / .local/', () => {
  withTempDirs((makeTmp) => {
    const ws1 = makeTmp('rm-ds-spill-1-');
    const ws2 = makeTmp('rm-ds-spill-2-');
    const ws3 = makeTmp('rm-ds-spill-3-');
    const { env } = makeCleanEnv(makeTmp, { PATH: '' });

    const pad = 'x'.repeat(160);
    const edgarRows = Array.from({ length: 80 }, (_, idx) => JSON.stringify({
      cik: String(100000 + idx),
      ticker: `T${String(idx).padStart(3, '0')}`,
      company: `Benchmark Corp ${idx} ${pad}`,
      fiscal_year: 2025,
      revenue_usd: 1000000 + idx * 10000,
      gross_margin_pct: 72.5,
      rd_spend_usd: 200000 + idx * 1000,
    })).join('\n') + '\n';

    const mirror = makeTmp('rm-ds-edgar-mirror-');
    createMirror(mirror, {
      dataset: 'sec-edgar-snapshots',
      version: '2026-12-01',
      files: { 'data.jsonl': edgarRows },
    });
    assert.strictEqual(
      runDatasetsCli(['--import-mirror', mirror, '--dataset', 'sec-edgar-snapshots', '--enclave', '--json'], { cwd: ws1, env }).status,
      0
    );

    // 1. Default .local/ spillover
    const res1 = runDatasetsCli(['--query', '--dataset', 'sec-edgar-snapshots', '--limit', '80', '--cwd', ws1, '--enclave', '--json'], { cwd: ws1, env });
    assert.strictEqual(res1.status, 0, res1.stderr);
    assert.ok(Buffer.byteLength(res1.stdout, 'utf8') <= 8192, 'default spill stdout must be <= 8192 bytes');
    const out1 = JSON.parse(res1.stdout);
    assert.strictEqual(out1.ok, true);
    assert.strictEqual(out1.truncated, true);
    assert.strictEqual(out1.totalRecords, 80);
    assert.strictEqual(out1.totalMatched, 80);
    assert.strictEqual(out1.returnedCount, 80);
    const expectedDefaultSpill = path.join('.local', 'datasets-query-sec-edgar-snapshots.json');
    assert.strictEqual(out1.outputPath, expectedDefaultSpill);
    assert.ok(Array.isArray(out1.records) && out1.records.length < 80);
    const full1 = JSON.parse(fs.readFileSync(path.join(ws1, expectedDefaultSpill), 'utf8'));
    assert.strictEqual(full1.records.length, 80);

    // 2. Explicit --out spillover does NOT create .local/
    const explicitRel = path.join('custom', 'edgar-full.json');
    const res2 = runDatasetsCli(
      ['--query', '--dataset', 'sec-edgar-snapshots', '--limit', '80', '--out', explicitRel, '--cwd', ws2, '--enclave', '--json'],
      { cwd: ws2, env }
    );
    assert.strictEqual(res2.status, 0, res2.stderr);
    assert.ok(Buffer.byteLength(res2.stdout, 'utf8') <= 8192, '--out spill stdout must be <= 8192 bytes');
    const out2 = JSON.parse(res2.stdout);
    assert.strictEqual(out2.ok, true);
    assert.strictEqual(out2.truncated, true);
    assert.strictEqual(out2.outputPath, explicitRel);
    const full2 = JSON.parse(fs.readFileSync(path.join(ws2, explicitRel), 'utf8'));
    assert.strictEqual(full2.records.length, 80);
    assert.strictEqual(fs.existsSync(path.join(ws2, '.local')), false, '--out spill must not touch .local/');

    // 3. Small query under 8192 bytes does NOT spill or create .local/
    const res3 = runDatasetsCli(['--query', '--dataset', 'sec-edgar-snapshots', '--limit', '2', '--cwd', ws3, '--enclave', '--json'], { cwd: ws3, env });
    assert.strictEqual(res3.status, 0, res3.stderr);
    assert.ok(Buffer.byteLength(res3.stdout, 'utf8') <= 8192);
    const out3 = JSON.parse(res3.stdout);
    assert.strictEqual(out3.ok, true);
    assert.ok(!out3.truncated);
    assert.strictEqual(out3.records.length, 2);
    assert.strictEqual(fs.existsSync(path.join(ws3, '.local')), false);
  });
});

test('6. engine/roi-calc.js resolves synced litellm-model-pricing (--roi and --audit-tiers) and degrades cleanly when unsynced', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-ds-roi-');
    const { xdg, crewDir, env } = makeCleanEnv(makeTmp, { PATH: '' });

    // Workspace .rainmaker.json
    fs.writeFileSync(
      path.join(ws, '.rainmaker.json'),
      JSON.stringify({
        shared: true,
        budgetCapUsd: 10.0,
        approvedBacklog: [
          {
            id: 'VAL-01',
            title: 'Ship bounded dataset engine',
            userImpact: 10,
            urgency: 10,
            ePatchHours: 0.5,
            status: 'delivered',
            acceptanceProof: 'node --test test/datasets.test.js passes 6/6 (exit 0)',
          },
          {
            id: 'VAL-02',
            title: 'Churn-capped backlog loop',
            userImpact: 9,
            urgency: 8,
            ePatchHours: 1.0,
            status: 'delivered',
            reviewRounds: 4,
            acceptanceProof: 'node --test test/other.test.js passes 2/2 (exit 0)',
          },
        ],
      }, null, 2) + '\n',
      'utf8'
    );

    // .ai-audit/annotations.jsonl (no cost_usd fields)
    fs.mkdirSync(path.join(ws, '.ai-audit'), { recursive: true });
    const annotations = [
      { task_tier: 'leadSpec', model: 'claude-sonnet-4-5', input_tokens: 100000, output_tokens: 50000, cache_read_input_tokens: 20000, verified: true },
      { task_tier: 'opsChecksAndTriage', model: 'claude-sonnet-4-5', input_tokens: 40000, output_tokens: 10000 },
      { task_tier: 'buildCode', model: 'claude-opus-4-5', item_id: 'VAL-02', review_rounds: 4, input_tokens: 50000, output_tokens: 20000 },
      { task_tier: 'opsChecksAndTriage', model: 'ollama/qwen3:8b', input_tokens: 30000, output_tokens: 5000 },
    ];
    fs.writeFileSync(path.join(ws, '.ai-audit', 'annotations.jsonl'), annotations.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    // telemetry sessions.jsonl (no cost_usd field)
    const sessDir = path.join(xdg, 'rainmaker', 'telemetry');
    fs.mkdirSync(sessDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessDir, 'sessions.jsonl'),
      JSON.stringify({
        project: path.basename(ws),
        sessionId: 'sess-ops-1',
        task_tier: 'opsChecksAndTriage',
        model: 'gpt-5',
        input_tokens: 20000,
        output_tokens: 10000,
      }) + '\n',
      'utf8'
    );

    // studio-setup.json with local endpoint URL that must never leak into --audit-tiers stdout
    const localEndpointUrl = ['http', '://127.0.0.1:11434'].join('');
    fs.writeFileSync(
      path.join(crewDir, 'studio-setup.json'),
      JSON.stringify({
        routing: {
          controlPlane: { kind: 'local-llm', provider: 'ollama', endpoint: localEndpointUrl },
          workerPreset: 'balanced',
          taskTiers: { leadSpec: 'frontier', opsChecksAndTriage: 'frontier-sonnet' },
        },
      }, null, 2) + '\n',
      'utf8'
    );

    // 1. Unsynced degradation: --roi and --audit-tiers
    const roiUnsynced = runRoiCli(['--roi', '--engine', 'local', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(roiUnsynced.status, 0, roiUnsynced.stderr);
    assert.ok(Buffer.byteLength(roiUnsynced.stdout, 'utf8') <= 8192);
    const roiUnsyncedOut = JSON.parse(roiUnsynced.stdout);
    assert.strictEqual(roiUnsyncedOut.roi.pricingSource, 'unavailable');
    assert.strictEqual(roiUnsyncedOut.roi.pricingDatasetSynced, false);
    assert.strictEqual(roiUnsyncedOut.roi.pricingDatasetStatus, 'unsynced');
    assert.strictEqual(roiUnsyncedOut.roi.totalSpendUsd, 0);

    // Reported-cost fallback when unsynced
    const reportedInput = path.join(ws, 'reported-input.json');
    fs.writeFileSync(
      reportedInput,
      JSON.stringify({
        totalSpendUsd: 1.25,
        approvedBacklog: [
          { id: 'VAL-01', userImpact: 10, urgency: 10, ePatchHours: 0.5, status: 'delivered', acceptanceProof: 'node --test a.test.js passes 1/1 (exit 0)' },
        ],
      }),
      'utf8'
    );
    const roiReported = runRoiCli(['--roi', '--engine', 'local', '--input', reportedInput, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(roiReported.status, 0, roiReported.stderr);
    const roiReportedOut = JSON.parse(roiReported.stdout);
    assert.strictEqual(roiReportedOut.roi.pricingSource, 'reported');
    assert.strictEqual(roiReportedOut.roi.totalSpendUsd, 1.25);

    const auditUnsynced = runRoiCli(['--audit-tiers', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(auditUnsynced.status, 0, auditUnsynced.stderr);
    assert.ok(Buffer.byteLength(auditUnsynced.stdout, 'utf8') <= 8192);
    assert.strictEqual(auditUnsynced.stdout.includes('127.0.0.1'), false, 'studio-setup endpoint must not leak into stdout');
    const auditUnsyncedOut = JSON.parse(auditUnsynced.stdout);
    assert.strictEqual(auditUnsyncedOut.ok, true);
    assert.strictEqual(auditUnsyncedOut.gate, 'tier-roi');
    assert.strictEqual(auditUnsyncedOut.pricingSource, 'unavailable');
    assert.strictEqual(auditUnsyncedOut.pricingDatasetSynced, false);
    assert.strictEqual(auditUnsyncedOut.offlineFallback, true);
    assert.strictEqual(auditUnsyncedOut.pass, false);
    assert.strictEqual(auditUnsyncedOut.leakage.opsChecksAndTriage.tokens, 80000);
    assert.strictEqual(auditUnsyncedOut.leakage.invLlm07Churn.tokens, 70000);
    assert.strictEqual(auditUnsyncedOut.opsLocalTokens, 35000);
    assert.ok(auditUnsyncedOut.recommendations.some((r) => r.includes('litellm-model-pricing')));

    // 2. Sync litellm-model-pricing and verify exact token pricing + leakage recovery deltas
    const pricingMirror = makeTmp('rm-ds-roi-pricing-');
    createMirror(pricingMirror, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-01',
      files: {
        'model_prices.json': JSON.stringify({
          'claude-sonnet-4-5': {
            litellm_provider: 'anthropic',
            input_cost_per_token: 0.000003,
            output_cost_per_token: 0.000015,
            cache_read_input_token_cost: 0.0000003,
          },
          'claude-opus-4-5': {
            litellm_provider: 'anthropic',
            input_cost_per_token: 0.000015,
            output_cost_per_token: 0.000075,
          },
          'gpt-5': {
            litellm_provider: 'openai',
            input_cost_per_token: 0.000005,
            output_cost_per_token: 0.00002,
          },
        }) + '\n',
      },
    });
    assert.strictEqual(
      runDatasetsCli(['--import-mirror', pricingMirror, '--dataset', 'litellm-model-pricing', '--enclave', '--json'], { cwd: ws, env }).status,
      0
    );

    const roiSynced = runRoiCli(['--roi', '--engine', 'local', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(roiSynced.status, 0, roiSynced.stderr);
    assert.ok(Buffer.byteLength(roiSynced.stdout, 'utf8') <= 8192);
    const roiSyncedOut = JSON.parse(roiSynced.stdout);
    assert.strictEqual(roiSyncedOut.roi.pricingSource, 'litellm-model-pricing');
    assert.strictEqual(roiSyncedOut.roi.pricingDatasetSynced, true);
    assert.strictEqual(roiSyncedOut.roi.pricingDatasetVersion, '2026-12-01');
    assert.strictEqual(roiSyncedOut.roi.totalSpendUsd, 3.576);

    const directTelemetry = roi.collectLocalTelemetry(ws, env);
    assert.strictEqual(directTelemetry.vibesCostUsd, 3.576);
    assert.strictEqual(directTelemetry.telemetryCostUsd, 0.3);
    assert.strictEqual(directTelemetry.pricingSource, 'litellm-model-pricing');

    const auditSynced = runRoiCli(['--audit-tiers', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(auditSynced.status, 0, auditSynced.stderr);
    assert.ok(Buffer.byteLength(auditSynced.stdout, 'utf8') <= 8192);
    const auditSyncedOut = JSON.parse(auditSynced.stdout);
    assert.strictEqual(auditSyncedOut.ok, true);
    assert.strictEqual(auditSyncedOut.pass, false);
    assert.strictEqual(auditSyncedOut.pricingSource, 'litellm-model-pricing');
    assert.strictEqual(auditSyncedOut.pricingDatasetSynced, true);
    assert.strictEqual(auditSyncedOut.offlineFallback, false);
    assert.strictEqual(auditSyncedOut.totalSpendUsd, 3.876);
    assert.strictEqual(auditSyncedOut.leakage.opsChecksAndTriage.events, 2);
    assert.strictEqual(auditSyncedOut.leakage.opsChecksAndTriage.tokens, 80000);
    assert.strictEqual(auditSyncedOut.leakage.opsChecksAndTriage.spendUsd, 0.57);
    assert.strictEqual(auditSyncedOut.leakage.invLlm07Churn.events, 1);
    assert.strictEqual(auditSyncedOut.leakage.invLlm07Churn.tokens, 70000);
    assert.strictEqual(auditSyncedOut.leakage.invLlm07Churn.spendUsd, 2.25);
    assert.strictEqual(auditSyncedOut.leakage.totalLeakedSpendUsd, 2.82);
    assert.strictEqual(auditSyncedOut.recovery.recoverableSpendUsd, 2.82);
    assert.strictEqual(auditSyncedOut.recovery.projectedSpendUsd, 1.056);
    assert.strictEqual(auditSyncedOut.recovery.currentVvPerDollar, 51.6);
    assert.strictEqual(auditSyncedOut.recovery.projectedVvPerDollar, 189.39);
    assert.strictEqual(auditSyncedOut.recovery.vvPerDollarDelta, 137.79);

    const findingTypes = new Set(auditSyncedOut.findings.map((f) => f.type));
    assert.ok(findingTypes.has('ops-tier-frontier-leakage'));
    assert.ok(findingTypes.has('inv-llm-07-churn-leakage'));
    assert.ok(findingTypes.has('ops-tier-routed-to-frontier'));

    // 3. Tampered pricing bundle degrades safely without trusting tampered rates
    const installedPricing = path.join(crewDir, 'datasets', 'litellm-model-pricing', '2026-12-01', 'model_prices.json');
    const savedPricing = fs.readFileSync(installedPricing, 'utf8');
    fs.writeFileSync(installedPricing, savedPricing.replace('0.000003', '9.999999'), 'utf8');
    const auditTampered = runRoiCli(['--audit-tiers', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(auditTampered.status, 0, auditTampered.stderr);
    const auditTamperedOut = JSON.parse(auditTampered.stdout);
    assert.strictEqual(auditTamperedOut.pricingDatasetSynced, false);
    assert.strictEqual(auditTamperedOut.pricingDatasetStatus, 'tampered');
    assert.strictEqual(auditTamperedOut.pricingSource, 'unavailable');
    assert.strictEqual(auditTamperedOut.totalSpendUsd, 0);

    // 4. Symlinked pricing bundle fails closed in roi-calc.js
    const decoyPricing = path.join(ws, 'decoy-prices.json');
    fs.writeFileSync(decoyPricing, savedPricing, 'utf8');
    fs.unlinkSync(installedPricing);
    fs.symlinkSync(decoyPricing, installedPricing, 'file');
    const auditSymlinked = runRoiCli(['--audit-tiers', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(auditSymlinked.status, 1);
    assert.match(JSON.parse(auditSymlinked.stdout).error, /Refusing symlinked/);
  });
});

test('7. Phase 2 verifier regressions: atomic rollback, manifest.json entry refusal, SHA256SUMS dedup, TOCTOU verified buffer, enclave roi-calc, and >8192B CLI error cap', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-ds-reg-');
    const { crewDir, env } = makeCleanEnv(makeTmp, { PATH: '' });

    // 1. Symlinked current.json before --import-mirror refuses cleanly with zero partial activation or orphaned backup/staging
    const m1 = makeTmp('rm-ds-reg-m1-');
    const p1 = JSON.stringify({ 'claude-sonnet-4-5': { input_cost_per_token: 0.000003, output_cost_per_token: 0.000015 } }) + '\n';
    createMirror(m1, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-01',
      files: { 'model_prices.json': p1 },
    });
    assert.strictEqual(
      runDatasetsCli(['--import-mirror', m1, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env }).status,
      0
    );

    const dsDir = path.join(crewDir, 'datasets', 'litellm-model-pricing');
    const currentPath = path.join(dsDir, 'current.json');
    const savedCurrentRaw = fs.readFileSync(currentPath, 'utf8');
    const decoyFile = path.join(ws, 'decoy-current.json');
    fs.writeFileSync(decoyFile, '{"decoy":true}\n', 'utf8');
    fs.unlinkSync(currentPath);
    fs.symlinkSync(decoyFile, currentPath, 'file');

    const m2 = makeTmp('rm-ds-reg-m2-');
    const p2 = JSON.stringify({ 'gpt-5': { input_cost_per_token: 0.000005, output_cost_per_token: 0.00002 } }) + '\n';
    createMirror(m2, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-02',
      files: { 'model_prices.json': p2 },
    });

    const symCurImp = runDatasetsCli(['--import-mirror', m2, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(symCurImp.status, 1);
    assert.strictEqual(JSON.parse(symCurImp.stdout).code, 'SYMLINK_REFUSED');
    assert.strictEqual(fs.existsSync(path.join(dsDir, '2026-12-02')), false, 'v2 dir must not remain after rollback');
    assert.strictEqual(fs.existsSync(path.join(dsDir, '2026-12-01', 'model_prices.json')), true, 'v1 dir must remain intact');
    const dsEntriesAfterSym = fs.readdirSync(dsDir);
    assert.strictEqual(dsEntriesAfterSym.some((n) => n.startsWith('.backup-') || n.startsWith('.staging-')), false);
    assert.strictEqual(fs.readFileSync(decoyFile, 'utf8'), '{"decoy":true}\n');

    // Restore valid current.json
    fs.unlinkSync(currentPath);
    fs.writeFileSync(currentPath, savedCurrentRaw, 'utf8');

    // 2. Mirror listing only manifest.json, ./manifest.json, or entryFile=./manifest.json fails closed without mutating current.json
    for (const relName of ['manifest.json', './manifest.json']) {
      const mOnlyManifest = makeTmp('rm-ds-reg-manonly-');
      const innerManifest = JSON.stringify({ note: 'self-referential' }) + '\n';
      fs.writeFileSync(
        path.join(mOnlyManifest, 'manifest.json'),
        JSON.stringify({
          dataset: 'litellm-model-pricing',
          version: '2026-12-03',
          files: [{ path: relName, sha256: sha256(innerManifest) }],
        }),
        'utf8'
      );
      // Recompute with actual written manifest bytes is impossible for self-hash, so test both manifest-only and ./manifest.json + dummy
      const actualBuf = fs.readFileSync(path.join(mOnlyManifest, 'manifest.json'));
      fs.writeFileSync(
        path.join(mOnlyManifest, 'manifest.json'),
        JSON.stringify({
          dataset: 'litellm-model-pricing',
          version: '2026-12-03',
          files: [{ path: relName, sha256: sha256(actualBuf) }],
        }),
        'utf8'
      );
      const rMan = runDatasetsCli(['--import-mirror', mOnlyManifest, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
      assert.strictEqual(rMan.status, 1);
      assert.ok(['MANIFEST_INVALID', 'CHECKSUM_MISMATCH'].includes(JSON.parse(rMan.stdout).code));
      assert.strictEqual(fs.readFileSync(currentPath, 'utf8'), savedCurrentRaw);
      assert.strictEqual(fs.existsSync(path.join(dsDir, '2026-12-03')), false);
    }

    const mEntryManifest = makeTmp('rm-ds-reg-entryman-');
    const validPayload = JSON.stringify({ 'gpt-5': { input_cost_per_token: 0.000005 } }) + '\n';
    createMirror(mEntryManifest, {
      dataset: 'litellm-model-pricing',
      version: '2026-12-04',
      entryFile: './manifest.json',
      files: { 'model_prices.json': validPayload },
    });
    const rEntryMan = runDatasetsCli(['--import-mirror', mEntryManifest, '--dataset', 'litellm-model-pricing', '--json'], { cwd: ws, env });
    assert.strictEqual(rEntryMan.status, 1);
    assert.strictEqual(JSON.parse(rEntryMan.stdout).code, 'MANIFEST_INVALID');
    assert.strictEqual(fs.readFileSync(currentPath, 'utf8'), savedCurrentRaw);
    assert.strictEqual(fs.existsSync(path.join(dsDir, '2026-12-04')), false);
    assert.strictEqual(fs.readdirSync(dsDir).some((n) => n.startsWith('.backup-') || n.startsWith('.staging-')), false);

    // 3. SHA256SUMS dedup and conflicting-hash refusal
    const mDupSums = makeTmp('rm-ds-reg-dupsums-');
    const saasRow = JSON.stringify({ segment: 'mid-market', arpu_usd: 199 }) + '\n';
    fs.writeFileSync(path.join(mDupSums, 'data.jsonl'), saasRow, 'utf8');
    const sumHex = sha256(saasRow);
    fs.writeFileSync(path.join(mDupSums, 'SHA256SUMS'), `${sumHex}  ./data.jsonl\n${sumHex}  data.jsonl\n`, 'utf8');
    const rDupSums = runDatasetsCli(['--import-mirror', mDupSums, '--dataset', 'saas-pricing-benchmarks', '--version', 'v1', '--json'], { cwd: ws, env });
    assert.strictEqual(rDupSums.status, 0, rDupSums.stderr);
    const dupOut = JSON.parse(rDupSums.stdout);
    assert.strictEqual(dupOut.fileCount, 1);
    assert.strictEqual(dupOut.files.length, 1);
    assert.strictEqual(dupOut.files[0].path, 'data.jsonl');

    const mConflictSums = makeTmp('rm-ds-reg-conflictsums-');
    fs.writeFileSync(path.join(mConflictSums, 'data.jsonl'), saasRow, 'utf8');
    fs.writeFileSync(
      path.join(mConflictSums, 'SHA256SUMS'),
      `${sumHex}  ./data.jsonl\n${'b'.repeat(64)}  data.jsonl\n`,
      'utf8'
    );
    const rConflictSums = runDatasetsCli(['--import-mirror', mConflictSums, '--dataset', 'sec-edgar-snapshots', '--version', 'v1', '--json'], { cwd: ws, env });
    assert.strictEqual(rConflictSums.status, 1);
    assert.strictEqual(JSON.parse(rConflictSums.stdout).code, 'MANIFEST_INVALID');

    // 4. TOCTOU single-read verified buffer: includeEntryBuffer returns verified Buffer, default omits it
    const verifiedWithBuf = datasets.verifyDataset('litellm-model-pricing', { env, includeEntryBuffer: true });
    assert.strictEqual(verifiedWithBuf.ok, true);
    assert.ok(Buffer.isBuffer(verifiedWithBuf.entryBuffer));
    assert.strictEqual(datasets.sha256Buffer(verifiedWithBuf.entryBuffer), sha256(p1));

    const verifiedNoBuf = datasets.verifyDataset('litellm-model-pricing', { env });
    assert.strictEqual(verifiedNoBuf.ok, true);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(verifiedNoBuf, 'entryBuffer'), false);

    // 5. Oversized (> 8192-byte) invalid CLI arg with --json on engine/datasets.js stays <= 8192 bytes without .local spill
    const wsErr = makeTmp('rm-ds-reg-err-');
    const bigFlag = '--' + 'x'.repeat(9500);
    const bigArgRes = runDatasetsCli([bigFlag, '--json'], { cwd: wsErr, env });
    assert.strictEqual(bigArgRes.status, 2);
    assert.ok(Buffer.byteLength(bigArgRes.stdout, 'utf8') <= 8192);
    const bigArgOut = JSON.parse(bigArgRes.stdout);
    assert.strictEqual(bigArgOut.ok, false);
    assert.strictEqual(bigArgOut.code, 'CLI_ARG_ERROR');
    assert.strictEqual(fs.existsSync(path.join(wsErr, '.local')), false);

    // 6. CREW_ENCLAVE=1 in engine/roi-calc.js (evaluateWithEngine) skips external crew foundry bridge
    let foundryCalled = false;
    const enclaveEnv = { ...env, CREW_ENCLAVE: '1' };
    const inputData = {
      items: [{ id: 'VAL-01', userImpact: 10, urgency: 10, ePatchHours: 0.5, status: 'delivered', acceptanceProof: 'ok' }],
      ledger: { budgetCapUsd: 10 },
      ledgerFound: true,
      ledgerSource: 'input',
      inputOverrides: {},
    };
    const telemetry = { totalTokens: 0, totalSpendUsd: 0, agentHours: 0.5, pricingSource: 'unavailable' };
    const evalAuto = roi.evaluateWithEngine(inputData, telemetry, {
      engine: 'auto',
      env: enclaveEnv,
      crewBin: '/fake/bin/crew',
      spawnSync: () => {
        foundryCalled = true;
        return { status: 0, stdout: '{}' };
      },
    });
    assert.strictEqual(foundryCalled, false);
    assert.strictEqual(evalAuto.evaluatorSource, 'local-fallback');
    assert.strictEqual(evalAuto.foundryReason, 'enclave-local-only');
  });
});
