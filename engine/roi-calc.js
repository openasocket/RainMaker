#!/usr/bin/env node
'use strict';

// RainMaker deterministic local ROI & backlog engine with Crew Foundry
// `valuescore_roi_calc` bridge, INV-LLM-07 churn-cap enforcement, 80% scope
// cutline ranking, and strict <= 8192-byte JSON stdout budgeting.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const {
  isPlainObject,
  assertNoAncestorSymlinks,
  assertNotSymlinkIfExists,
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  writeAtomicNoFollow,
} = require('../lib/fs-safe');
const {
  MAX_REVIEW_ROUNDS,
  STUCK_TIMEOUT_MINUTES,
  RAINMAKER_FILE,
  DECISIONS_FILE,
  parseEPatchHours,
  isSafeGateProposal,
  priorityFromScore,
  isChurnCapped,
  sanitizeText,
  sanitizeLedger,
  localLedgerFile,
  sharedLedgerFile,
} = require('../hooks/ledger');
const {
  configBase,
  crewConfigDir,
  findExecutableOnPath,
} = require('../hooks/tooling');

const MAX_STDOUT_BYTES = 8192;
const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_TELEMETRY_BYTES = 4 * 1024 * 1024;
const DEFAULT_CUT_RATIO = 0.8;
const VALID_ENGINES = new Set(['auto', 'foundry', 'local']);
const VALID_STATUSES = new Set(['approved', 'in_progress', 'delivered', 'deferred', 'cut', 'pending']);
const CLOSED_INCIDENT_STATUSES = new Set(['resolved', 'closed', 'dismissed', 'remediated', 'fixed']);
const FOUNDRY_TIMEOUT_MS = 5000;
const FOUNDRY_MAX_BUFFER = 1024 * 1024;
const SCRUBBED_ENV_KEYS = Object.freeze([
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
  'GIT_SSH_COMMAND',
  'GIT_EXEC_PATH',
]);
const SCRUBBED_ENV_SET = new Set(SCRUBBED_ENV_KEYS);

function buildScrubbedEnv(env = process.env) {
  const src = env && typeof env === 'object' ? env : {};
  const clean = {};
  for (const key of Object.keys(src)) {
    const upper = key.toUpperCase();
    if (SCRUBBED_ENV_SET.has(upper) || upper.startsWith('DYLD_')) continue;
    clean[key] = src[key];
  }
  return clean;
}

function isSubPath(targetPath, baseDir) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveStopDir(targetPath, cwd) {
  if (!cwd) return null;
  const resolvedCwd = path.resolve(cwd);
  return isSubPath(targetPath, resolvedCwd) ? resolvedCwd : null;
}

function readTextSafe(filePath, maxBytes, label, stopDir = null, { strict = false } = {}) {
  try {
    return readRegularFileBounded(filePath, maxBytes, label, stopDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    if (strict) throw err;
    return null;
  }
}

function readJsonObjectSafe(filePath, maxBytes, label, stopDir = null, { strict = false } = {}) {
  try {
    return readPlainJsonObjectBounded(filePath, maxBytes, label, stopDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    if (strict) throw err;
    return null;
  }
}

function loadWorkspaceLedger(cwd = process.cwd(), env = process.env) {
  const resolvedCwd = path.resolve(cwd);
  const localPath = localLedgerFile(resolvedCwd, env);
  const localCfg = readJsonObjectSafe(localPath, MAX_INPUT_BYTES, 'local RainMaker ledger', null, { strict: false });
  if (localCfg && localCfg.shared === false) {
    return { ledger: sanitizeLedger(localCfg, env), ledgerFound: true, ledgerSource: 'local' };
  }

  const sharedPath = sharedLedgerFile(resolvedCwd);
  const sharedCfg = readJsonObjectSafe(sharedPath, MAX_INPUT_BYTES, RAINMAKER_FILE, resolvedCwd, { strict: true });
  if (sharedCfg) {
    return { ledger: sanitizeLedger(sharedCfg, env), ledgerFound: true, ledgerSource: 'shared' };
  }
  return { ledger: sanitizeLedger({}, env), ledgerFound: false, ledgerSource: 'none' };
}

function extractOverrides(obj) {
  if (!isPlainObject(obj)) return {};
  const overrides = {};
  const rawTokens = obj.totalTokens ?? obj.tokensTotal ?? obj.tokens;
  if (rawTokens !== undefined && Number.isFinite(Number(rawTokens))) {
    overrides.totalTokens = Math.max(0, Number(rawTokens));
  }
  const rawSpend = obj.totalSpendUsd ?? obj.costUsd ?? obj.cost_usd;
  if (rawSpend !== undefined && Number.isFinite(Number(rawSpend))) {
    overrides.totalSpendUsd = Math.max(0, +Number(rawSpend).toFixed(2));
  }
  const rawCap = obj.budgetCapUsd ?? obj.budget_cap_usd;
  if (rawCap !== undefined && Number.isFinite(Number(rawCap))) {
    overrides.budgetCapUsd = Math.max(0, +Number(rawCap).toFixed(2));
  }
  const rawHours = obj.agentHours ?? obj.agent_hours;
  if (rawHours !== undefined && Number.isFinite(Number(rawHours))) {
    overrides.agentHours = Math.max(0, +Number(rawHours).toFixed(2));
  }
  const rawCut = obj.cutRatio ?? obj.cut_ratio;
  if (rawCut !== undefined && Number.isFinite(Number(rawCut)) && Number(rawCut) > 0 && Number(rawCut) < 1) {
    overrides.cutRatio = Number(rawCut);
  } else if (obj.keepRatio !== undefined && Number.isFinite(Number(obj.keepRatio)) && Number(obj.keepRatio) > 0 && Number(obj.keepRatio) < 1) {
    overrides.cutRatio = +(1 - Number(obj.keepRatio)).toFixed(4);
  }
  return overrides;
}

function loadInputPayload(inputPath, cwd = process.cwd(), env = process.env) {
  const resolvedCwd = path.resolve(cwd);
  if (!inputPath) {
    const { ledger, ledgerFound, ledgerSource } = loadWorkspaceLedger(resolvedCwd, env);
    return {
      items: Array.isArray(ledger.approvedBacklog) ? ledger.approvedBacklog : [],
      ledger,
      ledgerFound,
      ledgerSource,
      inputOverrides: {},
    };
  }

  const resolvedInput = path.resolve(resolvedCwd, inputPath);
  const stopDir = resolveStopDir(resolvedInput, resolvedCwd);
  const rawText = readRegularFileBounded(resolvedInput, MAX_INPUT_BYTES, 'ROI input file', stopDir);
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid ROI input JSON (${resolvedInput}): ${err.message}`);
  }

  if (Array.isArray(parsed)) {
    return {
      items: parsed,
      ledger: sanitizeLedger({ approvedBacklog: parsed }, env),
      ledgerFound: true,
      ledgerSource: 'input',
      inputOverrides: {},
    };
  }

  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid ROI input (${resolvedInput}): root must be a JSON object or array`);
  }

  const inputOverrides = extractOverrides(parsed);
  if (Array.isArray(parsed.approvedBacklog)) {
    return {
      items: parsed.approvedBacklog,
      ledger: sanitizeLedger(parsed, env),
      ledgerFound: true,
      ledgerSource: 'input',
      inputOverrides,
    };
  }
  if (Array.isArray(parsed.items) || Array.isArray(parsed.backlog)) {
    const items = parsed.items || parsed.backlog;
    return {
      items,
      ledger: sanitizeLedger({ ...parsed, approvedBacklog: items }, env),
      ledgerFound: true,
      ledgerSource: 'input',
      inputOverrides,
    };
  }

  const looksLikeSingleItem = (
    parsed.userImpact !== undefined ||
    parsed.user_impact !== undefined ||
    parsed.urgency !== undefined ||
    parsed.ePatchHours !== undefined ||
    parsed.e_patch_hours !== undefined ||
    parsed.ePatch !== undefined ||
    parsed.e_patch !== undefined ||
    parsed.title !== undefined ||
    parsed.summary !== undefined
  );
  if (looksLikeSingleItem) {
    return {
      items: [parsed],
      ledger: sanitizeLedger({ approvedBacklog: [parsed] }, env),
      ledgerFound: true,
      ledgerSource: 'input',
      inputOverrides,
    };
  }

  return {
    items: [],
    ledger: sanitizeLedger(parsed, env),
    ledgerFound: true,
    ledgerSource: 'input',
    inputOverrides,
  };
}

