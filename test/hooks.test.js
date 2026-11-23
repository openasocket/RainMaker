'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { check, findSecret, findVibesTamper } = require('../hooks/guard');
const { parseCommand } = require('../hooks/prompt');
const {
  computeValueScore,
  parseEPatchHours,
  checkRainmakerJson,
  checkCrewStoreJson,
  readLedger,
  writeLedger,
  appendInboxProposal,
  triageInbox,
  formatCrewContext,
  formatLedgerContext,
  formatTaskEnvelope,
  computeRoiSummary,
} = require('../hooks/ledger');

const HOOKS = path.join(__dirname, '..', 'hooks');
const AWS = 'AKIA' + 'Q3EGRT7XZ2LMN4PB';
const GH = 'ghp_' + 'a'.repeat(36);

function run(hook, input, env = {}) {
  const childEnv = { ...process.env, RAINMAKER_LEVEL: '' };
  Object.assign(childEnv, env);
  const r = spawnSync(process.execPath, [path.join(HOOKS, hook)], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout: 8000,
    env: childEnv,
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rm-test-'));
}

test('computeValueScore math and Safe-gate P0 Infinity override', () => {
  assert.strictEqual(
    computeValueScore({ userImpact: 9, urgency: 8, ePatchHours: 0.5, newBridges: 0, isSafeGateFailure: false }),
    144.0
  );
  assert.strictEqual(
    computeValueScore({ userImpact: 8, urgency: 6, ePatchHours: 1.0, newBridges: 2, isSafeGateFailure: false }),
    24.0
  );
  assert.strictEqual(
    computeValueScore({ userImpact: 2, urgency: 2, ePatchHours: 5.0, newBridges: 0, isSafeGateFailure: true }),
    Infinity
  );
  assert.strictEqual(parseEPatchHours('15m (12 LOC)'), 0.25);
  assert.strictEqual(parseEPatchHours('30m'), 0.5);
  assert.strictEqual(parseEPatchHours('2h'), 2.0);
});

test('PreToolUse guard blocks secrets, VIBES tampering, uncensored ledger writes, and unverified deliveries in paranoid/gatekeeper mode', () => {
  assert.strictEqual(findSecret(`const k = "${AWS}";`, 'full').kind, 'AWS access key');
  const secretReason = check('Write', { file_path: 'a.js', content: `t = "${GH}"` }, 'full');
  assert.match(secretReason, /GitHub token/);
  assert.ok(!secretReason.includes(GH));

  // VIBES protection
  assert.match(check('Write', { file_path: '.ai-audit/manifest.json', content: '{}' }, 'full'), /VIBES/);
  assert.match(check('Bash', { command: 'rm -rf .ai-audit/iocs.d/../manifest.json' }, 'full'), /VIBES/);
  assert.ok(findVibesTamper('Write', { file_path: '.ai-audit/annotations.jsonl' }));

  // Censorship on .rainmaker.json and .rainmaker-inbox.jsonl
  assert.match(
    check('Write', { file_path: '.rainmaker.json', content: '{"activeOutcome":"Call https://internal.corp/api"}' }, 'full'),
    /\.rainmaker\.json/
  );
  const absLocal = '/' + 'Users/alice/secret.js';
  assert.match(
    check('Write', { file_path: '.rainmaker-inbox.jsonl', content: `{"summary":"Fix ${absLocal}"}` }, 'full'),
    /crew store/
  );
  assert.strictEqual(
    check('Write', { file_path: '.rainmaker.json', content: '{"shared":true,"persona":"valentino","activeOutcome":"Cut 80% bloat"}' }, 'full'),
    null
  );

  // Delivery gate in paranoid or RAINMAKER_GATEKEEPER=1 mode
  const unverifiedDelivered = JSON.stringify({
    shared: true,
    approvedBacklog: [{ id: 'VAL-01', title: 'Ship feature', status: 'delivered', acceptanceProof: '' }],
  });
  assert.match(
    check('Write', { file_path: '.rainmaker.json', content: unverifiedDelivered }, 'paranoid'),
    /acceptanceProof/
  );
  assert.match(
    check('Write', { file_path: '.rainmaker.json', content: unverifiedDelivered }, 'full', { RAINMAKER_GATEKEEPER: '1' }),
    /acceptanceProof/
  );
  const verifiedDelivered = JSON.stringify({
    shared: true,
    approvedBacklog: [{ id: 'VAL-01', title: 'Ship feature', status: 'delivered', acceptanceProof: 'npm test 100% passing' }],
  });
  assert.strictEqual(
    check('Write', { file_path: '.rainmaker.json', content: verifiedDelivered }, 'paranoid'),
    null
  );

  // Worker role restriction
  assert.match(
    check('Write', { file_path: '.rainmaker.json', content: verifiedDelivered }, 'full', { RAINMAKER_ROLE: 'worker' }),
    /only Value Val/
  );
});

test('triageInbox drains .rainmaker-inbox.jsonl, deduplicates, promotes Safe-gate breaches to P0-MUST-FIX, and updates .rainmaker.json', () => {
  const dir = tmpDir();
  const cfgHome = tmpDir();
  const env = { ...process.env, RAINMAKER_STATE_DIR: tmpDir(), XDG_CONFIG_HOME: cfgHome };

  // Deposit proposals from NeckBeard, PropellerHead, Hipster, and EdgeLord (including a duplicate and a URL to censor)
  appendInboxProposal(dir, {
    id: 'nb-01',
    from: 'neckbeard',
    persona: 'Ashy Larry',
    kind: 'audit-finding',
    boundary: 'hooks/guard.js->proc',
    ePatch: '30m (15 LOC)',
    userImpact: 8,
    urgency: 7,
    summary: 'Harden subprocess timeout at https://secret.internal.corp/admin',
  });
  // Duplicate of nb-01
  appendInboxProposal(dir, {
    id: 'nb-01-dup',
    from: 'neckbeard',
    persona: 'Ashy Larry',
    kind: 'audit-finding',
    boundary: 'hooks/guard.js->proc',
    ePatch: '30m (15 LOC)',
    summary: 'Harden subprocess timeout at https://secret.internal.corp/admin',
  });
  // Safe-gate failure from EdgeLord -> must get ValueScore = Infinity & P0-MUST-FIX
  appendInboxProposal(dir, {
    id: 'el-01',
    from: 'edgelord',
    persona: 'Ruckus Ron',
    kind: 'redteam-breach',
    boundary: 'hooks/ledger.js->fs',
    ePatch: '2h (40 LOC)',
    userImpact: 5,
    urgency: 5,
    summary: 'Path-traversal escape on untrusted archive extraction',
  });
  // Low-urgency item -> should be deferred (< 40 ValueScore)
  appendInboxProposal(dir, {
    id: 'hp-01',
    from: 'hipster',
    persona: 'Slick Sammy',
    kind: 'ux-friction',
    boundary: 'pi-extension/index.js->cli-in',
    ePatch: '2h',
    userImpact: 3,
    urgency: 3,
    summary: 'Optional custom color theme picker for status strip',
  });

  const rawInbox = fs.readFileSync(path.join(dir, '.rainmaker-inbox.jsonl'), 'utf8');
  assert.ok(!rawInbox.includes('https://secret.internal.corp'), 'appendInboxProposal censors URLs');

  const res = triageInbox(dir, { persist: true, env });
  assert.strictEqual(res.ranked.length, 3, 'deduplicates identical (from, boundary, summary) proposals');
  assert.strictEqual(res.ranked[0].id, 'el-01', 'Safe-gate failure ranks #1');
  assert.strictEqual(res.ranked[0].valueScore, Infinity);
  assert.strictEqual(res.ranked[0].priority, 'P0-MUST-FIX');
  assert.strictEqual(res.ranked[1].id, 'nb-01');
  assert.strictEqual(res.ranked[1].valueScore, 112.0);
  assert.strictEqual(res.promoted.length, 2);
  assert.strictEqual(res.deferred.length, 1);
  assert.strictEqual(res.deferred[0].id, 'hp-01');

  const ledger = readLedger(dir, env);
  assert.strictEqual(ledger.approvedBacklog.length, 2);
  assert.strictEqual(ledger.approvedBacklog[0].id, 'el-01');
  assert.strictEqual(ledger.approvedBacklog[0].priority, 'P0-MUST-FIX');
});

test('interactive commands: level, persona valentino|valentina, outcome, cutline, share on|off, crew, and roi', () => {
  assert.strictEqual(parseCommand('/rainmaker'), 'on');
  assert.strictEqual(parseCommand('/val paranoid'), 'paranoid');
  assert.strictEqual(parseCommand('/rainmaker ultra'), 'paranoid');
  assert.strictEqual(parseCommand('stop rainmaker'), 'off');
  assert.deepStrictEqual(parseCommand('/rainmaker persona valentina'), { action: 'persona', value: 'valentina' });
  assert.deepStrictEqual(parseCommand('/valentina'), { action: 'persona', value: 'valentina' });
  assert.deepStrictEqual(parseCommand('/rainmaker-triage'), { action: 'triage' });
  assert.deepStrictEqual(parseCommand('/rainmaker-roi'), { action: 'roi' });

  const dir = tmpDir();
  const cfgHome = tmpDir();
  const env = { ...process.env, RAINMAKER_STATE_DIR: tmpDir(), XDG_CONFIG_HOME: cfgHome };
  fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });

  // Switch persona to Valentina
  const pOut = run('prompt.js', { session_id: 'S1', cwd: dir, prompt: '/val persona valentina' }, env);
  assert.match(pOut.hookSpecificOutput.additionalContext, /Value-Based Valentina/);
  assert.strictEqual(readLedger(dir, env).persona, 'valentina');

  // Set outcome & cutline
  run('prompt.js', { session_id: 'S1', cwd: dir, prompt: '/rainmaker outcome Ship 1-click inbox triage with ValueScore' }, env);
  run('prompt.js', { session_id: 'S1', cwd: dir, prompt: '/rainmaker cutline No external SaaS; No extra npm dependencies' }, env);
  const cfg = readLedger(dir, env);
  assert.strictEqual(cfg.activeOutcome, 'Ship 1-click inbox triage with ValueScore');
  assert.deepStrictEqual(cfg.cutline, ['No external SaaS', 'No extra npm dependencies']);

  // SessionStart & SubagentStart inject active persona, outcome, and cutline
  const startCtx = run('session-start.js', { session_id: 'S1', source: 'startup', cwd: dir }, env).hookSpecificOutput.additionalContext;
  assert.match(startCtx, /RAINMAKER MODE ACTIVE \(Value-Based Valentina \(Value Val\)\), level: full/);
  assert.match(startCtx, /Active Outcome: Ship 1-click inbox triage with ValueScore/);
  assert.match(startCtx, /Cutline \[Do NOT Build\]: No external SaaS \| No extra npm dependencies/);

  const subCtx = run('subagent-start.js', { session_id: 'S1', cwd: dir }, env).hookSpecificOutput.additionalContext;
  assert.match(subCtx, /Cutline \[Do NOT Build\]: No external SaaS/);

  // Toggle git sharing OFF and back ON
  const offOut = run('prompt.js', { session_id: 'S1', cwd: dir, prompt: '/rainmaker share off' }, env);
  assert.match(offOut.hookSpecificOutput.additionalContext, /sharing disabled/i);
  assert.strictEqual(fs.existsSync(path.join(dir, '.rainmaker.json')), false);
  assert.ok(fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8').includes('.rainmaker.json'));
  assert.strictEqual(readLedger(dir, env).shared, false);

  const onOut = run('prompt.js', { session_id: 'S1', cwd: dir, prompt: '/rainmaker share on' }, env);
  assert.match(onOut.hookSpecificOutput.additionalContext, /sharing enabled/i);
  assert.strictEqual(fs.existsSync(path.join(dir, '.rainmaker.json')), true);
});

