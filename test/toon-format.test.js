'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const toon = require('../engine/toon-format');
const roi = require('../engine/roi-calc');
const datasets = require('../engine/datasets');

const ROOT = path.resolve(__dirname, '..');
const ROI_CLI = path.join(ROOT, 'engine', 'roi-calc.js');
const DATASETS_CLI = path.join(ROOT, 'engine', 'datasets.js');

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
  const home = makeTmp('rm-toon-home-');
  const xdg = path.join(home, 'xdg');
  const crewDir = path.join(home, 'crew');
  fs.mkdirSync(xdg, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });
  return {
    home,
    xdg,
    crewDir,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: xdg,
      CREW_CONFIG_DIR: crewDir,
      GIT_TERMINAL_PROMPT: '0',
      ...extra,
    },
  };
}

function sha256(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function createMirror(dir, { dataset, version = '2026-12-23', files = {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const manifestEntries = [];
  for (const [relPath, content] of Object.entries(files)) {
    const dest = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    fs.writeFileSync(dest, buf);
    manifestEntries.push({ path: relPath, sha256: sha256(buf), bytes: buf.length });
  }
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ schemaVersion: 1, dataset, version, files: manifestEntries }, null, 2) + '\n',
    'utf8'
  );
  return dir;
}

function runCli(cliPath, args, { cwd = ROOT, env = process.env } = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    shell: false,
    timeout: 15000,
  });
}

test('1. encodeToon value normalization, object indentation, and all 4 array forms', () => {
  // Normalization: null, booleans, -0, NaN/Infinity, safe/unsafe BigInt, Date.toJSON, boxed primitives, undefined/fn/symbol, proto keys
  const protoPolluted = Object.assign(Object.create(null), {
    ok: true,
    negZero: -0,
    nanVal: Number.NaN,
    infVal: Infinity,
    safeBig: 42n,
    unsafeBig: 9007199254740993n,
    when: new Date('2026-12-23T00:00:00.000Z'),
    boxedStr: new String('hi'),
    boxedNum: new Number(7),
    boxedBool: new Boolean(false),
    omittedUndef: undefined,
    omittedFn: () => 1,
    omittedSym: Symbol('x'),
  });
  Object.defineProperty(protoPolluted, '__proto__', { value: { evil: true }, enumerable: true });
  Object.defineProperty(protoPolluted, 'constructor', { value: 'bad', enumerable: true });
  Object.defineProperty(protoPolluted, 'prototype', { value: 'bad', enumerable: true });

  const normOut = toon.encodeToon(protoPolluted);
  assert.strictEqual(
    normOut,
    [
      'ok: true',
      'negZero: 0',
      'nanVal: null',
      'infVal: null',
      'safeBig: 42',
      'unsafeBig: "9007199254740993"',
      'when: "2026-12-23T00:00:00.000Z"',
      'boxedStr: hi',
      'boxedNum: 7',
      'boxedBool: false',
    ].join('\n')
  );

  // Empty object at root and nested
  assert.strictEqual(toon.encodeToon({}), '');
  assert.strictEqual(toon.encodeToon({ meta: {}, tags: [], prims: ['a', 'b'] }), 'meta:\ntags[0]:\nprims[2]: a,b');

  // Uniform tabular array with reordered keys on subsequent row
  const tabular = {
    items: [
      { id: 'VAL-01', score: 200, priority: 'P1' },
      { priority: 'P0-MUST-FIX', id: 'VAL-02', score: 9999 },
    ],
  };
  assert.strictEqual(
    toon.encodeToon(tabular),
    [
      'items[2]{id,score,priority}:',
      '  VAL-01,200,P1',
      '  VAL-02,9999,P0-MUST-FIX',
    ].join('\n')
  );

  // Custom delimiters (\t and |) and invalid delimiter fail-closed
  assert.strictEqual(
    toon.encodeToon(tabular, { delimiter: '|' }),
    [
      'items[2|]{id|score|priority}:',
      '  VAL-01|200|P1',
      '  VAL-02|9999|P0-MUST-FIX',
    ].join('\n')
  );
  assert.throws(() => toon.encodeToon(tabular, { delimiter: ';' }), /INVALID_DELIMITER/);

  // Non-uniform / nested / single-row YAML-style list fallback
  const mixed = {
    events: [
      { id: 'E-01', tags: ['a', 'b'] },
      { id: 'E-02', meta: { round: 2 } },
      {},
    ],
  };
  assert.strictEqual(
    toon.encodeToon(mixed),
    [
      'events[3]:',
      '  - id: E-01',
      '    tags[2]: a,b',
      '  - id: E-02',
      '    meta:',
      '      round: 2',
      '  -',
    ].join('\n')
  );
  assert.strictEqual(toon.encodeToon({ single: [{ id: 'V1', score: 10 }] }), 'single[1]:\n  - id: V1\n    score: 10');
});