function parseHoursStrict(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return +raw.toFixed(2);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n >= 0) return +n.toFixed(2);
    }
    if (trimmed) return parseEPatchHours(trimmed);
  }
  return 0.5;
}

function normalizeItem(raw = {}, index = 0) {
  const src = isPlainObject(raw) ? raw : {};
  const untrusted = (
    src.untrustedData === true ||
    src.untrusted === true ||
    String(src.kind || '').trim().toLowerCase() === 'cross_effort_sync'
  );

  const rawPriority = String(src.priority || '').trim().toUpperCase();
  const explicitSafeFlag = (
    src.isSafeGateFailure === true ||
    src.is_safe_gate_failure === true ||
    src.safeGateBreach === true ||
    src.safe_gate_breach === true ||
    rawPriority === 'P0-MUST-FIX' ||
    rawPriority === 'P0'
  );
  const isSafeGateFailure = untrusted ? false : (explicitSafeFlag || isSafeGateProposal(src));

  const fallbackDim = isSafeGateFailure ? 10 : 5;
  const rawImpact = Number(src.userImpact ?? src.user_impact ?? fallbackDim);
  const rawUrgency = Number(src.urgency ?? fallbackDim);
  const userImpact = Math.min(10, Math.max(1, Number.isFinite(rawImpact) ? rawImpact : fallbackDim));
  const urgency = Math.min(10, Math.max(1, Number.isFinite(rawUrgency) ? rawUrgency : fallbackDim));
  const ePatchHours = parseHoursStrict(src.ePatchHours ?? src.e_patch_hours ?? src.ePatch ?? src.e_patch);
  const rawBridges = Number(src.newBridges ?? src.new_bridges ?? 0);
  const newBridges = Math.max(0, Number.isFinite(rawBridges) ? rawBridges : 0);

  const denominator = Math.max(0.25, +(ePatchHours + newBridges * 0.5).toFixed(4));
  const rawScore = isSafeGateFailure ? Infinity : +((userImpact * urgency) / denominator).toFixed(2);
  const valueScore = isSafeGateFailure ? 9999 : rawScore;
  const priority = isSafeGateFailure ? 'P0-MUST-FIX' : priorityFromScore(valueScore, false);

  const rawRounds = src.reviewRounds ?? src.review_rounds;
  const reviewRounds = rawRounds !== undefined && Number.isFinite(Number(rawRounds)) && Number(rawRounds) >= 0
    ? Math.floor(Number(rawRounds))
    : 0;

  const rawStuckMins = src.stuckMinutes ?? src.stuck_minutes;
  const rawStuckSecs = src.stuckSeconds ?? src.stuck_seconds;
  let stuckMinutes = 0;
  if (rawStuckMins !== undefined && Number.isFinite(Number(rawStuckMins)) && Number(rawStuckMins) >= 0) {
    stuckMinutes = +Number(rawStuckMins).toFixed(2);
  } else if (rawStuckSecs !== undefined && Number.isFinite(Number(rawStuckSecs)) && Number(rawStuckSecs) >= 0) {
    stuckMinutes = +(Number(rawStuckSecs) / 60).toFixed(2);
  }

  const explicitChurn = src.churnCapped === true || src.churn_capped === true;
  const churnCapped = isChurnCapped({ churnCapped: explicitChurn, reviewRounds, stuckMinutes });
  const churnReasons = [];
  if (reviewRounds > MAX_REVIEW_ROUNDS) churnReasons.push(`reviewRounds>${MAX_REVIEW_ROUNDS}`);
  if (stuckMinutes > STUCK_TIMEOUT_MINUTES) churnReasons.push(`stuckMinutes>${STUCK_TIMEOUT_MINUTES}`);
  if (explicitChurn && churnReasons.length === 0) churnReasons.push('churnCapped');

  const rawStatus = String(src.status || 'approved').trim().toLowerCase();
  const status = VALID_STATUSES.has(rawStatus) ? rawStatus : 'approved';
  const acceptanceProof = sanitizeText(String(src.acceptanceProof ?? src.acceptance_proof ?? ''), 200);
  const verifiedFlag = src.verified !== false;

  const verifiedValue = (!churnCapped && status === 'delivered' && verifiedFlag && Boolean(acceptanceProof))
    ? Math.min(9999, +valueScore.toFixed(2))
    : 0;

  return {
    id: sanitizeText(String(src.id || `VAL-${String(index + 1).padStart(2, '0')}`), 32) || `VAL-${String(index + 1).padStart(2, '0')}`,
    title: sanitizeText(String(src.title || src.summary || 'Untitled outcome'), 120) || 'Untitled outcome',
    userImpact,
    urgency,
    ePatchHours,
    newBridges,
    denominator,
    isSafeGateFailure,
    isInfinite: isSafeGateFailure,
    valueScore,
    priority,
    status,
    reviewRounds,
    stuckMinutes,
    churnCapped,
    ...(churnReasons.length > 0 ? { churnReasons } : {}),
    hasAcceptanceProof: Boolean(acceptanceProof),
    verifiedValue,
  };
}