test('5-Character Crew interop, [RAINMAKER-TASK] wire envelope, and VIBES ROI aggregation', () => {
  const dir = tmpDir();
  const cfgHome = tmpDir();
  const env = { ...process.env, RAINMAKER_STATE_DIR: tmpDir(), XDG_CONFIG_HOME: cfgHome };

  fs.writeFileSync(path.join(dir, '.neckbeard.json'), JSON.stringify({
    shared: true,
    load: '500 rps, p95 < 40ms',
    architecture: { moduleCount: 4, bridgeCount: 3 },
  }));
  fs.writeFileSync(path.join(dir, '.propellerhead.json'), JSON.stringify({
    shared: true,
    persona: 'danny',
    activeInvariant: 'Double-escape inline script newlines',
  }));
  fs.writeFileSync(path.join(dir, '.hipster.json'), JSON.stringify({
    shared: true,
    persona: 'sammy',
    glassStatus: 'verified-live-dom',
  }));
  fs.writeFileSync(path.join(dir, '.edgelord.json'), JSON.stringify({
    shared: true,
    persona: 'ron',
    openBreaches: 0,
  }));

  const crewCtx = formatCrewContext(dir);
  assert.match(crewCtx, /Crew Peers \[active\]/);
  assert.match(crewCtx, /NeckBeard\(Larry\): load=500 rps, p95 < 40ms \(3 bridges\)/);
  assert.match(crewCtx, /PropellerHead\(Danny\): Double-escape inline script newlines/);
  assert.match(crewCtx, /Hipster\(Sammy\): verified-live-dom/);
  assert.match(crewCtx, /EdgeLord\(Ronnie\): 0 open breach\(es\)/);

  const envelope = formatTaskEnvelope({
    id: 'VAL-01',
    priority: 'P0',
    budgetUsd: 2.0,
    assignedTo: ['propellerhead', 'neckbeard', 'hipster', 'edgelord'],
    outcome: 'Quantify module architecture and inter-module data flows',
    cutline: ['No external AST dependencies', 'No network calls'],
    acceptanceProof: 'npm test passing + live dashboard.html vm.Script check',
  });
  assert.match(envelope, /^\[RAINMAKER-TASK id=VAL-01 priority=P0 budget=\$2\.00 assign=propellerhead,neckbeard,hipster,edgelord\]/);
  assert.match(envelope, /Value targeted: Quantify module architecture/);
  assert.match(envelope, /Scope cut: No external AST dependencies; No network calls/);
  assert.match(envelope, /Acceptance proof: npm test passing/);

  // VIBES ROI test
  fs.mkdirSync(path.join(dir, '.ai-audit'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.ai-audit', 'annotations.jsonl'),
    [
      JSON.stringify({ session_id: 's1', tokens_total: 12000, cost_usd: 0.45, lines_added: 120, lines_removed: 30, verified: true }),
      JSON.stringify({ session_id: 's2', tokens_total: 8000, cost_usd: 0.35, lines_added: 40, lines_removed: 10, verified: true }),
    ].join('\n') + '\n'
  );
  writeLedger(dir, {
    budgetCapUsd: 10.0,
    approvedBacklog: [
      { id: 'VAL-01', title: 'Outcome 1', status: 'delivered', acceptanceProof: 'npm test' },
      { id: 'VAL-02', title: 'Outcome 2', status: 'approved', acceptanceProof: 'npm test' },
    ],
  }, env);
  const roi = computeRoiSummary(dir, env);
  assert.strictEqual(roi.totalSpendUsd, 0.8);
  assert.strictEqual(roi.withinBudget, true);
  assert.strictEqual(roi.deliveredCount, 1);
  assert.strictEqual(roi.costPerOutcomeUsd, 0.8);
  assert.strictEqual(roi.linesAdded, 160);
});

test('Pi/Oh My Pi extension, OpenCode/Kilo adapter, and multi-harness installer dry-run', async () => {
  const piMod = await import('../pi-extension/index.js');
  assert.strictEqual(typeof piMod.default, 'function');
  assert.deepStrictEqual(piMod.parseRainmakerCommand('paranoid'), { type: 'set-level', level: 'paranoid' });
  assert.deepStrictEqual(piMod.parseRainmakerCommand('persona valentina'), { type: 'persona', value: 'valentina' });
  assert.deepStrictEqual(piMod.parseRainmakerCommand('triage'), { type: 'triage' });

  const commands = {};
  const listeners = {};
  let statusVal;
  piMod.default({
    registerCommand(name, spec) { commands[name] = spec; },
    on(evt, fn) { listeners[evt] = fn; },
    appendEntry() {},
    sendUserMessage() {},
  });
  assert.ok(commands.rainmaker && commands.val && commands['rainmaker-market'] && commands['rainmaker-triage'] && commands['rainmaker-roi']);
  await listeners.agent_start({}, {
    ui: {
      theme: { fg: (_c, t) => t },
      setStatus(_k, v) { statusVal = v; },
    },
  });
  assert.match(statusVal, /rainmaker\(valentina\):/);

  const ocMod = await import('../.opencode/plugins/rainmaker.mjs');
  assert.strictEqual(ocMod.default.id, 'rainmaker');
  const v1 = await ocMod.default.server();
  const sysOut = { system: [] };
  await v1['experimental.chat.system.transform']({}, sysOut);
  assert.ok(sysOut.system.length === 1 && sysOut.system[0].includes('RAINMAKER MODE ACTIVE'));

  const installer = require('../scripts/install-all');
  const fakeHome = tmpDir();
  fs.mkdirSync(path.join(fakeHome, '.claude', 'plugins'), { recursive: true });
  const dryReport = installer.syncAllHarnesses({
    dryRun: true,
    env: { HOME: fakeHome, USERPROFILE: fakeHome, PATH: '' },
  });
  assert.strictEqual(dryReport.dryRun, true);
  assert.ok(Array.isArray(dryReport.results) && dryReport.results.length >= 7);
  assert.match(installer.formatSyncReport(dryReport), /RainMaker Multi-Harness Installer & Updater/);
});