test('2. O(N) quoting, escaping, control-byte/HTML comment neutralization, cycle/depth guards', () => {
  const mustQuoteNumeric = ['0', '42', '01', '0x1f', '0o755', '0b1010', '3.14', '-3.14', '+1', '.5', '1e-6', '100_000', '2026-12-23'];
  for (const s of mustQuoteNumeric) {
    assert.strictEqual(toon.isNumericLikeStringLinear(s), true, `expected numeric-like: ${s}`);
    assert.strictEqual(toon.encodeToon({ v: s }), `v: "${s}"`);
  }
  const mustStayUnquoted = ['VAL-01', 'src/auth.js', 'v1.2.0', 'P0-MUST-FIX'];
  for (const s of mustStayUnquoted) {
    assert.strictEqual(toon.isNumericLikeStringLinear(s), false, `expected non-numeric: ${s}`);
    assert.strictEqual(toon.encodeToon({ v: s }), `v: ${s}`);
  }

  // Reserved literals, whitespace, leading -/#, punctuation
  assert.strictEqual(
    toon.encodeToon({
      empty: '',
      ws: ' pad ',
      res: 'true',
      dash: '-flag',
      hash: '#note',
      colon: 'a:b',
      comma: 'a,b',
    }),
    [
      'empty: ""',
      'ws: " pad "',
      'res: "true"',
      'dash: "-flag"',
      'hash: "#note"',
      'colon: "a:b"',
      'comma: "a,b"',
    ].join('\n')
  );

  // Control bytes stripped, lone surrogates replaced, two-pass HTML comment neutralization on keys + values
  const hostile = {
    ['k<!' + '---' + '>']: 'v\x00\x07<!' + '----' + '>\x7f' + '\uD800' + '--' + '><!' + '--',
  };
  const encodedHostile = toon.encodeToon(hostile);
  assert.strictEqual(encodedHostile.includes('<!' + '--'), false, 'must eliminate all HTML comment open tokens');
  assert.strictEqual(encodedHostile.includes('--' + '>'), false, 'must eliminate all HTML comment close tokens');
  assert.strictEqual(encodedHostile.includes('\x00'), false);
  assert.strictEqual(encodedHostile.includes('\ufffd'), true);

  // Shared DAG allowed; true circular reference rejected fail-closed
  const shared = { tier: 'leadSpec' };
  assert.doesNotThrow(() => toon.encodeToon({ a: shared, b: shared }));
  const cyclic = { name: 'loop' };
  cyclic.self = cyclic;
  assert.throws(() => toon.encodeToon(cyclic), /CIRCULAR_REFERENCE/);

  // MAX_TOON_DEPTH = 16 enforcement
  let deepOk = 'leaf';
  for (let i = 0; i < 16; i += 1) deepOk = { n: deepOk };
  assert.doesNotThrow(() => toon.encodeToon(deepOk));
  const tooDeep = { n: deepOk };
  assert.throws(() => toon.encodeToon(tooDeep), /MAX_DEPTH_EXCEEDED/);

  // Linear O(N) performance on 50k hostile input
  const longHostile = '0'.repeat(50000);
  const t0 = performance.now();
  const out = toon.encodeToon({ s: longHostile });
  const elapsed = performance.now() - t0;
  assert.ok(out.length > 50000);
  assert.ok(elapsed < 100, `O(N) encodeToon took ${elapsed.toFixed(1)}ms`);
});