function scoreBacklog(rawItems = []) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  return list
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => normalizeItem(item, idx))
    .sort((a, b) => {
      if (a.isSafeGateFailure !== b.isSafeGateFailure) return a.isSafeGateFailure ? -1 : 1;
      if (b.valueScore !== a.valueScore) return b.valueScore - a.valueScore;
      if (a.ePatchHours !== b.ePatchHours) return a.ePatchHours - b.ePatchHours;
      return a.id.localeCompare(b.id);
    });
}

function computeCutlineRankings(scoredItems = [], options = {}) {
  const rawCut = Number(options.cutRatio);
  const cutRatio = Number.isFinite(rawCut) && rawCut > 0 && rawCut < 1 ? rawCut : DEFAULT_CUT_RATIO;
  const keepRatio = +(1 - cutRatio).toFixed(4);

  const safeGateItems = scoredItems
    .filter((item) => item.isSafeGateFailure)
    .map((item) => ({
      ...item,
      cutlineDecision: 'above-cutline',
      cutlineReason: 'safe-gate-p0',
    }));

  const nonSafe = scoredItems.filter((item) => !item.isSafeGateFailure);
  const keepCount = nonSafe.length === 0 ? 0 : Math.max(1, Math.ceil(nonSafe.length * keepRatio));

  const aboveNonSafe = nonSafe.slice(0, keepCount).map((item) => ({
    ...item,
    cutlineDecision: 'above-cutline',
    cutlineReason: 'top-roi-slice',
  }));

  const belowCutline = nonSafe.slice(keepCount).map((item) => ({
    ...item,
    cutlineDecision: item.valueScore >= 15 ? 'defer' : 'cut',
    cutlineReason: 'below-80pct-cutline',
  }));

  const aboveCutline = [...safeGateItems, ...aboveNonSafe];
  const totalItems = scoredItems.length;
  const cutPercent = totalItems > 0 ? +((belowCutline.length / totalItems) * 100).toFixed(1) : 0;

  return {
    cutRatio,
    keepRatio,
    totalItems,
    safeGatePromotedCount: safeGateItems.length,
    aboveCutlineCount: aboveCutline.length,
    belowCutlineCount: belowCutline.length,
    cutPercent,
    aboveCutline,
    belowCutline,
  };
}

function countOpenIncidentsSafe(resolvedCwd) {
  const incidentsDir = path.join(resolvedCwd, '.ai-audit', 'incidents');
  try {
    assertNoAncestorSymlinks(incidentsDir, 'incidents directory', resolvedCwd);
    const dirStat = fs.lstatSync(incidentsDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return 0;
  } catch {
    return 0;
  }

  const isOpenRecord = (obj) => {
    if (!isPlainObject(obj)) return false;
    const st = String(obj.status || obj.state || 'open').trim().toLowerCase();
    return !CLOSED_INCIDENT_STATUSES.has(st);
  };

  let count = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(incidentsDir, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const ent of entries) {
    if (!ent.isFile() || ent.name.startsWith('.') || ent.name.endsWith('.tmp')) continue;
    const fp = path.join(incidentsDir, ent.name);
    if (ent.name.endsWith('.jsonl')) {
      const raw = readTextSafe(fp, MAX_TELEMETRY_BYTES, 'incident JSONL', resolvedCwd);
      if (!raw) continue;
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          if (isOpenRecord(JSON.parse(trimmed))) count += 1;
        } catch { /* ignore malformed line */ }
      }
    } else if (ent.name.endsWith('.json')) {
      const raw = readTextSafe(fp, MAX_TELEMETRY_BYTES, 'incident JSON', resolvedCwd);
      if (!raw) {
        count += 1;
        continue;
      }
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (isOpenRecord(item)) count += 1;
          }
        } else if (isOpenRecord(parsed)) {
          count += 1;
        }
      } catch {
        count += 1;
      }
    } else {
      try {
        const st = assertNotSymlinkIfExists(fp, 'incident file');
        if (st && st.isFile()) count += 1;
      } catch { /* ignore */ }
    }
  }
  return count;
}

