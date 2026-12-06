'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const roi = require('../engine/roi-calc');

const ROOT = path.join(__dirname, '..');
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
  const home = makeTmp('rm-roi-home-');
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

function runGit(cwd, args, extraEnv = null) {
  const res = spawnSync(
    'git',
    ['-C', cwd, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    {
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        ...(extraEnv || {}),
      },
    }
  );
  assert.strictEqual(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return String(res.stdout || '').trim();
}

function runRoiCli(args, { cwd = ROOT, env = process.env } = {}) {
  return spawnSync(process.execPath, [ROI_CLI, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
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

test('golden ValueScore vectors, Safe gate P0-MUST-FIX promotion, and 80% scope cutline ranking', () => {
  // 1. Golden ValueScore = (UserImpact * Urgency) / Math.max(0.25, E_patch + NewBridges * 0.5)
  const v1 = roi.normalizeItem({ id: 'V1', userImpact: 10, urgency: 10, ePatchHours: 0.5, newBridges: 0 });
  assert.strictEqual(v1.valueScore, 200);
  assert.strictEqual(v1.priority, 'P1');
  assert.strictEqual(v1.isSafeGateFailure, false);

  const vFloor = roi.normalizeItem({ id: 'V2', userImpact: 8, urgency: 5, ePatchHours: 0.1, newBridges: 0 });
  assert.strictEqual(vFloor.denominator, 0.25);
  assert.strictEqual(vFloor.valueScore, 160);
  assert.strictEqual(vFloor.priority, 'P1');

  const vBridges = roi.normalizeItem({ id: 'V3', userImpact: 8, urgency: 5, ePatchHours: 1.0, newBridges: 2 });
  assert.strictEqual(vBridges.denominator, 2);
  assert.strictEqual(vBridges.valueScore, 20);
  assert.strictEqual(vBridges.priority, 'P2');

  const vLow = roi.normalizeItem({ id: 'V4', userImpact: 2, urgency: 3, ePatchHours: 1.0, newBridges: 0 });
  assert.strictEqual(vLow.valueScore, 6);
  assert.strictEqual(vLow.priority, 'DEFER');

  assert.strictEqual(roi.parseHoursStrict('30m'), 0.5);
  assert.strictEqual(roi.parseHoursStrict('2h'), 2);

  // 2. Safe gate immediate P0-MUST-FIX promotion & sorting ahead of high-ROI non-safe items
  const safeExplicit = roi.normalizeItem({ id: 'S1', title: 'Regular title', isSafeGateFailure: true, userImpact: 2, urgency: 2, ePatchHours: 4 });
  assert.strictEqual(safeExplicit.isSafeGateFailure, true);
  assert.strictEqual(safeExplicit.isInfinite, true);
  assert.strictEqual(safeExplicit.valueScore, 9999);
  assert.strictEqual(safeExplicit.priority, 'P0-MUST-FIX');

  const safeFlag = roi.normalizeItem({ id: 'S2', title: 'Auth bypass via token replay', safeGateBreach: true });
  assert.strictEqual(safeFlag.isSafeGateFailure, true);
  assert.strictEqual(safeFlag.priority, 'P0-MUST-FIX');

  const safeKeyword = roi.normalizeItem({ id: 'S3', kind: 'trust-breach', title: 'Session trust boundary breach' });
  assert.strictEqual(safeKeyword.isSafeGateFailure, true);
  assert.strictEqual(safeKeyword.priority, 'P0-MUST-FIX');

  // Untrusted input claiming P0-MUST-FIX must NOT be promoted
  const untrustedClaim = roi.normalizeItem({
    id: 'U1',
    title: 'Auth bypass claim from external repo',
    priority: 'P0-MUST-FIX',
    isSafeGateFailure: true,
    untrustedData: true,
    userImpact: 5,
    urgency: 5,
    ePatchHours: 1,
  });
  assert.strictEqual(untrustedClaim.isSafeGateFailure, false);
  assert.strictEqual(untrustedClaim.valueScore, 25);
  assert.strictEqual(untrustedClaim.priority, 'P2');

  const untrustedCrossEffort = roi.normalizeItem({
    id: 'U2',
    kind: 'cross_effort_sync',
    priority: 'P0',
    safeGateBreach: true,
    userImpact: 4,
    urgency: 4,
    ePatchHours: 1,
  });
  assert.strictEqual(untrustedCrossEffort.isSafeGateFailure, false);
  assert.strictEqual(untrustedCrossEffort.priority, 'P2');

  // 3. 80% scope cutline rankings: 1 Safe P0 + 10 non-safe items -> top 20% (2) + Safe P0 above, 8 below
  const backlog = [
    { id: 'SAFE-1', title: 'Fix symlink escape', safeGateBreach: true, userImpact: 5, urgency: 5, ePatchHours: 2 },
    { id: 'N-01', userImpact: 10, urgency: 10, ePatchHours: 0.5 }, // 200
    { id: 'N-02', userImpact: 10, urgency: 8, ePatchHours: 0.5 },  // 160
    { id: 'N-03', userImpact: 8, urgency: 6, ePatchHours: 1.0 },   // 48
    { id: 'N-04', userImpact: 6, urgency: 5, ePatchHours: 1.0 },   // 30 (defer)
    { id: 'N-05', userImpact: 5, urgency: 4, ePatchHours: 1.0 },   // 20 (defer)
    { id: 'N-06', userImpact: 4, urgency: 4, ePatchHours: 1.0 },   // 16 (defer)
    { id: 'N-07', userImpact: 3, urgency: 4, ePatchHours: 1.0 },   // 12 (cut)
    { id: 'N-08', userImpact: 2, urgency: 4, ePatchHours: 1.0 },   // 8  (cut)
    { id: 'N-09', userImpact: 2, urgency: 3, ePatchHours: 1.0 },   // 6  (cut)
    { id: 'N-10', userImpact: 1, urgency: 2, ePatchHours: 1.0 },   // 2  (cut)
  ];

  const scored = roi.scoreBacklog(backlog);
  assert.strictEqual(scored[0].id, 'SAFE-1');
  assert.strictEqual(scored[1].id, 'N-01');
  assert.strictEqual(scored[2].id, 'N-02');

  const cutline = roi.computeCutlineRankings(scored);
  assert.strictEqual(cutline.cutRatio, 0.8);
  assert.strictEqual(cutline.safeGatePromotedCount, 1);
  assert.strictEqual(cutline.aboveCutlineCount, 3);
  assert.strictEqual(cutline.belowCutlineCount, 8);
  assert.deepStrictEqual(cutline.aboveCutline.map((x) => x.id), ['SAFE-1', 'N-01', 'N-02']);
  assert.strictEqual(cutline.aboveCutline[0].cutlineReason, 'safe-gate-p0');
  assert.strictEqual(cutline.aboveCutline[1].cutlineReason, 'top-roi-slice');
  assert.strictEqual(cutline.belowCutline.find((x) => x.id === 'N-04').cutlineDecision, 'defer');
  assert.strictEqual(cutline.belowCutline.find((x) => x.id === 'N-07').cutlineDecision, 'cut');

  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-roi-cutline-');
    const { env } = makeCleanEnv(makeTmp);
    const inputPath = path.join(ws, 'backlog.json');
    fs.writeFileSync(inputPath, JSON.stringify({ approvedBacklog: backlog }), 'utf8');

    const res = runRoiCli(['--cutline', '--engine', 'local', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.strictEqual(out.cutline.aboveCutlineCount, 3);
    assert.strictEqual(out.cutline.belowCutlineCount, 8);
    assert.strictEqual(out.cutline.safeGatePromotedCount, 1);
  });
});

test('Delivery Pace and VV/1M tok yield math with INV-LLM-07 0 VV churn-cap enforcement', () => {
  const rawItems = [
    {
      id: 'VAL-01',
      userImpact: 10,
      urgency: 10,
      ePatchHours: 0.5,
      status: 'delivered',
      acceptanceProof: 'node --test test/a.test.js passes 5/5 (exit 0)',
    },
    {
      id: 'VAL-02',
      userImpact: 10,
      urgency: 5,
      ePatchHours: 0.5,
      status: 'delivered',
      acceptanceProof: 'node --test test/b.test.js passes 4/4 (exit 0)',
    },
    {
      // Boundary: exactly 3 reviewRounds and 20 stuckMinutes is NOT churn-capped
      id: 'VAL-03',
      userImpact: 6,
      urgency: 5,
      ePatchHours: 1.0,
      status: 'delivered',
      reviewRounds: 3,
      stuckMinutes: 20,
      acceptanceProof: 'node --test test/c.test.js passes 3/3 (exit 0)',
    },
    {
      // Churn-capped: reviewRounds > 3 -> 0 VV
      id: 'VAL-04',
      userImpact: 10,
      urgency: 10,
      ePatchHours: 0.5,
      status: 'delivered',
      reviewRounds: 4,
      acceptanceProof: 'node --test test/d.test.js passes 2/2 (exit 0)',
    },
    {
      // Churn-capped: stuckMinutes > 20 -> 0 VV
      id: 'VAL-05',
      userImpact: 9,
      urgency: 8,
      ePatchHours: 1.0,
      status: 'delivered',
      stuckMinutes: 21,
      acceptanceProof: 'node --test test/e.test.js passes 2/2 (exit 0)',
    },
    {
      // Churn-capped: stuckSeconds > 1200 -> 0 VV
      id: 'VAL-06',
      userImpact: 8,
      urgency: 5,
      ePatchHours: 1.0,
      status: 'delivered',
      stuckSeconds: 1261,
      acceptanceProof: 'node --test test/f.test.js passes 2/2 (exit 0)',
    },
    { id: 'VAL-07', userImpact: 5, urgency: 5, ePatchHours: 1.0, status: 'in_progress' },
    { id: 'VAL-08', userImpact: 5, urgency: 4, ePatchHours: 0.5, status: 'approved' },
    { id: 'VAL-09', userImpact: 3, urgency: 3, ePatchHours: 1.0, status: 'deferred' },
    { id: 'VAL-10', userImpact: 2, urgency: 2, ePatchHours: 1.0, status: 'cut' },
  ];

  const scored = roi.scoreBacklog(rawItems);
  const byId = Object.fromEntries(scored.map((it) => [it.id, it]));

  assert.strictEqual(byId['VAL-01'].verifiedValue, 200);
  assert.strictEqual(byId['VAL-02'].verifiedValue, 100);
  assert.strictEqual(byId['VAL-03'].churnCapped, false);
  assert.strictEqual(byId['VAL-03'].verifiedValue, 30);

  assert.strictEqual(byId['VAL-04'].churnCapped, true);
  assert.strictEqual(byId['VAL-04'].verifiedValue, 0);
  assert.ok(byId['VAL-04'].churnReasons.includes('reviewRounds>3'));

  assert.strictEqual(byId['VAL-05'].churnCapped, true);
  assert.strictEqual(byId['VAL-05'].verifiedValue, 0);
  assert.ok(byId['VAL-05'].churnReasons.includes('stuckMinutes>20'));

  assert.strictEqual(byId['VAL-06'].churnCapped, true);
  assert.strictEqual(byId['VAL-06'].verifiedValue, 0);

  const telemetry = { agentHours: 1.5 };
  const pace = roi.computeDeliveryPace(scored, telemetry);
  assert.strictEqual(pace.total, 10);
  assert.strictEqual(pace.activeScope, 8); // 10 - 1 deferred - 1 cut
  assert.strictEqual(pace.delivered, 3);
  assert.strictEqual(pace.churnCapped, 3);
  assert.strictEqual(pace.inProgress, 1);
  assert.strictEqual(pace.approved, 1);
  assert.strictEqual(pace.deferred, 1);
  assert.strictEqual(pace.cut, 1);
  assert.strictEqual(pace.deliveryRate, 0.375);
  assert.strictEqual(pace.deliveryPercent, 37.5);
  assert.strictEqual(pace.deliveredEPatchHours, 2); // 0.5 + 0.5 + 1.0
  assert.strictEqual(pace.wipEPatchHours, 1.5); // 1.0 + 0.5
  assert.strictEqual(pace.deliveredPerHour, 2); // 3 / 1.5

  const metrics = roi.computeRoiMetrics(
    scored,
    telemetry,
    { budgetCapUsd: 10.0 },
    { totalTokens: 500000, totalSpendUsd: 3.3 }
  );
  assert.strictEqual(metrics.invLlm07Enforced, true);
  assert.strictEqual(metrics.churnCappedCount, 3);
  assert.deepStrictEqual(metrics.churnCappedIds.sort(), ['VAL-04', 'VAL-05', 'VAL-06']);
  assert.strictEqual(metrics.verifiedValueTotal, 330); // 200 + 100 + 30
  assert.strictEqual(metrics.vvPerMillionTokens, 660); // (330 / 500000) * 1_000_000
  assert.strictEqual(metrics.vvPerDollar, 100); // 330 / 3.3
  assert.strictEqual(metrics.costPerOutcomeUsd, 1.1); // 3.3 / 3
  assert.strictEqual(metrics.withinBudget, true);

  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-roi-pace-');
    const { env } = makeCleanEnv(makeTmp);
    const inputPath = path.join(ws, 'pace-input.json');
    fs.writeFileSync(
      inputPath,
      JSON.stringify({
        budgetCapUsd: 10.0,
        totalTokens: 500000,
        totalSpendUsd: 3.3,
        agentHours: 1.5,
        approvedBacklog: rawItems,
      }),
      'utf8'
    );

    const res = runRoiCli(['--pace', '--roi', '--engine', 'local', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.strictEqual(out.roi.verifiedValueTotal, 330);
    assert.strictEqual(out.roi.vvPerMillionTokens, 660);
    assert.strictEqual(out.roi.churnCappedCount, 3);
    assert.strictEqual(out.pace.deliveryRate, 0.375);
  });
});

test('3-Gate verifiers: --check-diff, --audit-delivery, and --triage-inbox', () => {
  // 1. --check-diff (Cut-to-Bone Gate)
  withTempDirs((makeTmp) => {
    const repo = makeTmp('rm-roi-diff-');
    const { env } = makeCleanEnv(makeTmp);

    runGit(repo, ['init']);
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'sample', version: '1.0.0', dependencies: {} }, null, 2) + '\n', 'utf8');
    fs.writeFileSync(
      path.join(repo, '.rainmaker.json'),
      JSON.stringify({
        shared: true,
        cutline: [
          'No external npm runtime dependencies',
          'forbidden-paths: vendor/**, secrets/',
          'max-files: 5',
        ],
      }, null, 2) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(repo, '.neckbeard.json'),
      JSON.stringify({ architecture: { bridgeCount: 1 } }, null, 2) + '\n',
      'utf8'
    );
    runGit(repo, ['add', 'package.json', '.rainmaker.json', '.neckbeard.json']);
    runGit(repo, ['commit', '-m', 'init']);

    // Clean state passes
    const cleanRes = runRoiCli(['--check-diff', '--cwd', repo, '--json'], { cwd: repo, env });
    assert.strictEqual(cleanRes.status, 0, cleanRes.stderr);
    const cleanOut = JSON.parse(cleanRes.stdout);
    assert.strictEqual(cleanOut.gate, 'cut-to-bone');
    assert.strictEqual(cleanOut.pass, true);
    assert.deepStrictEqual(cleanOut.violations, []);
    assert.deepStrictEqual(cleanOut.addedDeps, []);
    assert.strictEqual(cleanOut.bridgeDelta, 0);

    // Violate runtime dep, forbidden path, and bridgeCount
    fs.writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'sample', version: '1.0.0', dependencies: { lodash: '^4.17.21' } }, null, 2) + '\n',
      'utf8'
    );
    fs.mkdirSync(path.join(repo, 'vendor'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'vendor', 'bloat.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(
      path.join(repo, '.neckbeard.json'),
      JSON.stringify({ architecture: { bridgeCount: 3 } }, null, 2) + '\n',
      'utf8'
    );

    const badRes = runRoiCli(['--check-diff', '--cwd', repo, '--json'], { cwd: repo, env });
    assert.strictEqual(badRes.status, 0, badRes.stderr);
    const badOut = JSON.parse(badRes.stdout);
    assert.strictEqual(badOut.pass, false);
    assert.deepStrictEqual(badOut.addedDeps, ['lodash']);
    assert.strictEqual(badOut.bridgeDelta, 2);
    const vTypes = new Set(badOut.violations.map((v) => v.type));
    assert.ok(vTypes.has('added-runtime-dep'));
    assert.ok(vTypes.has('forbidden-path'));
    assert.ok(vTypes.has('bridge-count-increase'));

    // Reject option/range injection in --base
    for (const badRef of ['--exec=evil', 'main..HEAD']) {
      const injRes = runRoiCli(['--check-diff', '--base', badRef, '--cwd', repo, '--json'], { cwd: repo, env });
      assert.strictEqual(injRes.status, 2);
      assert.strictEqual(JSON.parse(injRes.stdout).ok, false);
    }
  });

  // 2. --audit-delivery (Measured Gate)
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-roi-audit-');
    const { env } = makeCleanEnv(makeTmp);

    fs.writeFileSync(
      path.join(ws, '.rainmaker.json'),
      JSON.stringify({
        shared: true,
        approvedBacklog: [
          {
            id: 'VAL-01',
            title: 'Verified deliverable',
            userImpact: 10,
            urgency: 10,
            ePatchHours: 0.5,
            status: 'delivered',
            acceptanceProof: 'node --test test/tooling.test.js passes 3/3 (exit 0)',
          },
          {
            id: 'VAL-02',
            title: 'Prose-only claim',
            userImpact: 9,
            urgency: 9,
            ePatchHours: 0.5,
            status: 'delivered',
            acceptanceProof: 'all tests passed',
          },
          {
            id: 'VAL-03',
            title: 'Too many review rounds',
            userImpact: 8,
            urgency: 8,
            ePatchHours: 0.5,
            status: 'delivered',
            reviewRounds: 4,
            acceptanceProof: 'node --test test/x.test.js passes 2/2 (exit 0)',
          },
          {
            id: 'VAL-04',
            title: 'Stuck too long',
            userImpact: 8,
            urgency: 7,
            ePatchHours: 1.0,
            status: 'delivered',
            stuckMinutes: 25,
            acceptanceProof: 'node --test test/y.test.js passes 2/2 (exit 0)',
          },
        ],
      }, null, 2) + '\n',
      'utf8'
    );

    const auditAll = runRoiCli(['--audit-delivery', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(auditAll.status, 0, auditAll.stderr);
    const outAll = JSON.parse(auditAll.stdout);
    assert.strictEqual(outAll.gate, 'measured');
    assert.strictEqual(outAll.pass, false);
    assert.strictEqual(outAll.proseOnlyRejectedCount, 1);
    assert.strictEqual(outAll.churnCappedCount, 2);
    assert.strictEqual(outAll.reSliceRequired, true);
    assert.strictEqual(outAll.reSliceAction, 'propellerhead');
    assert.strictEqual(outAll.deliveredCount, 1);
    assert.strictEqual(outAll.verifiedValueTotal, 200);

    const byId = Object.fromEntries(outAll.items.map((it) => [it.id, it]));
    assert.strictEqual(byId['VAL-02'].gateStatus, 'REJECTED');
    assert.strictEqual(byId['VAL-02'].verifiedValue, 0);
    assert.ok(byId['VAL-02'].reasons.includes('prose-only-proof'));
    assert.strictEqual(byId['VAL-03'].gateStatus, 'CHURN-CAPPED');
    assert.strictEqual(byId['VAL-03'].reSliceAction, 'propellerhead');
    assert.strictEqual(byId['VAL-04'].gateStatus, 'CHURN-CAPPED');
    assert.strictEqual(byId['VAL-04'].verifiedValue, 0);

    // Single-item audit passes when cross-stores are clean
    const singleOk = JSON.parse(runRoiCli(['--audit-delivery', '--id', 'VAL-01', '--cwd', ws, '--json'], { cwd: ws, env }).stdout);
    assert.strictEqual(singleOk.found, true);
    assert.strictEqual(singleOk.pass, true);
    assert.strictEqual(singleOk.deliveredCount, 1);

    // Cross-store .edgelord.json open fault blocks delivery
    const edgelordPath = path.join(ws, '.edgelord.json');
    fs.writeFileSync(edgelordPath, JSON.stringify({ openFaults: [{ id: 'EL-1', status: 'open' }] }), 'utf8');
    const blockedEl = JSON.parse(runRoiCli(['--audit-delivery', '--id', 'VAL-01', '--cwd', ws, '--json'], { cwd: ws, env }).stdout);
    assert.strictEqual(blockedEl.pass, false);
    assert.strictEqual(blockedEl.items[0].gateStatus, 'BLOCKED');
    assert.strictEqual(blockedEl.items[0].verifiedValue, 0);
    assert.ok(blockedEl.crossStoreBlockers.some((b) => b.code === 'edgelord-open-faults'));

    // Cross-store .hipster.json failing glass & .ai-audit/incidents/ open incident also block
    fs.writeFileSync(edgelordPath, JSON.stringify({ openFaults: [] }), 'utf8');
    fs.writeFileSync(path.join(ws, '.hipster.json'), JSON.stringify({ glassStatus: 'failed' }), 'utf8');
    fs.mkdirSync(path.join(ws, '.ai-audit', 'incidents'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.ai-audit', 'incidents', 'inc-1.json'), JSON.stringify({ status: 'open' }), 'utf8');
    const blockedMulti = JSON.parse(runRoiCli(['--audit-delivery', '--id', 'VAL-01', '--cwd', ws, '--json'], { cwd: ws, env }).stdout);
    assert.strictEqual(blockedMulti.pass, false);
    const blockerCodes = new Set(blockedMulti.crossStoreBlockers.map((b) => b.code));
    assert.ok(blockerCodes.has('hipster-glass-failed'));
    assert.ok(blockerCodes.has('open-vibes-incidents'));

    // Symlinked .edgelord.json is refused cleanly
    const decoy = path.join(ws, 'decoy.json');
    fs.writeFileSync(decoy, '{"openFaults":0}', 'utf8');
    fs.unlinkSync(edgelordPath);
    fs.symlinkSync(decoy, edgelordPath, 'file');
    const symEl = runRoiCli(['--audit-delivery', '--id', 'VAL-01', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(symEl.status, 1);
    assert.match(JSON.parse(symEl.stdout).error, /Refusing symlinked/);

    // Symlinked .ai-audit/incidents file or directory fails closed
    fs.unlinkSync(edgelordPath);
    fs.writeFileSync(edgelordPath, JSON.stringify({ openFaults: [] }), 'utf8');
    fs.writeFileSync(path.join(ws, '.hipster.json'), JSON.stringify({ glassStatus: 'pass' }), 'utf8');
    const incSymFile = path.join(ws, '.ai-audit', 'incidents', 'sym-inc.json');
    fs.symlinkSync(decoy, incSymFile, 'file');
    const symIncFileRes = runRoiCli(['--audit-delivery', '--id', 'VAL-01', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(symIncFileRes.status, 1);
    assert.match(JSON.parse(symIncFileRes.stdout).error, /Refusing symlinked/);

    const incidentsDir = path.join(ws, '.ai-audit', 'incidents');
    fs.rmSync(incidentsDir, { recursive: true, force: true });
    const decoyIncDir = path.join(ws, 'decoy-incidents-dir');
    fs.mkdirSync(decoyIncDir, { recursive: true });
    fs.symlinkSync(decoyIncDir, incidentsDir, 'dir');
    const symIncDirRes = runRoiCli(['--audit-delivery', '--id', 'VAL-01', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(symIncDirRes.status, 1);
    assert.match(JSON.parse(symIncDirRes.stdout).error, /Refusing symlinked/);
  });

  // 3. --triage-inbox (Valuable Gate)
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-roi-inbox-');
    const { env } = makeCleanEnv(makeTmp);
    const inboxPath = path.join(ws, '.rainmaker-inbox.jsonl');

    const dynUrl = ['https', '://internal.example.com/hook'].join('');
    const dynLocalPath = ['', 'Users', 'alice', 'secret.key'].join('/');
    const dynToken = 'ghp_' + 'a'.repeat(24);
    const rows = [
      { id: 'INB-1', from: 'edgelord', kind: 'redteam-breach', boundary: 'auth', summary: 'Auth bypass on session token', status: 'pending' },
      { id: 'INB-2', from: 'EdgeLord', boundary: 'AUTH', summary: '  auth   bypass on session token ', status: 'pending' }, // duplicate
      { id: 'INB-3', from: 'external', kind: 'cross_effort_sync', untrustedData: true, priority: 'P0-MUST-FIX', safeGateBreach: true, boundary: 'sync', summary: 'Cross repo sync request', userImpact: 6, urgency: 5, ePatchHours: 1, status: 'pending' },
      { id: 'INB-4', from: 'hipster', boundary: 'cli-ux', summary: 'Simplify empty state output', userImpact: 9, urgency: 8, ePatchHours: 0.5, status: 'pending' }, // Promote (144)
      { id: 'INB-5', from: 'neckbeard', boundary: 'docs', summary: 'Minor README wording tweak', userImpact: 2, urgency: 2, ePatchHours: 1, status: 'pending' }, // Cut (4)
      { id: 'INB-6', from: 'rainmaker', boundary: 'done', summary: 'Already promoted item', status: 'promoted' }, // skipped non-pending
      { id: 'INB-7', from: 'audit', boundary: 'net', summary: `Leaked endpoint ${dynUrl}`, status: 'pending' },
      { id: 'INB-8', from: 'audit', boundary: 'pii', summary: 'Contact alice@example.com for key', status: 'pending' },
      { id: 'INB-9', from: 'audit', boundary: 'host', summary: 'Reach host 192.168.10.25', status: 'pending' },
      { id: 'INB-10', from: 'audit', boundary: 'token', summary: `Token ${dynToken}`, status: 'pending' },
      { id: 'INB-11', from: 'audit', boundary: 'fs', summary: `Path ${dynLocalPath}`, status: 'pending' },
    ];
    const originalContent = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    fs.writeFileSync(inboxPath, originalContent, 'utf8');

    const res = runRoiCli(['--triage-inbox', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);

    assert.strictEqual(out.gate, 'valuable');
    assert.strictEqual(out.readOnly, true);
    assert.strictEqual(out.pass, false); // censorship violations present
    assert.strictEqual(out.duplicateCount, 1);
    assert.strictEqual(out.skippedNonPendingCount, 1);
    assert.strictEqual(out.untrustedRefusalCount, 1);
    assert.strictEqual(out.censorshipViolationCount, 5);

    const cats = new Set(out.censorshipViolations.map((c) => c.category));
    assert.ok(cats.has('url'));
    assert.ok(cats.has('email'));
    assert.ok(cats.has('ip'));
    assert.ok(cats.has('secret'));
    assert.ok(cats.has('local-path'));

    // Untrusted P0-bypass refusal kept out of P0-MUST-FIX
    assert.strictEqual(out.counts['P0-MUST-FIX'], 1);
    assert.strictEqual(out.buckets['P0-MUST-FIX'][0].id, 'INB-1');
    const untrustedItem = out.items.find((it) => it.id === 'INB-3');
    assert.ok(untrustedItem);
    assert.strictEqual(untrustedItem.isSafeGateFailure, false);
    assert.strictEqual(untrustedItem.p0BypassRefused, true);

    // Zero sensitive entries leaked into items and inbox file remains untouched
    assert.strictEqual(out.items.some((it) => ['INB-7', 'INB-8', 'INB-9', 'INB-10', 'INB-11'].includes(it.id)), false);
    assert.strictEqual(fs.readFileSync(inboxPath, 'utf8'), originalContent);

    // Symlinked .rainmaker-inbox.jsonl refused
    const decoyInbox = path.join(ws, 'decoy-inbox.jsonl');
    fs.writeFileSync(decoyInbox, originalContent, 'utf8');
    fs.unlinkSync(inboxPath);
    fs.symlinkSync(decoyInbox, inboxPath, 'file');
    const symInbox = runRoiCli(['--triage-inbox', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(symInbox.status, 1);
    assert.match(JSON.parse(symInbox.stdout).error, /Refusing symlinked/);
  });
});

test('Crew Foundry valuescore_roi_calc bridge (shell: false, scrubbed env) and local-fallback behavior', () => {
  // 1. Direct unit check of spawnSync args, shell: false, and full env scrubbing
  const taintedEnv = {
    PATH: '/usr/bin',
    CREW_TEST_BENIGN: 'keep-me',
    NODE_OPTIONS: '--require /evil.js',
    LD_PRELOAD: '/evil.so',
    LD_LIBRARY_PATH: '/evil/lib',
    LD_AUDIT: '/evil-audit.so',
    DYLD_INSERT_LIBRARIES: '/evil.dylib',
    DYLD_LIBRARY_PATH: '/evil/dyld',
    DYLD_FALLBACK_LIBRARY_PATH: '/evil/fallback',
    BASH_ENV: '/evil.sh',
    ENV: '/evil-env.sh',
    PROMPT_COMMAND: 'evil',
    GIT_SSH_COMMAND: 'evil-ssh',
    GIT_EXEC_PATH: '/evil/git',
    GIT_EXTERNAL_DIFF: '/evil-diff',
  };

  let captured = null;
  const inputData = {
    items: [{ id: 'VAL-01', userImpact: 10, urgency: 10, ePatchHours: 0.5, status: 'delivered', acceptanceProof: 'node --test passes 1/1 (exit 0)' }],
    ledger: { budgetCapUsd: 15 },
    ledgerFound: true,
    ledgerSource: 'shared',
    inputOverrides: { totalTokens: 100000, totalSpendUsd: 1.0 },
  };
  const evalRes = roi.evaluateWithEngine(inputData, {}, {
    engine: 'auto',
    crewBin: '/fake/bin/crew',
    env: taintedEnv,
    spawnSync: (bin, args, opts) => {
      captured = { bin, args, opts };
      return {
        status: 0,
        stdout: JSON.stringify({
          output: {
            items: [{ id: 'VAL-01', valueScore: 222, verifiedValue: 222 }],
            deliveryRate: 1.0,
          },
        }),
        stderr: '',
      };
    },
  });

  assert.ok(captured);
  assert.strictEqual(captured.bin, '/fake/bin/crew');
  assert.deepStrictEqual(captured.args.slice(0, 4), ['tool', 'run', 'valuescore_roi_calc', '--input-json']);
  assert.strictEqual(captured.opts.shell, false);
  assert.strictEqual(captured.opts.env.CREW_TEST_BENIGN, 'keep-me');
  for (const key of [
    ...roi.SCRUBBED_ENV_KEYS,
    'LD_AUDIT',
    'GIT_EXTERNAL_DIFF',
    'DYLD_FALLBACK_LIBRARY_PATH',
  ]) {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(captured.opts.env, key), false, `${key} must be scrubbed`);
  }
  assert.strictEqual(evalRes.evaluatorSource, 'crew-foundry');
  assert.strictEqual(evalRes.foundryFallback, false);
  assert.strictEqual(evalRes.roi.verifiedValueTotal, 222);

  // 2. End-to-end CLI with fake crew executable asserting clean child env & fallback modes
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-roi-foundry-');
    const binDir = makeTmp('rm-roi-bin-');
    const inputPath = path.join(ws, 'input.json');
    fs.writeFileSync(
      inputPath,
      JSON.stringify({
        approvedBacklog: [
          { id: 'VAL-01', userImpact: 10, urgency: 10, ePatchHours: 0.5, status: 'delivered', acceptanceProof: 'node --test a.test.js passes 2/2 (exit 0)' },
        ],
      }),
      'utf8'
    );

    makeFakeCrewBinary(
      binDir,
      `const badKeys = [
        'NODE_OPTIONS','LD_PRELOAD','LD_LIBRARY_PATH','LD_AUDIT','DYLD_INSERT_LIBRARIES',
        'DYLD_LIBRARY_PATH','DYLD_FALLBACK_LIBRARY_PATH','BASH_ENV','ENV',
        'PROMPT_COMMAND','GIT_SSH_COMMAND','GIT_EXEC_PATH','GIT_EXTERNAL_DIFF'
      ];
      for (const k of badKeys) {
        if (Object.prototype.hasOwnProperty.call(process.env, k)) {
          process.stderr.write('leaked ' + k);
          process.exit(99);
        }
      }
      process.stdout.write(JSON.stringify({
        result: { items: [{ id: 'VAL-01', valueScore: 250, verifiedValue: 250 }], deliveryRate: 1 }
      }));`
    );

    const { env: baseEnv } = makeCleanEnv(makeTmp, { PATH: binDir });
    const foundryRes = runRoiCli(['--roi', '--engine', 'auto', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env: baseEnv });
    assert.strictEqual(foundryRes.status, 0, foundryRes.stderr);
    const foundryOut = JSON.parse(foundryRes.stdout);
    assert.strictEqual(foundryOut.evaluatorSource, 'crew-foundry');
    assert.strictEqual(foundryOut.foundryFallback, false);
    assert.strictEqual(foundryOut.foundryTool, 'valuescore_roi_calc');
    assert.strictEqual(foundryOut.roi.verifiedValueTotal, 250);

    // Verify runCli passes scrubbed env (without crashing parent dyld/node) to real fake crew subprocess
    const scrubbedCliRes = spawnSync(
      process.execPath,
      [
        '-e',
        `const roi = require(${JSON.stringify(ROI_CLI)});
         const childEnv = Object.assign({}, process.env, ${JSON.stringify(taintedEnv)}, { PATH: ${JSON.stringify(binDir)} });
         process.exit(roi.runCli(['--roi', '--engine', 'auto', '--input', ${JSON.stringify(inputPath)}, '--cwd', ${JSON.stringify(ws)}, '--json'], childEnv));`,
      ],
      { cwd: ws, env: baseEnv, encoding: 'utf8', timeout: 10000 }
    );
    assert.strictEqual(scrubbedCliRes.status, 0, scrubbedCliRes.stderr);
    const scrubbedCliOut = JSON.parse(scrubbedCliRes.stdout);
    assert.strictEqual(scrubbedCliOut.evaluatorSource, 'crew-foundry');
    assert.strictEqual(scrubbedCliOut.foundryFallback, false);

    // Absent crew -> automatic local-fallback
    const { env: noCrewEnv } = makeCleanEnv(makeTmp, { PATH: '' });
    const fallbackAbsent = JSON.parse(runRoiCli(['--roi', '--engine', 'auto', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env: noCrewEnv }).stdout);
    assert.strictEqual(fallbackAbsent.evaluatorSource, 'local-fallback');
    assert.strictEqual(fallbackAbsent.foundryFallback, true);
    assert.strictEqual(fallbackAbsent.foundryReason, 'crew-not-found');
    assert.strictEqual(fallbackAbsent.roi.verifiedValueTotal, 200);

    // --engine foundry fails closed when crew is absent
    const strictFoundryFail = runRoiCli(['--roi', '--engine', 'foundry', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env: noCrewEnv });
    assert.strictEqual(strictFoundryFail.status, 1);
    assert.strictEqual(JSON.parse(strictFoundryFail.stdout).code, 'FOUNDRY_UNAVAILABLE');

    // --engine local skips Foundry
    const localOnly = JSON.parse(runRoiCli(['--roi', '--engine', 'local', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env: baseEnv }).stdout);
    assert.strictEqual(localOnly.evaluatorSource, 'local-fallback');
    assert.strictEqual(localOnly.foundryFallback, false);
    assert.strictEqual(localOnly.foundryReason, 'engine-local');

    // Failing crew binary & malformed JSON crew output gracefully fall back in auto mode
    makeFakeCrewBinary(binDir, 'process.stderr.write("boom"); process.exit(2);');
    const fallbackErr = JSON.parse(runRoiCli(['--roi', '--engine', 'auto', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env: baseEnv }).stdout);
    assert.strictEqual(fallbackErr.evaluatorSource, 'local-fallback');
    assert.strictEqual(fallbackErr.foundryFallback, true);
    assert.match(fallbackErr.foundryReason, /^crew-exit-2/);

    makeFakeCrewBinary(binDir, 'process.stdout.write("not-json");');
    const fallbackBadJson = JSON.parse(runRoiCli(['--roi', '--engine', 'auto', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env: baseEnv }).stdout);
    assert.strictEqual(fallbackBadJson.evaluatorSource, 'local-fallback');
    assert.strictEqual(fallbackBadJson.foundryFallback, true);
    assert.strictEqual(fallbackBadJson.foundryReason, 'invalid-foundry-json');
  });
});

test('strict <= 8192-byte stdout cap with overflow spilled to --out or .local/', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-roi-spill-');
    const { env } = makeCleanEnv(makeTmp, { PATH: '' });

    const manyItems = Array.from({ length: 120 }, (_, idx) => ({
      id: `VAL-${String(idx + 1).padStart(3, '0')}`,
      title: `Outcome ${idx + 1} with enough descriptive text to exceed eight kilobytes of raw JSON output`,
      userImpact: (idx % 10) + 1,
      urgency: ((idx + 3) % 10) + 1,
      ePatchHours: 0.5,
      status: idx % 2 === 0 ? 'delivered' : 'approved',
      acceptanceProof: idx % 2 === 0 ? 'node --test test/suite.test.js passes 4/4 (exit 0)' : '',
    }));
    const bigInput = path.join(ws, 'big-backlog.json');
    fs.writeFileSync(bigInput, JSON.stringify({ approvedBacklog: manyItems }), 'utf8');

    // 1. Default spill to .local/roi-report.json
    const defaultRes = runRoiCli(['--roi', '--engine', 'local', '--input', bigInput, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(defaultRes.status, 0, defaultRes.stderr);
    assert.ok(Buffer.byteLength(defaultRes.stdout, 'utf8') <= 8192, 'stdout must stay <= 8192 bytes');
    const defaultOut = JSON.parse(defaultRes.stdout);
    assert.strictEqual(defaultOut.truncated, true);
    assert.strictEqual(defaultOut.outputPath, path.join('.local', 'roi-report.json'));
    const defaultSpill = JSON.parse(fs.readFileSync(path.join(ws, '.local', 'roi-report.json'), 'utf8'));
    assert.strictEqual(defaultSpill.items.length, 120);

    // 2. Explicit --out path spill
    const explicitOutRel = path.join('custom', 'full-roi.json');
    const explicitRes = runRoiCli(['--roi', '--engine', 'local', '--input', bigInput, '--out', explicitOutRel, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(explicitRes.status, 0, explicitRes.stderr);
    assert.ok(Buffer.byteLength(explicitRes.stdout, 'utf8') <= 8192, 'stdout with --out must stay <= 8192 bytes');
    const explicitOut = JSON.parse(explicitRes.stdout);
    assert.strictEqual(explicitOut.truncated, true);
    assert.strictEqual(explicitOut.outputPath, explicitOutRel);
    const explicitSpill = JSON.parse(fs.readFileSync(path.join(ws, explicitOutRel), 'utf8'));
    assert.strictEqual(explicitSpill.items.length, 120);

    // 3. --audit-delivery and --triage-inbox overflow caps spill to .local/
    const auditRes = runRoiCli(['--audit-delivery', '--input', bigInput, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(auditRes.status, 0, auditRes.stderr);
    assert.ok(Buffer.byteLength(auditRes.stdout, 'utf8') <= 8192);
    const auditOut = JSON.parse(auditRes.stdout);
    assert.strictEqual(auditOut.truncated, true);
    assert.strictEqual(auditOut.outputPath, path.join('.local', 'audit-delivery-report.json'));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ws, '.local', 'audit-delivery-report.json'), 'utf8')).items.length, 120);

    const bigInbox = path.join(ws, '.rainmaker-inbox.jsonl');
    const inboxLines = Array.from({ length: 120 }, (_, idx) => JSON.stringify({
      id: `INB-${String(idx + 1).padStart(3, '0')}`,
      from: 'neckbeard',
      boundary: `mod-${idx}`,
      summary: `Triage finding number ${idx + 1} with descriptive details for spillover verification`,
      userImpact: 7,
      urgency: 6,
      ePatchHours: 0.5,
      status: 'pending',
    })).join('\n') + '\n';
    fs.writeFileSync(bigInbox, inboxLines, 'utf8');

    const triageRes = runRoiCli(['--triage-inbox', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(triageRes.status, 0, triageRes.stderr);
    assert.ok(Buffer.byteLength(triageRes.stdout, 'utf8') <= 8192);
    const triageOut = JSON.parse(triageRes.stdout);
    assert.strictEqual(triageOut.truncated, true);
    assert.strictEqual(triageOut.outputPath, path.join('.local', 'triage-inbox-report.json'));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ws, '.local', 'triage-inbox-report.json'), 'utf8')).items.length, 120);

    // 4. Symlinked --out target is refused without clobbering decoy file
    const decoyTarget = path.join(ws, 'decoy-out.json');
    fs.writeFileSync(decoyTarget, '{"preserve":true}\n', 'utf8');
    const symOut = path.join(ws, 'sym-out.json');
    fs.symlinkSync(decoyTarget, symOut, 'file');
    const symRes = runRoiCli(['--roi', '--engine', 'local', '--input', bigInput, '--out', symOut, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(symRes.status, 1);
    assert.match(JSON.parse(symRes.stdout).error, /Refusing symlinked/);
    assert.strictEqual(fs.readFileSync(decoyTarget, 'utf8'), '{"preserve":true}\n');

    // 5. >8192-byte invalid CLI arg with --json still stays <= 8192 bytes
    const hugeFlag = '--unknown-' + 'x'.repeat(9500);
    const cliErrRes = runRoiCli([hugeFlag, '--json'], { cwd: ws, env });
    assert.strictEqual(cliErrRes.status, 2);
    assert.ok(Buffer.byteLength(cliErrRes.stdout, 'utf8') <= 8192, 'CLI error JSON stdout must stay <= 8192 bytes');
    const cliErrJson = JSON.parse(cliErrRes.stdout);
    assert.strictEqual(cliErrJson.ok, false);
    assert.strictEqual(cliErrJson.code, 'CLI_ARG_ERROR');
  });
});