test('3. capToonPayload 3-stage capping, estimateToonSavings, and parseOutputFormatFlag', () => {
  assert.throws(() => toon.capToonPayload({ a: 1 }, 63), /INVALID_MAX_BYTES/);

  const payload = {
    ok: true,
    mode: 'score',
    items: Array.from({ length: 60 }, (_, i) => ({
      id: `VAL-${String(i + 1).padStart(2, '0')}`,
      title: `Deliver outcome ${i + 1} with zero bloat`,
      valueScore: 200 - i,
      priority: i < 5 ? 'P1' : 'P2',
    })),
  };
  const snapshot = JSON.stringify(payload);
  const capped = toon.capToonPayload(payload, 512);
  assert.strictEqual(JSON.stringify(payload), snapshot, 'capToonPayload must not mutate input');
  assert.ok(Buffer.byteLength(capped, 'utf8') <= 512);
  assert.match(capped, /^truncated: true$/m);
  assert.match(capped, /^omittedRows: \d+$/m);

  // Header [N] matches actual emitted rows (no mid-line slicing, no stale [N])
  const headerMatch = capped.match(/^items\[(\d+)\]\{id,title,valueScore,priority\}:$/m);
  assert.ok(headerMatch, 'expected trimmed tabular items header');
  const expectedRows = Number(headerMatch[1]);
  const omittedMatch = capped.match(/^omittedRows: (\d+)$/m);
  assert.strictEqual(expectedRows + Number(omittedMatch[1]), 60);
  const afterHeader = capped.slice(capped.indexOf(headerMatch[0]) + headerMatch[0].length + 1).split('\n');
  const emittedRows = afterHeader.filter((l) => l.startsWith('  VAL-'));
  assert.strictEqual(emittedRows.length, expectedRows);

  // Stage B string clamping with multi-byte UTF-8 safety + Stage C minimal fallback envelope
  const bigStr = { ok: true, mode: 'roi', id: 'VAL-01', note: '🚀'.repeat(400) };
  const stageB = toon.capToonPayload(bigStr, 180);
  assert.ok(Buffer.byteLength(stageB, 'utf8') <= 180);
  assert.ok(stageB.includes('...'));
  assert.strictEqual(stageB.includes('\uFFFD'), false);

  const stageC = toon.capToonPayload({ ok: true, mode: 'roi', id: 'VAL-01', a: 'x'.repeat(200), b: 'y'.repeat(200) }, 64);
  assert.ok(Buffer.byteLength(stageC, 'utf8') <= 64);
  assert.match(stageC, /truncated: true/);

  // Root array & root string capping
  const bigRootArr = Array.from({ length: 15 }, (_, i) => ({ id: `R${i}`, v: i }));
  const rootArrCapped = toon.capToonPayload(bigRootArr, 80);
  assert.ok(Buffer.byteLength(rootArrCapped, 'utf8') <= 80);
  assert.match(rootArrCapped, /truncated: true/);
  assert.ok(Buffer.byteLength(toon.capToonPayload('abcdefgh'.repeat(30), 64), 'utf8') <= 64);

  // estimateToonSavings compact JSON vs TOON math
  const sav = toon.estimateToonSavings(payload);
  assert.strictEqual(sav.savedBytes, sav.jsonBytes - sav.toonBytes);
  assert.ok(sav.savedPct > 40 && sav.savedPct <= 100);
  assert.strictEqual(sav.estJsonTokens, Math.ceil(sav.jsonBytes / 4));
  assert.strictEqual(sav.estToonTokens, Math.ceil(sav.toonBytes / 4));

  // parseOutputFormatFlag fail-closed
  assert.strictEqual(toon.parseOutputFormatFlag(undefined), 'json');
  assert.strictEqual(toon.parseOutputFormatFlag(null, 'toon'), 'toon');
  assert.strictEqual(toon.parseOutputFormatFlag(' TOON '), 'toon');
  assert.throws(() => toon.parseOutputFormatFlag('yaml'), /INVALID_OUTPUT_FORMAT/);
  assert.throws(() => toon.parseOutputFormatFlag(''), /INVALID_OUTPUT_FORMAT/);
});