function collectLocalTelemetry(cwd = process.cwd(), env = process.env) {
  const resolvedCwd = path.resolve(cwd);
  const projectBase = path.basename(resolvedCwd);

  let vibesTokens = 0;
  let vibesCostUsd = 0;
  let linesAdded = 0;
  let linesRemoved = 0;
  let vibesVerified = 0;
  let localControlPlaneTokens = 0;
  let harnessTokensSaved = 0;
  const tierTokens = {
    leadSpec: 0,
    buildCode: 0,
    docsCopy: 0,
    opsChecksAndTriage: 0,
  };

  const recordTier = (tierRaw, count) => {
    const n = Number(count) || 0;
    if (n <= 0) return;
    const key = String(tierRaw || '').trim();
    if (Object.prototype.hasOwnProperty.call(tierTokens, key)) {
      tierTokens[key] += n;
    }
  };

  const annPath = path.join(resolvedCwd, '.ai-audit', 'annotations.jsonl');
  const annRaw = readTextSafe(annPath, MAX_TELEMETRY_BYTES, 'VIBES annotations', resolvedCwd);
  if (annRaw) {
    for (const line of annRaw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const row = JSON.parse(t);
        if (!isPlainObject(row)) continue;
        const rowTokens = Number(row.tokens_total ?? row.tokensTotal) || 0;
        const rowCost = Number(row.cost_usd ?? row.costUsd) || 0;
        vibesTokens += rowTokens;
        vibesCostUsd += rowCost;
        linesAdded += Number(row.lines_added ?? row.linesAdded) || 0;
        linesRemoved += Number(row.lines_removed ?? row.linesRemoved) || 0;
        if (row.verified) vibesVerified += 1;
        const explicitLocal = Number(row.local_tokens || row.localTokensUsed || row.control_plane_tokens) || 0;
        const rowTier = row.task_tier || row.taskTier || row.tier || '';
        if (explicitLocal > 0) {
          localControlPlaneTokens += explicitLocal;
        } else if ((row.is_local === true || rowTier === 'opsChecksAndTriage') && rowCost === 0 && rowTokens > 0) {
          localControlPlaneTokens += rowTokens;
        }
        harnessTokensSaved += Number(row.estimated_harness_tokens_saved || row.estimatedHarnessTokensSaved || row.harness_tokens_saved) || 0;
        recordTier(rowTier, explicitLocal > 0 && rowTier === 'opsChecksAndTriage' ? explicitLocal : rowTokens);
      } catch { /* ignore malformed row */ }
    }
  }

  const vibesIncidents = countOpenIncidentsSafe(resolvedCwd);

  let telemetrySessions = 0;
  let telemetryCostUsd = 0;
  let cacheSavingsUsd = 0;
  let agentHours = 0;
  let sessionTokens = 0;

  for (const ns of ['rainmaker', 'neckbeard']) {
    const sessPath = path.join(configBase(env), ns, 'telemetry', 'sessions.jsonl');
    const sessRaw = readTextSafe(sessPath, MAX_TELEMETRY_BYTES, `${ns} telemetry sessions`);
    if (!sessRaw) continue;
    for (const line of sessRaw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const row = JSON.parse(t);
        if (!isPlainObject(row)) continue;
        if (row.project && row.project !== projectBase) continue;
        telemetrySessions += 1;
        telemetryCostUsd += Number(row.costUsd ?? row.cost_usd) || 0;
        cacheSavingsUsd += Number(row.cacheSavingsUsd ?? row.cache_savings_usd) || 0;
        agentHours += (Number(row.durationSec ?? row.agentSeconds) || 0) / 3600;
        sessionTokens += Number(row.tokensTotal ?? row.tokens_total ?? row.tokens) || 0;
        localControlPlaneTokens += Number(row.localTokensUsed || row.local_tokens || row.controlPlaneTokens) || 0;
        harnessTokensSaved += Number(row.estimatedHarnessTokensSaved || row.harnessTokensSaved || row.estimated_harness_tokens_saved) || 0;
        if (isPlainObject(row.tierTokens)) {
          for (const k of Object.keys(tierTokens)) {
            recordTier(k, row.tierTokens[k]);
          }
        }
      } catch { /* ignore malformed row */ }
    }
  }

  let decisionsLogged = 0;
  let rainmakerDecisionsLogged = 0;
  const decisionsRaw = readTextSafe(path.join(resolvedCwd, DECISIONS_FILE), MAX_INPUT_BYTES, DECISIONS_FILE, resolvedCwd);
  if (decisionsRaw) {
    for (const rawLine of decisionsRaw.split('\n')) {
      const m = /^\d{4}-\d{2}-\d{2}\s*\|\s*([a-z0-9-]+)\s*\|/i.exec(rawLine.trim());
      if (!m) continue;
      decisionsLogged += 1;
      if (m[1].toLowerCase() === 'rainmaker') rainmakerDecisionsLogged += 1;
    }
  }

  let localControlPlaneActive = false;
  let routingPreset = 'unset';
  let crossFamilyReview = false;
  const studioCfg = readJsonObjectSafe(path.join(crewConfigDir(env), 'studio-setup.json'), MAX_INPUT_BYTES, 'studio-setup.json');
  if (studioCfg && isPlainObject(studioCfg.routing)) {
    const routing = studioCfg.routing;
    const cp = isPlainObject(routing.controlPlane) ? routing.controlPlane : {};
    localControlPlaneActive = cp.kind === 'local-llm';
    routingPreset = sanitizeText(String(routing.workerPreset || 'unset'), 32) || 'unset';
    crossFamilyReview = routing.crossFamilyReview === true;
  }

  return {
    vibesTokens,
    vibesCostUsd: +vibesCostUsd.toFixed(4),
    linesAdded,
    linesRemoved,
    vibesVerified,
    vibesIncidents,
    telemetrySessions,
    telemetryCostUsd: +telemetryCostUsd.toFixed(4),
    cacheSavingsUsd: +cacheSavingsUsd.toFixed(2),
    agentHours: +agentHours.toFixed(2),
    sessionTokens,
    localControlPlaneTokens,
    harnessTokensSaved,
    tierTokens,
    localControlPlaneActive,
    routingPreset,
    crossFamilyReview,
    decisionsLogged,
    rainmakerDecisionsLogged,
  };
}

function computeDeliveryPace(scoredItems = [], telemetry = {}) {
  let delivered = 0;
  let approved = 0;
  let inProgress = 0;
  let pending = 0;
  let deferred = 0;
  let cut = 0;
  let churnCapped = 0;

  let deliveredEPatchHours = 0;
  let wipEPatchHours = 0;
  let churnWastedHours = 0;

  for (const item of scoredItems) {
    if (item.churnCapped) {
      churnCapped += 1;
      churnWastedHours += item.ePatchHours + (item.stuckMinutes / 60);
    }
    if (item.status === 'delivered' && !item.churnCapped && item.verifiedValue > 0) {
      delivered += 1;
      deliveredEPatchHours += item.ePatchHours;
    } else if (item.status === 'in_progress') {
      inProgress += 1;
      if (!item.churnCapped) wipEPatchHours += item.ePatchHours;
    } else if (item.status === 'approved') {
      approved += 1;
      if (!item.churnCapped) wipEPatchHours += item.ePatchHours;
    } else if (item.status === 'pending') {
      pending += 1;
      if (!item.churnCapped) wipEPatchHours += item.ePatchHours;
    } else if (item.status === 'deferred') {
      deferred += 1;
    } else if (item.status === 'cut') {
      cut += 1;
    }
  }

  const total = scoredItems.length;
  const activeScope = Math.max(0, total - deferred - cut) || total;
  const deliveryRate = activeScope > 0 ? +(delivered / activeScope).toFixed(4) : 0;
  const deliveryPercent = +(deliveryRate * 100).toFixed(1);
  const totalTrackedHours = +(deliveredEPatchHours + wipEPatchHours + churnWastedHours).toFixed(2);
  const cycleEfficiency = totalTrackedHours > 0 ? +(deliveredEPatchHours / totalTrackedHours).toFixed(4) : 0;
  const agentHours = Number(telemetry.agentHours) || 0;
  const deliveredPerHour = agentHours > 0 ? +(delivered / agentHours).toFixed(2) : null;

  return {
    total,
    activeScope,
    delivered,
    approved,
    inProgress,
    pending,
    deferred,
    cut,
    churnCapped,
    deliveryRate,
    deliveryPercent,
    deliveredEPatchHours: +deliveredEPatchHours.toFixed(2),
    wipEPatchHours: +wipEPatchHours.toFixed(2),
    churnWastedHours: +churnWastedHours.toFixed(2),
    cycleEfficiency,
    agentHours: +agentHours.toFixed(2),
    deliveredPerHour,
  };
}

