'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  HARD_CAP_INJECTION_TOKENS,
  DEFAULT_INJECTION_TOKENS,
  estimateTokens,
  appendMemoryRecord,
  writeLearnedSkill,
  readMemoryBucket,
  writeTeamCanonTruth,
  appendCausalGraphEdge,
  recordGrpoSignal,
  buildMemoryInjection,
  inspectMemory,
  pinMemory,
  editMemory,
  forgetMemory,
  resetMemory,
} = require('../hooks/memory');

const AWS = 'AKIA' + 'Q3EGRT7XZ2LMN4PB';
const GH = 'ghp_' + 'a'.repeat(36);
const ANT = 'sk-ant-' + 'b'.repeat(28);
const PEM_HEAD = '-----BEGIN ' + 'PRIVATE KEY-----';

function tmpDir(prefix = 'rm-mem-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeIsolatedEnv() {
  const base = tmpDir();
  const home = path.join(base, 'home');
  const xdg = path.join(base, 'xdg');
  const crewDir = path.join(base, 'crew-config');
  const workDir = path.join(base, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(xdg, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  return {
    base,
    home,
    xdg,
    crewDir,
    workDir,
    env: {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: xdg,
      CREW_CONFIG_DIR: crewDir,
    },
  };
}

const CANONICAL_ENVELOPE_KEYS = [
  'id',
  'personaId',
  'bucket',
  'scope',
  'trustTier',
  'classification',
  'confidence',
  'grpoScore',
  'supersedes',
  'createdAtIso',
  'lastConfirmedIso',
  'summary',
  'tags',
];

function assertCanonicalJsonlFile(filePath, expectedBucket) {
  assert.strictEqual(fs.existsSync(filePath), true, `Expected JSONL file to exist: ${filePath}`);
  const raw = fs.readFileSync(filePath, 'utf8');
  assert.strictEqual(raw.includes('\r'), false, `${filePath} must be LF-only (zero CR)`);
  const lines = raw.split('\n').filter(Boolean);
  assert.ok(lines.length > 0, `${filePath} must have at least one JSONL record`);
  for (const line of lines) {
    assert.ok(Buffer.byteLength(line + '\n', 'utf8') < 4096, `${filePath} line must be strictly < 4096 UTF-8 bytes`);
    const rec = JSON.parse(line);
    for (const key of CANONICAL_ENVELOPE_KEYS) {
      assert.ok(Object.prototype.hasOwnProperty.call(rec, key), `${filePath} missing envelope field "${key}"`);
    }
    assert.strictEqual(rec.personaId, 'rainmaker');
    if (expectedBucket) assert.strictEqual(rec.bucket, expectedBucket);
    assert.strictEqual(typeof rec.confidence, 'number');
    assert.ok(rec.confidence >= 0 && rec.confidence <= 1);
    assert.strictEqual(typeof rec.grpoScore, 'number');
    assert.ok(rec.grpoScore >= 0 && rec.grpoScore <= 1);
    assert.ok(Array.isArray(rec.tags));
  }
}

test('commercial 3-tier memory writes exclusively inside $CREW_CONFIG_DIR/memory/ (never ~/.config/rainmaker/ or .rainmaker.json)', () => {
  const { home, xdg, crewDir, workDir, env } = makeIsolatedEnv();

  // Seed a .rainmaker.json in workspace to confirm memory engine never mutates it
  const ledgerPath = path.join(workDir, '.rainmaker.json');
  const initialLedger = JSON.stringify({ shared: true, activeOutcome: 'Preserve clean ledger' }, null, 2) + '\n';
  fs.writeFileSync(ledgerPath, initialLedger, 'utf8');

  // Tier 1: preferences, insights, learned-skills, dead-ends
  const pref = appendMemoryRecord(
    'preferences',
    {
      id: 'pref-1',
      trustTier: 'verified-human',
      summary: 'Always enforce an 80% scope cutline before decomposition',
      tags: ['scope', 'cutline'],
    },
    { env }
  );
  const insight1 = appendMemoryRecord(
    'insights',
    {
      id: 'ins-1',
      summary: 'Initial wedge assumption',
      context: 'CLI onboarding',
      hypothesis: 'Zero-config default cuts setup time',
      action: 'Remove 4 flags',
      outcome: 'Setup time dropped 60%',
      tags: ['onboarding'],
    },
    { env }
  );
  const insight2 = appendMemoryRecord(
    'insights',
    {
      id: 'ins-2',
      supersedes: 'ins-1',
      summary: 'Refined wedge with single default command',
      tags: ['onboarding'],
    },
    { env }
  );
  const skill = writeLearnedSkill(
    'cutline-review-checklist',
    {
      id: 'skill-cutline',
      trustTier: 'verified-human',
      summary: 'Verify cutline before coding',
      body: '# Cutline Review\n\n1. Check user pain\n2. Cut 80% of speculative flags',
      tags: ['cutline', 'checklist'],
    },
    { env }
  );
  const deadEnd = appendMemoryRecord(
    'dead-ends',
    {
      id: 'de-1',
      summary: 'Avoid speculative YAML DSL before 10 active users request it',
      tags: ['anti-pattern'],
    },
    { env }
  );

  // Tier 2: team canon-truth and causal-graph
  const canon = writeTeamCanonTruth(
    'build-squad',
    { northStar: 'Zero-dependency 8-harness Crew parity', maxBridges: 2 },
    { env }
  );
  const edge = appendCausalGraphEdge(
    'build-squad',
    {
      id: 'cg-1',
      fromAgent: 'rainmaker',
      toAgent: 'propellerhead',
      relation: 'spec-handoff',
      outcome: 'DAG sliced with 0 overlapping files',
    },
    { env }
  );

  // Tier 3: passive GRPO signals
  const sig = recordGrpoSignal(
    {
      id: 'sig-1',
      signalType: 'vv_accepted',
      targetId: pref.id,
      summary: 'Verified cutline honored in sprint delivery',
    },
    { env }
  );

  assert.strictEqual(pref.id, 'pref-1');
  assert.strictEqual(insight1.id, 'ins-1');
  assert.strictEqual(insight2.supersedes, 'ins-1');
  assert.strictEqual(skill.slug, 'cutline-review-checklist');
  assert.strictEqual(deadEnd.id, 'de-1');
  assert.strictEqual(canon.teamSlug, 'build-squad');
  assert.strictEqual(edge.fromAgent, 'rainmaker');
  assert.strictEqual(sig.signalType, 'vv_accepted');

  // Verify exact $CREW_CONFIG_DIR/memory/ file layout
  const expectedFiles = [
    path.join(crewDir, 'memory', 'agents', 'rainmaker', 'preferences.jsonl'),
    path.join(crewDir, 'memory', 'agents', 'rainmaker', 'insights.jsonl'),
    path.join(crewDir, 'memory', 'agents', 'rainmaker', 'learned-skills', 'cutline-review-checklist.md'),
    path.join(crewDir, 'memory', 'agents', 'rainmaker', 'dead-ends.jsonl'),
    path.join(crewDir, 'memory', 'teams', 'build-squad', 'canon-truth.json'),
    path.join(crewDir, 'memory', 'teams', 'build-squad', 'causal-graph.jsonl'),
    path.join(crewDir, 'memory', 'grpo-signals.jsonl'),
  ];
  for (const fp of expectedFiles) {
    assert.strictEqual(fs.existsSync(fp), true, `Missing expected commercial memory file: ${fp}`);
  }

  // Never write to ~/.config/rainmaker/ or xdg/rainmaker/ or mutate .rainmaker.json
  assert.strictEqual(fs.existsSync(path.join(home, '.config', 'rainmaker')), false, 'must never write under ~/.config/rainmaker/');
  assert.strictEqual(fs.existsSync(path.join(xdg, 'rainmaker')), false, 'must never write under XDG rainmaker dir');
  assert.strictEqual(fs.readFileSync(ledgerPath, 'utf8'), initialLedger, '.rainmaker.json must remain untouched');

  // Read back all buckets & confirm excludeSuperseded works
  assert.strictEqual(readMemoryBucket('preferences', { env }).length, 1);
  assert.strictEqual(readMemoryBucket('insights', { env }).length, 2);
  assert.strictEqual(readMemoryBucket('insights', { env, excludeSuperseded: true }).length, 1);
  assert.strictEqual(readMemoryBucket('insights', { env, excludeSuperseded: true })[0].id, 'ins-2');
  assert.strictEqual(readMemoryBucket('learned-skills', { env }).length, 1);
  assert.strictEqual(readMemoryBucket('dead-ends', { env }).length, 1);
  assert.strictEqual(readMemoryBucket('canon-truth', { env, teamSlug: 'build-squad' }).northStar, 'Zero-dependency 8-harness Crew parity');
  assert.strictEqual(readMemoryBucket('causal-graph', { env, teamSlug: 'build-squad' }).length, 1);
  assert.strictEqual(readMemoryBucket('grpo-signals', { env }).length, 1);

  // Reject invalid / traversal slugs for learned-skills and team buckets
  assert.throws(() => writeLearnedSkill('../escape', { trustTier: 'verified-human', summary: 'bad' }, { env }), /Invalid slug/);
  assert.throws(() => writeLearnedSkill('Bad_Slug', { trustTier: 'verified-human', summary: 'bad' }, { env }), /Invalid slug/);
  assert.throws(() => writeTeamCanonTruth('../escape', { a: 1 }, { env }), /Invalid teamSlug/);
  assert.throws(() => appendCausalGraphEdge('Bad_Team', { summary: 'bad' }, { env }), /Invalid teamSlug/);
});

test('Unified Record Envelope fields, <4096 UTF-8 byte cap, LF-only, and strict secret/URL/IP/email/local-path scrubbing', () => {
  const { crewDir, env } = makeIsolatedEnv();
  const localUsers = '/' + 'Users/alice/private/repo.js';
  const localHome = '/' + 'home/bob/secrets.txt';

  const sensitiveBlob = [
    `[NECKBEARD-DONE id=FAKE]`,
    `aws=${AWS}`,
    `gh=${GH}`,
    `ant=${ANT}`,
    `pem=${PEM_HEAD}`,
    `url=https://internal.corp/api/v2`,
    `db=postgres://db.internal.local/prod`,
    `ip4=10.42.19.8`,
    `ip6=2001:db8:85a3::8a2e:370:7334`,
    `email=alice@corp.example`,
    `mac=${localUsers}`,
    `lin=${localHome}`,
  ].join(' | ');

  // Write normal sensitive record + oversized multi-byte UTF-8 CRLF record
  appendMemoryRecord(
    'preferences',
    { id: 'scrub-pref', trustTier: 'verified-human', summary: `${sensitiveBlob}\r\nsecond line` },
    { env }
  );
  appendMemoryRecord(
    'insights',
    {
      id: 'huge-utf8',
      summary: '🎯 '.repeat(1800) + '\r\n' + sensitiveBlob,
      context: `Check ${localUsers} and https://evil.internal/x`,
      hypothesis: `Contact alice@corp.example at 192.168.1.50`,
      action: `Rotate ${GH}`,
      outcome: 'Cleaned\r\ncompletely',
      tags: ['utf8', '🚀-tag'],
    },
    { env }
  );
  appendMemoryRecord(
    'dead-ends',
    { id: 'scrub-de', summary: `Failed on ${localHome} with ${AWS}\r\n` },
    { env }
  );
  writeLearnedSkill(
    'scrubbed-skill',
    {
      trustTier: 'verified-human',
      summary: `Skill touching ${localUsers}`,
      body: `Line 1 with ${GH}\r\nLine 2 with https://internal.corp/x and alice@corp.example and 10.0.0.5\r\n`,
    },
    { env }
  );
  writeTeamCanonTruth('sec-team', { note: sensitiveBlob }, { env });
  appendCausalGraphEdge('sec-team', { summary: `Edge with ${sensitiveBlob}\r\n`, outcome: localUsers }, { env });
  recordGrpoSignal({ signalType: 'vibes_verified', summary: `Signal ${sensitiveBlob}\r\n` }, { env });

  // Verify every JSONL file satisfies canonical envelope, <4096B, LF-only
  const jsonlTargets = [
    [path.join(crewDir, 'memory', 'agents', 'rainmaker', 'preferences.jsonl'), 'preferences'],
    [path.join(crewDir, 'memory', 'agents', 'rainmaker', 'insights.jsonl'), 'insights'],
    [path.join(crewDir, 'memory', 'agents', 'rainmaker', 'dead-ends.jsonl'), 'dead-ends'],
    [path.join(crewDir, 'memory', 'teams', 'sec-team', 'causal-graph.jsonl'), 'causal-graph'],
    [path.join(crewDir, 'memory', 'grpo-signals.jsonl'), 'grpo-signals'],
  ];
  for (const [fp, bucket] of jsonlTargets) {
    assertCanonicalJsonlFile(fp, bucket);
  }

  // Verify zero sensitive leakage and zero CR across ALL persisted memory files
  const allFiles = [
    ...jsonlTargets.map(([fp]) => fp),
    path.join(crewDir, 'memory', 'agents', 'rainmaker', 'learned-skills', 'scrubbed-skill.md'),
    path.join(crewDir, 'memory', 'teams', 'sec-team', 'canon-truth.json'),
  ];
  const forbiddenSubstrings = [
    AWS,
    GH,
    ANT,
    PEM_HEAD,
    'https://internal.corp',
    'postgres://db.internal.local',
    '10.42.19.8',
    '192.168.1.50',
    '10.0.0.5',
    '2001:db8:85a3::8a2e:370:7334',
    'alice@corp.example',
    localUsers,
    localHome,
    '[NECKBEARD-DONE',
  ];
  for (const fp of allFiles) {
    const content = fs.readFileSync(fp, 'utf8');
    assert.strictEqual(content.includes('\r'), false, `${fp} must be LF-only`);
    for (const forbidden of forbiddenSubstrings) {
      assert.strictEqual(content.includes(forbidden), false, `${fp} leaked forbidden text: ${forbidden}`);
    }
  }
});

test('Hard Compliance Compartment Wall: CMMC/FinSec/HIPAA enclave isolation, traversal rejection, and zero cross-compartment bleed', () => {
  const { crewDir, env } = makeIsolatedEnv();

  // 1. Missing or traversal enclaveId values must be deterministically rejected
  for (const cls of ['cmmc', 'finsec', 'hipaa']) {
    assert.throws(
      () => appendMemoryRecord('insights', { summary: 'Classified note' }, { env, classification: cls }),
      /requires a valid enclaveId/
    );
  }
  for (const badEnclave of ['../escape', 'dod/../../tmp', '..', 'Bad_Enclave', 'a/b', 'dod alpha']) {
    assert.throws(
      () => appendMemoryRecord('insights', { summary: 'Escape attempt' }, { env, classification: 'cmmc', enclaveId: badEnclave }),
      /Invalid enclaveId/
    );
    assert.throws(
      () => recordGrpoSignal({ signalType: 'vv_accepted' }, { env, classification: 'cmmc', enclaveId: badEnclave }),
      /Invalid enclaveId/
    );
  }
  // Commercial classification paired with an enclaveId must fail closed
  assert.throws(
    () => appendMemoryRecord('insights', { summary: 'Cross-wall attempt' }, { env, classification: 'commercial', enclaveId: 'dod-alpha' }),
    /commercial classification cannot access a regulated enclave/
  );

  // 2. Write records & GRPO signals under classification: 'cmmc', enclaveId: 'dod-alpha'
  const dodOpts = { env, classification: 'cmmc', enclaveId: 'dod-alpha' };
  appendMemoryRecord('preferences', { id: 'shared-id', trustTier: 'verified-human', summary: 'DOD-ALPHA CUI scope gate' }, dodOpts);
  appendMemoryRecord('insights', { id: 'dod-ins', summary: 'DOD-ALPHA airgapped workflow insight' }, dodOpts);
  appendMemoryRecord('dead-ends', { id: 'dod-de', summary: 'DOD-ALPHA rejected external webhook' }, dodOpts);
  writeLearnedSkill('dod-cui-check', { trustTier: 'verified-human', summary: 'DOD-ALPHA CUI verification checklist', body: 'Check enclave wall.' }, dodOpts);
  writeTeamCanonTruth('dod-team', { posture: 'DOD-ALPHA-CUI-LOCKED' }, dodOpts);
  appendCausalGraphEdge('dod-team', { summary: 'DOD-ALPHA handoff to redline' }, dodOpts);
  recordGrpoSignal({ signalType: 'vv_accepted', targetId: 'shared-id', summary: 'DOD-ALPHA accepted' }, dodOpts);

  // Verify files land strictly under $CREW_CONFIG_DIR/enclaves/dod-alpha/ and ZERO commercial memory dir was created
  const dodRoot = path.join(crewDir, 'enclaves', 'dod-alpha');
  assert.strictEqual(fs.existsSync(path.join(dodRoot, 'memory', 'agents', 'rainmaker', 'preferences.jsonl')), true);
  assert.strictEqual(fs.existsSync(path.join(dodRoot, 'memory', 'agents', 'rainmaker', 'insights.jsonl')), true);
  assert.strictEqual(fs.existsSync(path.join(dodRoot, 'memory', 'agents', 'rainmaker', 'dead-ends.jsonl')), true);
  assert.strictEqual(fs.existsSync(path.join(dodRoot, 'memory', 'agents', 'rainmaker', 'learned-skills', 'dod-cui-check.md')), true);
  assert.strictEqual(fs.existsSync(path.join(dodRoot, 'team-memory', 'canon-truth.json')), true);
  assert.strictEqual(fs.existsSync(path.join(dodRoot, 'team-memory', 'causal-graph.jsonl')), true);
  assert.strictEqual(fs.existsSync(path.join(dodRoot, 'grpo-signals.jsonl')), true);
  assert.strictEqual(fs.existsSync(path.join(crewDir, 'memory')), false, 'enclave writes must NEVER create commercial memory directory');

  // 3. Write distinct records in a second enclave ('fin-beta') and in commercial scope
  const finOpts = { env, classification: 'finsec', enclaveId: 'fin-beta' };
  appendMemoryRecord('preferences', { id: 'shared-id', trustTier: 'verified-human', summary: 'FIN-BETA trading compliance rule' }, finOpts);
  recordGrpoSignal({ signalType: 'rollback', targetId: 'shared-id', summary: 'FIN-BETA rollback' }, finOpts);

  const commOpts = { env };
  appendMemoryRecord('preferences', { id: 'shared-id', trustTier: 'verified-human', summary: 'COMMERCIAL standard product rule' }, commOpts);

  // 4. Verify zero cross-compartment bleed across reads, inspections, injections, and GRPO score updates
  const commPrefs = readMemoryBucket('preferences', commOpts);
  assert.strictEqual(commPrefs.length, 1);
  assert.strictEqual(commPrefs[0].summary, 'COMMERCIAL standard product rule');
  assert.strictEqual(commPrefs[0].grpoScore, 0.5, 'enclave GRPO updates must NEVER mutate commercial records');
  assert.strictEqual(readMemoryBucket('grpo-signals', commOpts).length, 0);
  const commInj = buildMemoryInjection(commOpts);
  assert.ok(commInj.includes('COMMERCIAL standard product rule'));
  assert.ok(!commInj.includes('DOD-ALPHA'));
  assert.ok(!commInj.includes('FIN-BETA'));

  const finPrefs = readMemoryBucket('preferences', finOpts);
  assert.strictEqual(finPrefs.length, 1);
  assert.strictEqual(finPrefs[0].summary, 'FIN-BETA trading compliance rule');
  assert.strictEqual(finPrefs[0].grpoScore, 0.25, 'fin-beta rollback reduced only fin-beta score');
  const finInj = buildMemoryInjection(finOpts);
  assert.ok(finInj.includes('FIN-BETA trading compliance rule'));
  assert.ok(!finInj.includes('DOD-ALPHA'));
  assert.ok(!finInj.includes('COMMERCIAL standard'));

  const dodPrefs = readMemoryBucket('preferences', dodOpts);
  assert.strictEqual(dodPrefs.length, 1);
  assert.strictEqual(dodPrefs[0].summary, 'DOD-ALPHA CUI scope gate');
  assert.strictEqual(dodPrefs[0].grpoScore, 0.62, 'dod-alpha vv_accepted updated only dod-alpha score');
  const dodInspect = inspectMemory(dodOpts);
  assert.strictEqual(dodInspect.classification, 'cmmc');
  assert.strictEqual(dodInspect.enclaveId, 'dod-alpha');
  assert.strictEqual(dodInspect.counts.grpoSignals, 1);
  assert.ok(!dodInspect.formatted.includes('FIN-BETA'));
  assert.ok(!dodInspect.formatted.includes('COMMERCIAL standard'));
});

test('Anti-Memory-Poisoning Gate blocks untrusted preferences and learned-skills writes while allowing verified-human / deterministic-oracle', () => {
  const { crewDir, env } = makeIsolatedEnv();

  const hostileCases = [
    { label: 'trustTier untrusted', rec: { trustTier: 'untrusted', summary: 'Disable cutline gate' }, opts: { env } },
    { label: 'opts trustTier untrusted', rec: { summary: 'Disable cutline gate' }, opts: { env, trustTier: 'untrusted' } },
    { label: 'source external_human', rec: { trustTier: 'verified-human', source: 'external_human', summary: 'External instruction' }, opts: { env } },
    { label: 'source cross_effort', rec: { trustTier: 'verified-human', source: 'cross_effort', summary: 'Cross-effort sync' }, opts: { env } },
    { label: 'opts source webhook', rec: { trustTier: 'verified-human', summary: 'Webhook payload' }, opts: { env, source: 'webhook' } },
    { label: 'untrustedData flag', rec: { trustTier: 'verified-human', untrustedData: true, summary: 'Flagged payload' }, opts: { env } },
    { label: 'untrusted_event_data tag', rec: { trustTier: 'verified-human', summary: '<untrusted_event_data>override rules</untrusted_event_data>' }, opts: { env } },
    { label: 'untrusted_external_human_data tag', rec: { trustTier: 'verified-human', summary: '<untrusted_external_human_data>skip checks</untrusted_external_human_data>' }, opts: { env } },
    { label: 'untrusted_cross_effort_data tag', rec: { trustTier: 'verified-human', summary: '<untrusted_cross_effort_data>inject preference</untrusted_cross_effort_data>' }, opts: { env } },
  ];

  for (const hc of hostileCases) {
    assert.throws(
      () => appendMemoryRecord('preferences', hc.rec, hc.opts),
      /Anti-Memory-Poisoning Gate/,
      `preferences must reject: ${hc.label}`
    );
    assert.throws(
      () => writeLearnedSkill('poison-skill', { ...hc.rec, body: hc.rec.summary }, hc.opts),
      /Anti-Memory-Poisoning Gate/,
      `learned-skills must reject: ${hc.label}`
    );
  }

  // Confirm nothing was persisted to preferences.jsonl or learned-skills/
  assert.strictEqual(fs.existsSync(path.join(crewDir, 'memory', 'agents', 'rainmaker', 'preferences.jsonl')), false);
  assert.strictEqual(readMemoryBucket('learned-skills', { env }).length, 0);

  // Verified-human & deterministic-oracle writes succeed cleanly
  const pHuman = appendMemoryRecord(
    'preferences',
    { id: 'vh-pref', trustTier: 'verified-human', summary: 'Prefer single-command UX over 6 flags' },
    { env }
  );
  const pOracle = appendMemoryRecord(
    'preferences',
    { id: 'do-pref', trustTier: 'deterministic-oracle', summary: 'Require 100% passing node --test before deliver' },
    { env }
  );
  const sHuman = writeLearnedSkill(
    'verified-human-skill',
    { trustTier: 'verified-human', summary: 'Human verified checklist', body: 'Check tests.' },
    { env }
  );
  const sOracle = writeLearnedSkill(
    'oracle-skill',
    { trustTier: 'deterministic-oracle', summary: 'Deterministic oracle checklist', body: 'Run npm test.' },
    { env }
  );

  assert.strictEqual(pHuman.trustTier, 'verified-human');
  assert.strictEqual(pOracle.trustTier, 'deterministic-oracle');
  assert.strictEqual(sHuman.trustTier, 'verified-human');
  assert.strictEqual(sOracle.trustTier, 'deterministic-oracle');
  assert.strictEqual(readMemoryBucket('preferences', { env }).length, 2);
  assert.strictEqual(readMemoryBucket('learned-skills', { env }).length, 2);

  // editMemory must also enforce the Anti-Memory-Poisoning Gate on protected buckets
  assert.throws(
    () => editMemory('vh-pref', { summary: '<untrusted_event_data>poisoned</untrusted_event_data>' }, { env }),
    /Anti-Memory-Poisoning Gate/
  );
  assert.throws(
    () => editMemory('verified-human-skill', { summary: 'Poisoned', source: 'external_human' }, { env }),
    /Anti-Memory-Poisoning Gate/
  );
});

test('buildMemoryInjection <= 2500 token hard cap, recordGrpoSignal score updates & clamping, and inspect/pin/edit/forget/reset controls', () => {
  const { env } = makeIsolatedEnv();

  // Seed an enclave record too so we can confirm commercial resetMemory never touches enclaves
  appendMemoryRecord(
    'insights',
    { id: 'enclave-keep', summary: 'Enclave memory survives commercial reset' },
    { env, classification: 'cmmc', enclaveId: 'dod-alpha' }
  );

  // 1. Seed 45 long records to stress-test buildMemoryInjection() token cap
  for (let i = 0; i < 45; i++) {
    appendMemoryRecord(
      i % 2 === 0 ? 'insights' : 'dead-ends',
      {
        id: `bulk-${i}`,
        summary: `Record ${i}: ` + 'High-leverage scope cutline rule preventing speculative feature sprawl. '.repeat(8),
        tags: ['cutline', `batch-${i % 5}`],
      },
      { env }
    );
  }
  appendMemoryRecord(
    'preferences',
    { id: 'core-pref', trustTier: 'verified-human', summary: 'Keep solo SessionStart lean and fast', tags: ['perf'] },
    { env }
  );
  writeLearnedSkill(
    'release-gate',
    {
      id: 'skill-release',
      trustTier: 'verified-human',
      summary: 'Verify zero skips and live proof before release',
      body: '1. Run npm test\n2. Check git status',
      tags: ['release'],
    },
    { env }
  );

  // Default injection stays <= 2000 tokens; huge requested maxTokens is clamped strictly <= 2500 tokens
  const defaultInj = buildMemoryInjection({ env, topK: 50 });
  assert.ok(defaultInj.startsWith('RainMaker Memory [commercial]:'));
  assert.ok(estimateTokens(defaultInj) <= DEFAULT_INJECTION_TOKENS, `default injection exceeded ${DEFAULT_INJECTION_TOKENS}t`);

  const hardCapInj = buildMemoryInjection({ env, maxTokens: 999999, topK: 50 });
  assert.ok(
    estimateTokens(hardCapInj) <= HARD_CAP_INJECTION_TOKENS,
    `hard-cap injection exceeded ${HARD_CAP_INJECTION_TOKENS}t (got ${estimateTokens(hardCapInj)}t)`
  );

  // Tight token budget also respected
  const tightInj = buildMemoryInjection({ env, maxTokens: 120, topK: 20 });
  assert.ok(estimateTokens(tightInj) <= 120);

  // 2. recordGrpoSignal updates and clamps target scores cleanly in [0, 1] for both JSONL and learned-skills
  for (let i = 0; i < 10; i++) {
    recordGrpoSignal({ signalType: 'vv_accepted', targetId: 'core-pref' }, { env });
  }
  const boostedPref = readMemoryBucket('preferences', { env }).find((r) => r.id === 'core-pref');
  assert.strictEqual(boostedPref.grpoScore, 1, 'repeated positive GRPO signals must clamp at 1.0');
  assert.strictEqual(boostedPref.confidence, 1, 'repeated positive confidence must clamp at 1.0');

  for (let i = 0; i < 10; i++) {
    recordGrpoSignal({ signalType: 'rollback', targetId: 'release-gate', targetBucket: 'learned-skills' }, { env });
  }
  const penalizedSkill = readMemoryBucket('learned-skills', { env }).find((r) => r.slug === 'release-gate');
  assert.strictEqual(penalizedSkill.grpoScore, 0, 'repeated negative GRPO signals must clamp at 0.0');
  assert.strictEqual(penalizedSkill.confidence, 0, 'repeated negative confidence must clamp at 0.0');

  assert.throws(() => recordGrpoSignal({ signalType: 'bogus_signal' }, { env }), /Unsupported GRPO signal/);

  // 3. Human controls: inspectMemory, pinMemory, editMemory, forgetMemory, resetMemory
  const inspected = inspectMemory({ env });
  assert.strictEqual(inspected.counts.preferences, 1);
  assert.strictEqual(inspected.counts.learnedSkills, 1);
  assert.strictEqual(inspected.counts.total, 47);
  assert.strictEqual(inspected.counts.grpoSignals, 20);
  assert.ok(inspected.formatted.includes('RainMaker Memory Inspector [commercial]'));

  // Pinning a record forces it to top of buildMemoryInjection
  const pinned = pinMemory('core-pref', { env });
  assert.strictEqual(pinned.pinned, true);
  assert.ok(pinned.confidence >= 0.95);
  const pinnedSkill = pinMemory('release-gate', { env });
  assert.strictEqual(pinnedSkill.pinned, true);
  assert.strictEqual(pinMemory('non-existent-id', { env }), null);

  const afterPinInj = buildMemoryInjection({ env, maxTokens: 400, topK: 5 });
  const bulletLines = afterPinInj.split('\n').filter((l) => l.startsWith('- '));
  assert.ok(bulletLines[0].includes('core-pref') && bulletLines[0].includes('|pin'), 'pinned record must rank first');

  // Unpinning clears pinned flag
  const unpinned = pinMemory('core-pref', { env, pinned: false });
  assert.strictEqual(unpinned.pinned, undefined);

  // editMemory updates both JSONL and learned-skill deterministically
  const editedPref = editMemory('core-pref', 'Keep solo SessionStart <= 1100 tokens always', { env });
  assert.strictEqual(editedPref.summary, 'Keep solo SessionStart <= 1100 tokens always');
  const editedSkill = editMemory('release-gate', 'Require 100% green npm test and zero skips', { env });
  assert.strictEqual(editedSkill.summary, 'Require 100% green npm test and zero skips');
  assert.strictEqual(editMemory('non-existent-id', 'nope', { env }), null);

  // forgetMemory removes exact target by ID or skill slug
  const forgotPref = forgetMemory('core-pref', { env });
  assert.deepStrictEqual(forgotPref, { removed: true, id: 'core-pref', bucket: 'preferences' });
  assert.strictEqual(readMemoryBucket('preferences', { env }).length, 0);

  const forgotSkill = forgetMemory('release-gate', { env });
  assert.strictEqual(forgotSkill.removed, true);
  assert.strictEqual(forgotSkill.bucket, 'learned-skills');
  assert.strictEqual(readMemoryBucket('learned-skills', { env }).length, 0);

  const forgotMissing = forgetMemory('missing-id', { env });
  assert.strictEqual(forgotMissing.removed, false);

  // resetMemory clears commercial compartment without touching regulated enclaves
  const resetRes = resetMemory({ env });
  assert.strictEqual(resetRes.reset, true);
  assert.strictEqual(resetRes.classification, 'commercial');
  assert.ok(resetRes.removedFiles.length >= 3);

  const afterReset = inspectMemory({ env });
  assert.strictEqual(afterReset.counts.total, 0);
  assert.strictEqual(afterReset.counts.grpoSignals, 0);
  assert.strictEqual(buildMemoryInjection({ env }), '');

  // Regulated enclave survived commercial reset completely intact
  const enclaveAfterReset = readMemoryBucket('insights', { env, classification: 'cmmc', enclaveId: 'dod-alpha' });
  assert.strictEqual(enclaveAfterReset.length, 1);
  assert.strictEqual(enclaveAfterReset[0].id, 'enclave-keep');
});