test('4. CLI --format toon / --toon wiring, fail-closed conflicts, backward compatibility, and JSON spill files', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-toon-ws-');
    const { env } = makeCleanEnv(makeTmp);

    const items = Array.from({ length: 15 }, (_, i) => ({
      id: `VAL-${String(i + 1).padStart(2, '0')}`,
      title: `Outcome ${i + 1} delivery`,
      userImpact: 9,
      urgency: 8,
      ePatchHours: 0.5 + i * 0.25,
      status: i % 2 === 0 ? 'delivered' : 'approved',
      acceptanceProof: 'npm test exited 0 (123/123 pass)',
    }));
    const inputPath = path.join(ws, 'backlog.json');
    fs.writeFileSync(inputPath, JSON.stringify({ approvedBacklog: items }, null, 2), 'utf8');

    // roi-calc.js --score --format toon and --toon
    const roiToon = runCli(ROI_CLI, ['--score', '--engine', 'local', '--input', inputPath, '--cwd', ws, '--format', 'toon'], { cwd: ws, env });
    assert.strictEqual(roiToon.status, 0, roiToon.stderr);
    assert.ok(Buffer.byteLength(roiToon.stdout, 'utf8') <= 8192);
    assert.match(roiToon.stdout, /items\[15\]\{/);

    const roiShort = runCli(ROI_CLI, ['--cutline', '--engine', 'local', '--input', inputPath, '--cwd', ws, '--toon'], { cwd: ws, env });
    assert.strictEqual(roiShort.status, 0, roiShort.stderr);
    assert.ok(Buffer.byteLength(roiShort.stdout, 'utf8') <= 8192);
    assert.match(roiShort.stdout, /aboveCutline\[\d+\]\{/);

    // Backward compatibility: --format json and --json emit valid identical JSON
    const roiJson = runCli(ROI_CLI, ['--score', '--engine', 'local', '--input', inputPath, '--cwd', ws, '--json'], { cwd: ws, env });
    const roiFmtJson = runCli(ROI_CLI, ['--score', '--engine', 'local', '--input', inputPath, '--cwd', ws, '--format', 'json'], { cwd: ws, env });
    assert.strictEqual(roiJson.status, 0);
    assert.strictEqual(roiFmtJson.stdout, roiJson.stdout);

    // Explicit --out writes pure JSON on disk even when stdout is TOON
    const explicitOut = path.join(ws, 'explicit-roi.json');
    const roiOutToon = runCli(ROI_CLI, ['--score', '--engine', 'local', '--input', inputPath, '--out', explicitOut, '--cwd', ws, '--format', 'toon'], { cwd: ws, env });
    assert.strictEqual(roiOutToon.status, 0);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(explicitOut, 'utf8')));

    // datasets.js --status and --query with --format toon and --toon
    const dsRecords = Array.from({ length: 20 }, (_, i) => ({
      segment: `seg-${String(i + 1).padStart(2, '0')}`,
      acv_band: '10k-50k',
      conversion_rate: 0.14,
      arpu_usd: 250 + i * 10,
      nrr_pct: 112,
      logo_churn_pct: 2.4,
      pricing_model: 'tiered',
    }));
    const mirror = createMirror(path.join(ws, 'mirror-saas'), {
      dataset: 'saas-pricing-benchmarks',
      version: '2026-12-23',
      files: { 'data.jsonl': dsRecords.map((r) => JSON.stringify(r)).join('\n') + '\n' },
    });
    assert.strictEqual(runCli(DATASETS_CLI, ['--import-mirror', mirror, '--dataset', 'saas-pricing-benchmarks', '--enclave', '--cwd', ws, '--json'], { cwd: ws, env }).status, 0);

    const dsStatusToon = runCli(DATASETS_CLI, ['--status', '--enclave', '--cwd', ws, '--format', 'toon'], { cwd: ws, env });
    assert.strictEqual(dsStatusToon.status, 0, dsStatusToon.stderr);
    assert.ok(Buffer.byteLength(dsStatusToon.stdout, 'utf8') <= 8192);
    assert.match(dsStatusToon.stdout, /datasets\[4\]\{/);

    const dsQueryToon = runCli(DATASETS_CLI, ['--query', '--dataset', 'saas-pricing-benchmarks', '--limit', '20', '--enclave', '--cwd', ws, '--toon'], { cwd: ws, env });
    assert.strictEqual(dsQueryToon.status, 0, dsQueryToon.stderr);
    assert.ok(Buffer.byteLength(dsQueryToon.stdout, 'utf8') <= 8192);
    assert.match(dsQueryToon.stdout, /records\[20\]\{segment,acv_band,conversion_rate,arpu_usd,nrr_pct,logo_churn_pct,pricing_model\}:/);

    // Fail-closed invalid/conflicting flags across both CLIs
    const badCombos = [
      ['--roi', '--format', 'bogus'],
      ['--roi', '--format='],
      ['--roi', '--json', '--toon'],
      ['--roi', '--json', '--format', 'toon'],
      ['--roi', '--toon', '--format', 'json'],
      ['--roi', '--format', 'json', '--format', 'toon'],
    ];
    for (const args of badCombos) {
      const r1 = runCli(ROI_CLI, args, { cwd: ws, env });
      assert.strictEqual(r1.status, 2, `roi-calc should reject ${args.join(' ')}`);
    }
    const dsBadCombos = [
      ['--status', '--format', 'yaml'],
      ['--status', '--format='],
      ['--status', '--json', '--toon'],
      ['--status', '--json', '--format', 'toon'],
      ['--status', '--toon', '--format', 'json'],
      ['--status', '--format', 'json', '--format', 'toon'],
    ];
    for (const args of dsBadCombos) {
      const r2 = runCli(DATASETS_CLI, args, { cwd: ws, env });
      assert.strictEqual(r2.status, 2, `datasets should reject ${args.join(' ')}`);
    }
  });
});