function computeRoiMetrics(scoredItems = [], telemetry = {}, ledger = {}, overrides = {}) {
  const churnCappedItems = scoredItems.filter((it) => it.churnCapped);
  const deliveredItems = scoredItems.filter((it) => it.status === 'delivered' && !it.churnCapped && it.verifiedValue > 0);
  const verifiedValueTotal = +scoredItems.reduce((sum, it) => sum + it.verifiedValue, 0).toFixed(2);

  const totalTokens = overrides.totalTokens !== undefined
    ? overrides.totalTokens
    : (telemetry.vibesTokens || telemetry.sessionTokens || 0);
  const vvPerMillionTokens = totalTokens > 0
    ? +((verifiedValueTotal / totalTokens) * 1_000_000).toFixed(2)
    : 0;

  const totalSpendUsd = overrides.totalSpendUsd !== undefined
    ? overrides.totalSpendUsd
    : +((telemetry.vibesCostUsd || telemetry.telemetryCostUsd || 0)).toFixed(2);
  const budgetCapUsd = overrides.budgetCapUsd !== undefined
    ? overrides.budgetCapUsd
    : (Number(ledger.budgetCapUsd) || 25.0);
  const vvPerDollar = totalSpendUsd > 0
    ? +(verifiedValueTotal / totalSpendUsd).toFixed(2)
    : verifiedValueTotal;
  const costPerOutcomeUsd = deliveredItems.length > 0
    ? +(totalSpendUsd / deliveredItems.length).toFixed(2)
    : totalSpendUsd;

  return {
    invLlm07Enforced: true,
    maxReviewRounds: MAX_REVIEW_ROUNDS,
    stuckTimeoutMinutes: STUCK_TIMEOUT_MINUTES,
    churnCappedCount: churnCappedItems.length,
    churnCappedIds: churnCappedItems.map((it) => it.id),
    deliveredCount: deliveredItems.length,
    pendingCount: Math.max(0, scoredItems.length - deliveredItems.length),
    verifiedValueTotal,
    hasTokenTelemetry: totalTokens > 0,
    totalTokens,
    vvPerMillionTokens,
    totalSpendUsd,
    budgetCapUsd: +Number(budgetCapUsd).toFixed(2),
    withinBudget: totalSpendUsd <= budgetCapUsd,
    vvPerDollar,
    costPerOutcomeUsd,
    cacheSavingsUsd: telemetry.cacheSavingsUsd || 0,
    agentHours: overrides.agentHours !== undefined ? overrides.agentHours : (telemetry.agentHours || 0),
    linesAdded: telemetry.linesAdded || 0,
    linesRemoved: telemetry.linesRemoved || 0,
    vibesIncidents: telemetry.vibesIncidents || 0,
    localControlPlaneTokens: telemetry.localControlPlaneTokens || 0,
    harnessTokensSaved: telemetry.harnessTokensSaved || 0,
    tierTokens: telemetry.tierTokens || { leadSpec: 0, buildCode: 0, docsCopy: 0, opsChecksAndTriage: 0 },
    localControlPlaneActive: Boolean(telemetry.localControlPlaneActive),
    routingPreset: telemetry.routingPreset || 'unset',
    crossFamilyReview: Boolean(telemetry.crossFamilyReview),
    decisionsLogged: telemetry.decisionsLogged || 0,
    rainmakerDecisionsLogged: telemetry.rainmakerDecisionsLogged || 0,
  };
}

function buildFoundryPayload(scoredItems, cutline, pace, roi) {
  return {
    schemaVersion: 1,
    invLlm07: { maxReviewRounds: MAX_REVIEW_ROUNDS, stuckTimeoutMinutes: STUCK_TIMEOUT_MINUTES },
    cutRatio: cutline.cutRatio,
    totalTokens: roi.totalTokens,
    totalSpendUsd: roi.totalSpendUsd,
    budgetCapUsd: roi.budgetCapUsd,
    agentHours: pace.agentHours,
    items: scoredItems.map((it) => ({
      id: it.id,
      userImpact: it.userImpact,
      urgency: it.urgency,
      ePatchHours: it.ePatchHours,
      newBridges: it.newBridges,
      isSafeGateFailure: it.isSafeGateFailure,
      status: it.status,
      reviewRounds: it.reviewRounds,
      stuckMinutes: it.stuckMinutes,
      churnCapped: it.churnCapped,
      hasAcceptanceProof: it.hasAcceptanceProof,
    })),
  };
}

function invokeFoundryEvaluator(foundryInput, options = {}) {
  const env = options.env || process.env;
  const cwd = options.cwd || process.cwd();
  const crewBin = options.crewBin || findExecutableOnPath('crew', env);
  if (!crewBin) {
    return { ok: false, reason: 'crew-not-found' };
  }

  let inputJson;
  try {
    inputJson = JSON.stringify(foundryInput);
  } catch (err) {
    return { ok: false, reason: `input-serialize-error: ${err.message}` };
  }

  const spawnImpl = typeof options.spawnSync === 'function' ? options.spawnSync : spawnSync;
  const res = spawnImpl(
    crewBin,
    ['tool', 'run', 'valuescore_roi_calc', '--input-json', inputJson],
    {
      cwd,
      env: buildScrubbedEnv(env),
      encoding: 'utf8',
      shell: false,
      timeout: FOUNDRY_TIMEOUT_MS,
      maxBuffer: FOUNDRY_MAX_BUFFER,
      windowsHide: true,
    }
  );

  if (res.error) {
    return { ok: false, reason: `spawn-error: ${res.error.message}` };
  }
  if (res.status !== 0) {
    const errDetail = sanitizeText(String(res.stderr || res.stdout || ''), 120);
    return { ok: false, reason: `crew-exit-${res.status}${errDetail ? `: ${errDetail}` : ''}` };
  }

  const stdout = String(res.stdout || '').trim();
  if (!stdout) {
    return { ok: false, reason: 'empty-foundry-output' };
  }

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: 'invalid-foundry-json' };
  }

  const unwrapped = isPlainObject(parsed.output)
    ? parsed.output
    : (isPlainObject(parsed.result) ? parsed.result : parsed);

  if (!isPlainObject(unwrapped)) {
    return { ok: false, reason: 'foundry-output-not-object' };
  }
  return { ok: true, data: unwrapped };
}

function applyFoundryOverrides(localReport, foundryData) {
  const merged = {
    ...localReport,
    roi: { ...localReport.roi },
    pace: { ...localReport.pace },
  };

  if (Array.isArray(foundryData.items) && foundryData.items.length > 0) {
    const byId = new Map();
    for (const item of foundryData.items) {
      if (isPlainObject(item) && item.id) {
        byId.set(String(item.id), item);
      }
    }
    merged.items = localReport.items.map((localItem) => {
      const fItem = byId.get(localItem.id);
      if (!fItem) return localItem;
      const safePromoted = localItem.isSafeGateFailure;
      const valueScore = safePromoted
        ? 9999
        : (Number.isFinite(Number(fItem.valueScore)) ? +Number(fItem.valueScore).toFixed(2) : localItem.valueScore);
      const priority = safePromoted ? 'P0-MUST-FIX' : priorityFromScore(valueScore, false);
      const churnCapped = localItem.churnCapped || fItem.churnCapped === true;
      const verifiedValue = (!churnCapped && localItem.status === 'delivered' && localItem.hasAcceptanceProof)
        ? (Number.isFinite(Number(fItem.verifiedValue)) ? Math.min(9999, +Number(fItem.verifiedValue).toFixed(2)) : Math.min(9999, valueScore))
        : 0;
      return { ...localItem, valueScore, priority, churnCapped, verifiedValue };
    });
  }

  const verifiedValueTotal = +merged.items.reduce((sum, it) => sum + it.verifiedValue, 0).toFixed(2);
  merged.roi.verifiedValueTotal = verifiedValueTotal;
  merged.roi.vvPerMillionTokens = merged.roi.totalTokens > 0
    ? +((verifiedValueTotal / merged.roi.totalTokens) * 1_000_000).toFixed(2)
    : 0;
  merged.roi.vvPerDollar = merged.roi.totalSpendUsd > 0
    ? +(verifiedValueTotal / merged.roi.totalSpendUsd).toFixed(2)
    : verifiedValueTotal;

  const churnCappedItems = merged.items.filter((it) => it.churnCapped);
  merged.roi.churnCappedCount = churnCappedItems.length;
  merged.roi.churnCappedIds = churnCappedItems.map((it) => it.id);

  if (Number.isFinite(Number(foundryData.deliveryRate))) {
    merged.pace.deliveryRate = +Number(foundryData.deliveryRate).toFixed(4);
    merged.pace.deliveryPercent = +(merged.pace.deliveryRate * 100).toFixed(1);
  }
  return merged;
}

function evaluateWithEngine(inputData, telemetry, options = {}) {
  const engine = String(options.engine || 'auto').trim().toLowerCase();
  if (!VALID_ENGINES.has(engine)) {
    throw new Error(`Invalid --engine "${options.engine}": expected auto, foundry, or local`);
  }

  const overrides = inputData.inputOverrides || {};
  const scoredItems = scoreBacklog(inputData.items);
  const cutline = computeCutlineRankings(scoredItems, {
    cutRatio: overrides.cutRatio ?? options.cutRatio ?? DEFAULT_CUT_RATIO,
  });
  const effectiveTelemetry = {
    ...telemetry,
    ...(overrides.agentHours !== undefined ? { agentHours: overrides.agentHours } : {}),
  };
  const pace = computeDeliveryPace(scoredItems, effectiveTelemetry);
  const roi = computeRoiMetrics(scoredItems, effectiveTelemetry, inputData.ledger, overrides);

  const localReport = {
    ok: true,
    schemaVersion: 1,
    ledgerFound: Boolean(inputData.ledgerFound),
    ledgerSource: inputData.ledgerSource || 'none',
    items: scoredItems,
    cutline,
    pace,
    roi,
  };

  if (engine === 'local') {
    return {
      ...localReport,
      evaluatorSource: 'local-fallback',
      engineRequested: 'local',
      foundryFallback: false,
      foundryReason: 'engine-local',
    };
  }

  const foundryInput = buildFoundryPayload(scoredItems, cutline, pace, roi);
  const foundryRes = invokeFoundryEvaluator(foundryInput, options);

  if (foundryRes.ok) {
    const merged = applyFoundryOverrides(localReport, foundryRes.data);
    return {
      ...merged,
      evaluatorSource: 'crew-foundry',
      engineRequested: engine,
      foundryFallback: false,
      foundryTool: 'valuescore_roi_calc',
    };
  }

  if (engine === 'foundry') {
    const err = new Error(`Crew Foundry valuescore_roi_calc unavailable: ${foundryRes.reason}`);
    err.code = 'FOUNDRY_UNAVAILABLE';
    err.reason = foundryRes.reason;
    throw err;
  }

  return {
    ...localReport,
    evaluatorSource: 'local-fallback',
    engineRequested: 'auto',
    foundryFallback: true,
    foundryReason: foundryRes.reason,
  };
}