test('5. Empirical $0.00 savings (>= 30% on uniform tabular outputs) and strictly higher row density under 8192 B', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-toon-bench-');
    const { env } = makeCleanEnv(makeTmp);

    // A) Real RainMaker roi-calc --score / --cutline savings (>= 30%)
    const mediumItems = Array.from({ length: 25 }, (_, i) => ({
      id: `VAL-${String(i + 1).padStart(2, '0')}`,
      title: `Ship deterministic outcome wedge ${i + 1}`,
      userImpact: 9,
      urgency: 8,
      ePatchHours: 0.5 + (i % 4) * 0.25,
      newBridges: 0,
      status: i < 10 ? 'delivered' : 'approved',
      acceptanceProof: 'npm test exited 0 (123/123 pass)',
    }));
    const medInput = path.join(ws, 'med-backlog.json');
    fs.writeFileSync(medInput, JSON.stringify({ approvedBacklog: mediumItems }, null, 2), 'utf8');

    const scoreJsonRes = runCli(ROI_CLI, ['--score', '--engine', 'local', '--input', medInput, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(scoreJsonRes.status, 0);
    const scorePayload = JSON.parse(scoreJsonRes.stdout);
    const scoreSavings = toon.estimateToonSavings(scorePayload);
    assert.ok(scoreSavings.savedPct >= 30, `expected roi --score savedPct >= 30, got ${scoreSavings.savedPct}%`);

    const cutlineJsonRes = runCli(ROI_CLI, ['--cutline', '--engine', 'local', '--input', medInput, '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(cutlineJsonRes.status, 0);
    const cutlineSavings = toon.estimateToonSavings(JSON.parse(cutlineJsonRes.stdout));
    assert.ok(cutlineSavings.savedPct >= 30, `expected roi --cutline savedPct >= 30, got ${cutlineSavings.savedPct}%`);

    // B) Real RainMaker datasets --query savings (>= 30%)
    const manyRecords = Array.from({ length: 120 }, (_, i) => ({
      segment: `b2b-saas-tier-${String(i + 1).padStart(3, '0')}`,
      acv_band: '25k-100k',
      conversion_rate: +(0.12 + (i % 7) * 0.01).toFixed(2),
      arpu_usd: 450 + i * 5,
      nrr_pct: 114,
      logo_churn_pct: 1.9,
      pricing_model: 'usage-plus-seat',
    }));
    const mirror = createMirror(path.join(ws, 'mirror-saas-big'), {
      dataset: 'saas-pricing-benchmarks',
      version: '2026-12-23',
      files: { 'data.jsonl': manyRecords.map((r) => JSON.stringify(r)).join('\n') + '\n' },
    });
    assert.strictEqual(runCli(DATASETS_CLI, ['--import-mirror', mirror, '--dataset', 'saas-pricing-benchmarks', '--enclave', '--cwd', ws, '--json'], { cwd: ws, env }).status, 0);

    const ds30Res = runCli(DATASETS_CLI, ['--query', '--dataset', 'saas-pricing-benchmarks', '--limit', '30', '--enclave', '--cwd', ws, '--json'], { cwd: ws, env });
    assert.strictEqual(ds30Res.status, 0);
    const dsSavings = toon.estimateToonSavings(JSON.parse(ds30Res.stdout));
    assert.ok(dsSavings.savedPct >= 30, `expected datasets --query savedPct >= 30, got ${dsSavings.savedPct}%`);

    // C) Overflow density test: cap AFTER TOON encoding fits strictly more rows under <= 8192 B than --json
    const bigItems = Array.from({ length: 80 }, (_, i) => ({
      id: `VAL-${String(i + 1).padStart(2, '0')}`,
      title: `Deliver high-ROI scope wedge ${i + 1} with zero bloat`,
      userImpact: 9,
      urgency: 8,
      ePatchHours: 0.5 + (i % 5) * 0.25,
      status: 'delivered',
      acceptanceProof: 'npm test exited 0 (123/123 pass)',
    }));
    const bigInput = path.join(ws, 'big-backlog.json');
    fs.writeFileSync(bigInput, JSON.stringify({ approvedBacklog: bigItems }, null, 2), 'utf8');

    const roiBigJson = runCli(ROI_CLI, ['--score', '--engine', 'local', '--input', bigInput, '--cwd', ws, '--json'], { cwd: ws, env });
    const roiBigToon = runCli(ROI_CLI, ['--score', '--engine', 'local', '--input', bigInput, '--cwd', ws, '--format', 'toon'], { cwd: ws, env });
    assert.strictEqual(roiBigJson.status, 0);
    assert.strictEqual(roiBigToon.status, 0);
    assert.ok(Buffer.byteLength(roiBigJson.stdout, 'utf8') <= 8192);
    assert.ok(Buffer.byteLength(roiBigToon.stdout, 'utf8') <= 8192);

    const jsonRoiRows = JSON.parse(roiBigJson.stdout).items.length;
    const roiHdrMatch = roiBigToon.stdout.match(/^items\[(\d+)\]\{/m);
    assert.ok(roiHdrMatch, 'overflow roi TOON must emit tabular items[N]{...}: header');
    const toonRoiRows = Number(roiHdrMatch[1]);
    assert.ok(
      toonRoiRows > jsonRoiRows,
      `expected roi TOON (${toonRoiRows} rows) > JSON (${jsonRoiRows} rows) under 8192 B`
    );

    const dsBigJson = runCli(DATASETS_CLI, ['--query', '--dataset', 'saas-pricing-benchmarks', '--limit', '120', '--enclave', '--cwd', ws, '--json'], { cwd: ws, env });
    const dsBigToon = runCli(DATASETS_CLI, ['--query', '--dataset', 'saas-pricing-benchmarks', '--limit', '120', '--enclave', '--cwd', ws, '--format', 'toon'], { cwd: ws, env });
    assert.strictEqual(dsBigJson.status, 0);
    assert.strictEqual(dsBigToon.status, 0);
    assert.ok(Buffer.byteLength(dsBigJson.stdout, 'utf8') <= 8192);
    assert.ok(Buffer.byteLength(dsBigToon.stdout, 'utf8') <= 8192);

    const jsonDsRows = JSON.parse(dsBigJson.stdout).records.length;
    const dsHdrMatch = dsBigToon.stdout.match(/^records\[(\d+)\]\{/m);
    assert.ok(dsHdrMatch, 'overflow datasets TOON must emit tabular records[N]{...}: header');
    const toonDsRows = Number(dsHdrMatch[1]);
    assert.ok(
      toonDsRows > jsonDsRows,
      `expected datasets TOON (${toonDsRows} rows) > JSON (${jsonDsRows} rows) under 8192 B`
    );
    // Spill file written on overflow remains pure JSON
    const spillPath = path.join(ws, '.local', 'datasets-query-saas-pricing-benchmarks.json');
    assert.strictEqual(fs.existsSync(spillPath), true);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(spillPath, 'utf8')));
  });
});