function selectModePayload(report, modes) {
  const activeModes = modes && modes.size > 0 ? modes : new Set(['roi']);
  const out = {
    ok: report.ok,
    schemaVersion: report.schemaVersion,
    evaluatorSource: report.evaluatorSource,
    engineRequested: report.engineRequested,
    foundryFallback: report.foundryFallback,
    ...(report.foundryReason ? { foundryReason: report.foundryReason } : {}),
    ...(report.foundryTool ? { foundryTool: report.foundryTool } : {}),
    modes: [...activeModes],
    ledgerFound: report.ledgerFound,
    ledgerSource: report.ledgerSource,
  };

  if (activeModes.has('score')) {
    out.items = report.items;
  }
  if (activeModes.has('cutline')) {
    out.cutline = report.cutline;
  }
  if (activeModes.has('pace')) {
    out.pace = report.pace;
  }
  if (activeModes.has('roi')) {
    out.roi = report.roi;
    if (!activeModes.has('pace')) out.pace = report.pace;
    if (!activeModes.has('cutline')) {
      out.cutlineSummary = {
        cutRatio: report.cutline.cutRatio,
        totalItems: report.cutline.totalItems,
        safeGatePromotedCount: report.cutline.safeGatePromotedCount,
        aboveCutlineCount: report.cutline.aboveCutlineCount,
        belowCutlineCount: report.cutline.belowCutlineCount,
        cutPercent: report.cutline.cutPercent,
      };
    }
    if (!activeModes.has('score') && report.items.length > 0) {
      out.items = report.items;
    }
  }
  return out;
}

function slimItem(item) {
  return {
    id: item.id,
    priority: item.priority,
    valueScore: item.valueScore,
    verifiedValue: item.verifiedValue,
    status: item.status,
    churnCapped: item.churnCapped,
  };
}

function buildCompactSummary(payload, outputPath, limit) {
  const summary = {
    ok: payload.ok,
    schemaVersion: payload.schemaVersion,
    evaluatorSource: payload.evaluatorSource,
    engineRequested: payload.engineRequested,
    foundryFallback: payload.foundryFallback,
    ...(payload.foundryReason ? { foundryReason: payload.foundryReason } : {}),
    modes: payload.modes,
    truncated: true,
    outputPath,
  };

  if (payload.roi) summary.roi = payload.roi;
  if (payload.pace) summary.pace = payload.pace;
  if (payload.cutlineSummary) summary.cutlineSummary = payload.cutlineSummary;

  if (payload.cutline) {
    summary.cutline = {
      cutRatio: payload.cutline.cutRatio,
      keepRatio: payload.cutline.keepRatio,
      totalItems: payload.cutline.totalItems,
      safeGatePromotedCount: payload.cutline.safeGatePromotedCount,
      aboveCutlineCount: payload.cutline.aboveCutlineCount,
      belowCutlineCount: payload.cutline.belowCutlineCount,
      cutPercent: payload.cutline.cutPercent,
      aboveCutline: limit > 0 ? payload.cutline.aboveCutline.slice(0, limit).map(slimItem) : [],
      belowCutline: limit > 0 ? payload.cutline.belowCutline.slice(0, limit).map(slimItem) : [],
    };
  }

  if (Array.isArray(payload.items)) {
    summary.totalItems = payload.items.length;
    summary.items = limit > 0 ? payload.items.slice(0, limit).map(slimItem) : [];
  }
  return summary;
}

function writeSpillFile(targetPath, payload, cwd) {
  const resolved = path.resolve(cwd, targetPath);
  const stopDir = resolveStopDir(resolved, cwd);
  writeAtomicNoFollow(resolved, JSON.stringify(payload, null, 2) + '\n', {
    label: 'ROI report output',
    mode: 0o600,
    dirMode: 0o700,
    stopDir,
  });
  return resolved;
}

function enforceBoundedJsonOutput(payload, options = {}) {
  const cwd = options.cwd || process.cwd();
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_STDOUT_BYTES;
  // Reserve 1 byte for trailing newline when printed to stdout.
  const jsonBudget = Math.max(128, maxBytes - 1);

  let wroteExplicitOut = false;
  if (options.outPath) {
    writeSpillFile(options.outPath, payload, cwd);
    wroteExplicitOut = true;
  }

  const directPayload = options.outPath
    ? { ...payload, truncated: false, outputPath: options.outPath }
    : payload;
  const directJson = JSON.stringify(directPayload);
  if (Buffer.byteLength(directJson, 'utf8') <= jsonBudget) {
    return {
      json: directJson,
      bytes: Buffer.byteLength(directJson, 'utf8'),
      truncated: false,
      outputPath: options.outPath || null,
      data: directPayload,
    };
  }

  const displayOutPath = options.outPath || path.join('.local', 'roi-report.json');
  if (!wroteExplicitOut) {
    writeSpillFile(displayOutPath, payload, cwd);
  }

  for (const limit of [8, 4, 2, 1, 0]) {
    const candidate = buildCompactSummary(payload, displayOutPath, limit);
    const json = JSON.stringify(candidate);
    if (Buffer.byteLength(json, 'utf8') <= jsonBudget) {
      return {
        json,
        bytes: Buffer.byteLength(json, 'utf8'),
        truncated: true,
        outputPath: displayOutPath,
        data: candidate,
      };
    }
  }

  const minimal = {
    ok: Boolean(payload.ok),
    evaluatorSource: payload.evaluatorSource || 'local-fallback',
    truncated: true,
    outputPath: displayOutPath,
    ...(payload.roi ? {
      verifiedValueTotal: payload.roi.verifiedValueTotal,
      vvPerMillionTokens: payload.roi.vvPerMillionTokens,
      churnCappedCount: payload.roi.churnCappedCount,
    } : {}),
  };
  const minimalJson = JSON.stringify(minimal);
  if (Buffer.byteLength(minimalJson, 'utf8') <= jsonBudget) {
    return {
      json: minimalJson,
      bytes: Buffer.byteLength(minimalJson, 'utf8'),
      truncated: true,
      outputPath: displayOutPath,
      data: minimal,
    };
  }

  const hardFallback = JSON.stringify({ ok: Boolean(payload.ok), truncated: true });
  return {
    json: hardFallback,
    bytes: Buffer.byteLength(hardFallback, 'utf8'),
    truncated: true,
    outputPath: displayOutPath,
    data: { ok: Boolean(payload.ok), truncated: true },
  };
}

function formatHumanSummary(report, outputPath = null) {
  const lines = [
    `RainMaker ROI Engine (${report.evaluatorSource}, engine=${report.engineRequested}${report.foundryFallback ? `, fallback=${report.foundryReason}` : ''})`,
  ];
  if (report.roi) {
    const r = report.roi;
    lines.push(
      `ROI: VV=${r.verifiedValueTotal} | VV/1M tok=${r.vvPerMillionTokens} (${r.totalTokens} tok) | Spend=$${r.totalSpendUsd}/$${r.budgetCapUsd} | VV/$=${r.vvPerDollar} | INV-LLM-07 churn-capped=${r.churnCappedCount}`
    );
  }
  if (report.pace) {
    const p = report.pace;
    lines.push(
      `Pace: ${p.delivered}/${p.activeScope} delivered (${p.deliveryPercent}%) | WIP=${p.approved + p.inProgress + p.pending} | CycleEff=${p.cycleEfficiency}`
    );
  }
  if (report.cutline) {
    const c = report.cutline;
    lines.push(
      `Cutline (80% cut): ${c.aboveCutlineCount} above (Safe P0=${c.safeGatePromotedCount}) | ${c.belowCutlineCount} cut/deferred (${c.cutPercent}%)`
    );
  }
  if (Array.isArray(report.items) && report.items.length > 0) {
    const top = report.items.slice(0, 5).map((it) => `${it.id}[${it.priority} score=${it.valueScore} vv=${it.verifiedValue}]`).join(', ');
    lines.push(`Top Scored: ${top}`);
  }
  if (outputPath) {
    lines.push(`Full report: ${outputPath}`);
  }
  return lines.join('\n').slice(0, MAX_STDOUT_BYTES - 1);
}

function parseCliArgs(argv = []) {
  const modes = new Set();
  let engine = 'auto';
  let inputPath = null;
  let outPath = null;
  let cwd = process.cwd();
  let json = false;
  let help = false;

  const takeValue = (arg, idx, flagName) => {
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), nextIdx: idx };
    if (idx + 1 >= argv.length) {
      throw new Error(`Missing value for ${flagName}`);
    }
    return { value: argv[idx + 1], nextIdx: idx + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--score') {
      modes.add('score');
    } else if (arg === '--cutline') {
      modes.add('cutline');
    } else if (arg === '--pace') {
      modes.add('pace');
    } else if (arg === '--roi') {
      modes.add('roi');
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--engine' || arg.startsWith('--engine=')) {
      const { value, nextIdx } = takeValue(arg, i, '--engine');
      i = nextIdx;
      const norm = String(value || '').trim().toLowerCase();
      if (!VALID_ENGINES.has(norm)) {
        throw new Error(`Invalid --engine "${value}": expected auto, foundry, or local`);
      }
      engine = norm;
    } else if (arg === '--input' || arg.startsWith('--input=')) {
      const { value, nextIdx } = takeValue(arg, i, '--input');
      i = nextIdx;
      if (!String(value || '').trim()) throw new Error('Missing value for --input');
      inputPath = value;
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      const { value, nextIdx } = takeValue(arg, i, '--out');
      i = nextIdx;
      if (!String(value || '').trim()) throw new Error('Missing value for --out');
      outPath = value;
    } else if (arg === '--cwd' || arg.startsWith('--cwd=')) {
      const { value, nextIdx } = takeValue(arg, i, '--cwd');
      i = nextIdx;
      if (!String(value || '').trim()) throw new Error('Missing value for --cwd');
      cwd = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (modes.size === 0) modes.add('roi');
  return { modes, engine, inputPath, outPath, cwd, json, help };
}

function cliHelpText() {
  return [
    'Usage: node engine/roi-calc.js [--score] [--cutline] [--pace] [--roi]',
    '  [--engine auto|foundry|local] [--input <path>] [--out <path>] [--cwd <path>] [--json]',
  ].join('\n');
}

function runCli(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    const wantsJson = argv.includes('--json');
    if (wantsJson) {
      process.stdout.write(JSON.stringify({ ok: false, error: err.message }) + '\n');
    } else {
      process.stderr.write(`${err.message}\n`);
    }
    return 2;
  }

  if (opts.help) {
    process.stdout.write(cliHelpText() + '\n');
    return 0;
  }

  try {
    const resolvedCwd = path.resolve(opts.cwd);
    const inputData = loadInputPayload(opts.inputPath, resolvedCwd, env);
    const telemetry = collectLocalTelemetry(resolvedCwd, env);
    const fullReport = evaluateWithEngine(inputData, telemetry, {
      cwd: resolvedCwd,
      env,
      engine: opts.engine,
    });
    const selected = selectModePayload(fullReport, opts.modes);
    const bounded = enforceBoundedJsonOutput(selected, {
      cwd: resolvedCwd,
      outPath: opts.outPath,
      maxBytes: MAX_STDOUT_BYTES,
    });

    if (opts.json) {
      process.stdout.write(bounded.json + '\n');
    } else {
      process.stdout.write(formatHumanSummary(bounded.data, bounded.outputPath) + '\n');
    }
    return 0;
  } catch (err) {
    if (opts.json) {
      const errOut = enforceBoundedJsonOutput(
        { ok: false, error: sanitizeText(err.message, 240), code: err.code || 'ROI_CALC_ERROR' },
        { maxBytes: MAX_STDOUT_BYTES }
      );
      process.stdout.write(errOut.json + '\n');
    } else {
      process.stderr.write(`${err.message}\n`);
    }
    return 1;
  }
}

if (require.main === module) {
  process.exit(runCli());
}

module.exports = {
  MAX_STDOUT_BYTES,
  MAX_INPUT_BYTES,
  MAX_TELEMETRY_BYTES,
  DEFAULT_CUT_RATIO,
  VALID_ENGINES,
  SCRUBBED_ENV_KEYS,
  buildScrubbedEnv,
  loadWorkspaceLedger,
  loadInputPayload,
  parseHoursStrict,
  normalizeItem,
  scoreBacklog,
  computeCutlineRankings,
  collectLocalTelemetry,
  computeDeliveryPace,
  computeRoiMetrics,
  buildFoundryPayload,
  invokeFoundryEvaluator,
  evaluateWithEngine,
  selectModePayload,
  enforceBoundedJsonOutput,
  formatHumanSummary,
  parseCliArgs,
  runCli,
};
