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
  RAINMAKER_INBOX_FILE,
  DECISIONS_FILE,
  FENCED_UNTRUSTED_RE,
  parseEPatchHours,
  isSafeGateProposal,
  priorityFromScore,
  isChurnCapped,
  findSensitiveIssue,
  stripSpoofedWireTags,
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
const {
  isEnclaveEnabled,
  loadModelPricingIndex,
} = require('./datasets');
const {
  encodeToon,
  capToonPayload,
  parseOutputFormatFlag,
} = require('./toon-format');

const MAX_STDOUT_BYTES = 8192;
const MAX_INPUT_BYTES = 2 * 1024 * 1024;
const MAX_TELEMETRY_BYTES = 4 * 1024 * 1024;
const LONG_CONTEXT_THRESHOLD = 200_000;
const MAX_INCIDENT_FILES = 1000;
const MAX_GLOB_PATTERN_LEN = 1024;
const DEFAULT_CUT_RATIO = 0.8;
const VALID_ENGINES = new Set(['auto', 'foundry', 'local']);
const VALID_STATUSES = new Set(['approved', 'in_progress', 'delivered', 'deferred', 'cut', 'pending']);
const CLOSED_INCIDENT_STATUSES = new Set(['resolved', 'closed', 'dismissed', 'remediated', 'fixed']);
const FOUNDRY_TIMEOUT_MS = 5000;
const FOUNDRY_MAX_BUFFER = 1024 * 1024;
const GIT_TIMEOUT_MS = 5000;
const GIT_MAX_BUFFER = 2 * 1024 * 1024;
const CLOSED_FAULT_STATUSES = new Set(['resolved', 'closed', 'dismissed', 'remediated', 'fixed', 'verified']);
const FAILING_GLASS_STATUSES = new Set(['fail', 'failed', 'failing', 'blocked', 'broken', 'red', 'error', 'unverified', 'missing']);
const LOCAL_MODEL_RE = /^(?:local|ollama|lmstudio|lm-studio|mlx|llama\.cpp|vllm)(?:\/|:|$)/i;
const FRONTIER_TIER_LABEL_RE = /\b(?:frontier|paid|opus|sonnet|haiku|claude|gemini|gpt-?5|gpt-?4|o1|o3|o4|pro|cloud)\b/i;
const LOCAL_TIER_LABEL_RE = /^(?:local|ollama|lmstudio|lm-studio|mlx|llama\.cpp|vllm|deterministic)(?:$|[\s/:_-]|(?=\d))/i;
const CANONICAL_TIER_MAP = Object.freeze({
  leadspec: 'leadSpec',
  lead_spec: 'leadSpec',
  buildcode: 'buildCode',
  build_code: 'buildCode',
  docscopy: 'docsCopy',
  docs_copy: 'docsCopy',
  opschecksandtriage: 'opsChecksAndTriage',
  ops_checks_and_triage: 'opsChecksAndTriage',
});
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
  'GIT_EXTERNAL_DIFF',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
]);
const SCRUBBED_ENV_SET = new Set(SCRUBBED_ENV_KEYS);

function buildScrubbedEnv(env = process.env) {
  const src = env && typeof env === 'object' ? env : {};
  const clean = {};
  for (const key of Object.keys(src)) {
    const upper = key.toUpperCase();
    if (SCRUBBED_ENV_SET.has(upper) || upper.startsWith('DYLD_') || upper.startsWith('LD_')) continue;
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

function isSymlinkOrSizeError(err) {
  return Boolean(
    err && (err.code === 'ELOOP' || err.code === 'SYMLINK_REFUSED' || err.code === 'PATH_TRAVERSAL_REFUSED' || /Refusing symlinked|Refusing non-regular|exceeds \d+ bytes/i.test(err.message || ''))
  );
}

function readTextSafe(filePath, maxBytes, label, stopDir = null, { strict = false, strictSymlink = false } = {}) {
  try {
    return readRegularFileBounded(filePath, maxBytes, label, stopDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    if (strict || (strictSymlink && isSymlinkOrSizeError(err))) throw err;
    return null;
  }
}

function readJsonObjectSafe(filePath, maxBytes, label, stopDir = null, { strict = false, strictSymlink = false } = {}) {
  try {
    return readPlainJsonObjectBounded(filePath, maxBytes, label, stopDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    if (strict || (strictSymlink && isSymlinkOrSizeError(err))) throw err;
    return null;
  }
}

function roundUsd(val) {
  const n = Number(val) || 0;
  if (n === 0) return 0;
  return n < 0.01 ? +n.toFixed(6) : +n.toFixed(4);
}

function isLocalModelName(model) {
  return typeof model === 'string' && LOCAL_MODEL_RE.test(model.trim());
}

function normalizeTierName(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const compact = trimmed.toLowerCase().replace(/[\s-]+/g, '_');
  return CANONICAL_TIER_MAP[compact] || '';
}

function extractRowModel(row) {
  if (!isPlainObject(row)) return '';
  const meta = isPlainObject(row.metadata) ? row.metadata : {};
  const raw = row.model || row.model_id || row.modelId || row.model_name || row.modelName ||
    meta.model || meta.model_id || meta.modelId || '';
  if (typeof raw !== 'string') return '';
  return sanitizeText(raw.trim(), 96);
}

function toNonNegInt(val) {
  if (val === undefined || val === null || val === '') return 0;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function extractRowTokens(row) {
  if (!isPlainObject(row)) {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 };
  }
  const inputTokens = toNonNegInt(row.input_tokens ?? row.inputTokens ?? row.prompt_tokens ?? row.promptTokens);
  const outputTokens = toNonNegInt(row.output_tokens ?? row.outputTokens ?? row.completion_tokens ?? row.completionTokens);
  const cacheReadTokens = toNonNegInt(
    row.cache_read_tokens ?? row.cacheReadTokens ?? row.cache_read_input_tokens ?? row.cacheReadInputTokens ?? row.cached_tokens ?? row.cachedTokens
  );
  const cacheWriteTokens = toNonNegInt(
    row.cache_write_tokens ?? row.cacheWriteTokens ?? row.cache_creation_input_tokens ?? row.cacheCreationInputTokens
  );
  const explicitTotal = toNonNegInt(row.tokens_total ?? row.tokensTotal ?? row.tokens);
  const granularSum = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = explicitTotal > 0 ? explicitTotal : granularSum;
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens };
}

function extractReportedCost(row) {
  if (!isPlainObject(row)) return { hasReported: false, value: 0 };
  const raw = row.cost_usd ?? row.costUsd;
  if (raw === undefined || raw === null || raw === '') return { hasReported: false, value: 0 };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return { hasReported: false, value: 0 };
  return { hasReported: true, value: n };
}

function createModelPricingResolver(env = process.env) {
  let synced = false;
  let status = 'unsynced';
  let version = null;
  let errorCode = null;
  let pricingIndex = null;

  try {
    pricingIndex = loadModelPricingIndex({ env });
    synced = Boolean(pricingIndex && pricingIndex.synced);
    status = synced ? 'verified' : 'unsynced';
    version = pricingIndex && pricingIndex.version ? pricingIndex.version : null;
  } catch (err) {
    if (err && (err.code === 'SYMLINK_REFUSED' || err.code === 'PATH_TRAVERSAL_REFUSED')) {
      throw err;
    }
    if (err && (err.code === 'CHECKSUM_MISMATCH' || err.code === 'MANIFEST_INVALID')) {
      synced = false;
      status = 'tampered';
      errorCode = err.code;
    } else {
      synced = false;
      status = 'unavailable';
      errorCode = (err && err.code) || 'DATASET_UNAVAILABLE';
    }
  }

  const cache = new Map();

  function lookup(modelName) {
    const requested = typeof modelName === 'string' ? modelName.trim() : '';
    if (!synced || !pricingIndex || !requested) {
      return {
        found: false,
        synced,
        pricingSource: synced ? 'litellm-model-pricing' : 'unavailable',
        version,
        model: requested || null,
        pricing: null,
      };
    }
    const cacheKey = requested.toLowerCase();
    if (cache.has(cacheKey)) {
      return cache.get(cacheKey);
    }

    const res = pricingIndex.lookup(requested);
    cache.set(cacheKey, res);
    return res;
  }

  return {
    get synced() { return synced; },
    get status() { return status; },
    get version() { return version; },
    get errorCode() { return errorCode; },
    lookup,
  };
}

function estimateTokenCostUsd(tokensObj = {}, pricing = null) {
  if (!isPlainObject(pricing)) {
    return { computable: false, costUsd: 0, cacheSavingsUsd: 0, pricingTier: 'standard' };
  }
  const baseHasIn = pricing.inputCostPerToken !== null && Number.isFinite(Number(pricing.inputCostPerToken));
  const baseHasOut = pricing.outputCostPerToken !== null && Number.isFinite(Number(pricing.outputCostPerToken));
  const hasAboveIn = pricing.inputCostPerTokenAbove200k !== null && Number.isFinite(Number(pricing.inputCostPerTokenAbove200k));
  const hasAboveOut = pricing.outputCostPerTokenAbove200k !== null && Number.isFinite(Number(pricing.outputCostPerTokenAbove200k));
  if (!baseHasIn && !baseHasOut && !hasAboveIn && !hasAboveOut) {
    return { computable: false, costUsd: 0, cacheSavingsUsd: 0, pricingTier: 'standard' };
  }

  const baseIn = baseHasIn
    ? Number(pricing.inputCostPerToken)
    : (baseHasOut ? Number(pricing.outputCostPerToken) : Number(pricing.inputCostPerTokenAbove200k));
  const baseOut = baseHasOut
    ? Number(pricing.outputCostPerToken)
    : (baseHasIn ? Number(pricing.inputCostPerToken) : Number(pricing.outputCostPerTokenAbove200k));
  const baseHasCacheRead = pricing.cacheReadCostPerToken !== null && Number.isFinite(Number(pricing.cacheReadCostPerToken));
  const baseHasCacheWrite = pricing.cacheWriteCostPerToken !== null && Number.isFinite(Number(pricing.cacheWriteCostPerToken));
  const hasAboveCacheRead = pricing.cacheReadCostPerTokenAbove200k !== null && Number.isFinite(Number(pricing.cacheReadCostPerTokenAbove200k));
  const hasAboveCacheWrite = pricing.cacheWriteCostPerTokenAbove200k !== null && Number.isFinite(Number(pricing.cacheWriteCostPerTokenAbove200k));
  const hasAbove200kRate = hasAboveIn || hasAboveOut || hasAboveCacheRead || hasAboveCacheWrite;

  const inputTokens = toNonNegInt(tokensObj.inputTokens);
  const outputTokens = toNonNegInt(tokensObj.outputTokens);
  const cacheReadTokens = toNonNegInt(tokensObj.cacheReadTokens);
  const cacheWriteTokens = toNonNegInt(tokensObj.cacheWriteTokens);
  const totalTokens = toNonNegInt(tokensObj.totalTokens);

  const hasGranular = inputTokens > 0 || outputTokens > 0 || cacheReadTokens > 0 || cacheWriteTokens > 0;
  const promptContextTokens = hasGranular
    ? (inputTokens + cacheReadTokens + cacheWriteTokens)
    : Math.floor(totalTokens * 0.75);
  const useAbove200k = promptContextTokens > LONG_CONTEXT_THRESHOLD;

  const pIn = (useAbove200k && hasAboveIn) ? Number(pricing.inputCostPerTokenAbove200k) : baseIn;
  const pOut = (useAbove200k && hasAboveOut) ? Number(pricing.outputCostPerTokenAbove200k) : baseOut;
  const pCacheRead = useAbove200k
    ? (hasAboveCacheRead
        ? Number(pricing.cacheReadCostPerTokenAbove200k)
        : (baseHasCacheRead ? Number(pricing.cacheReadCostPerToken) : pIn))
    : (baseHasCacheRead ? Number(pricing.cacheReadCostPerToken) : pIn);
  const pCacheWrite = useAbove200k
    ? (hasAboveCacheWrite
        ? Number(pricing.cacheWriteCostPerTokenAbove200k)
        : (baseHasCacheWrite ? Number(pricing.cacheWriteCostPerToken) : pIn))
    : (baseHasCacheWrite ? Number(pricing.cacheWriteCostPerToken) : pIn);

  let costUsd = 0;
  let cacheSavingsUsd = 0;
  if (hasGranular) {
    costUsd = inputTokens * pIn + outputTokens * pOut + cacheReadTokens * pCacheRead + cacheWriteTokens * pCacheWrite;
    if (cacheReadTokens > 0 && pIn > pCacheRead) {
      cacheSavingsUsd = cacheReadTokens * (pIn - pCacheRead);
    }
  } else if (totalTokens > 0) {
    const blended = (baseHasIn && baseHasOut) || (useAbove200k && hasAboveIn && hasAboveOut)
      ? (0.75 * pIn + 0.25 * pOut)
      : pIn;
    costUsd = totalTokens * blended;
  }

  return {
    computable: true,
    costUsd: +costUsd.toFixed(10),
    cacheSavingsUsd: +cacheSavingsUsd.toFixed(10),
    pricingTier: (useAbove200k && hasAbove200kRate) ? 'above_200k' : 'standard',
  };
}

function priceTelemetryRow(row, pricingResolver) {
  const model = extractRowModel(row);
  const tokens = extractRowTokens(row);
  const reported = extractReportedCost(row);
  const isLocal = Boolean(
    isPlainObject(row) && (row.is_local === true || row.isLocal === true || row.local === true || isLocalModelName(model))
  );

  if (isLocal) {
    return {
      model,
      isLocal: true,
      tokens,
      costUsd: 0,
      cacheSavingsUsd: 0,
      pricingSource: 'local',
      matchedPricing: null,
    };
  }

  if (pricingResolver && pricingResolver.synced && model) {
    const res = pricingResolver.lookup(model);
    if (res && res.found && res.pricing) {
      const est = estimateTokenCostUsd(tokens, res.pricing);
      if (est.computable) {
        return {
          model: res.model || model,
          isLocal: false,
          tokens,
          costUsd: est.costUsd,
          cacheSavingsUsd: est.cacheSavingsUsd,
          pricingSource: 'litellm-model-pricing',
          matchedPricing: res.pricing,
        };
      }
    }
  }

  if (reported.hasReported) {
    return {
      model,
      isLocal: false,
      tokens,
      costUsd: reported.value,
      cacheSavingsUsd: 0,
      pricingSource: 'reported',
      matchedPricing: null,
    };
  }

  return {
    model,
    isLocal: false,
    tokens,
    costUsd: 0,
    cacheSavingsUsd: 0,
    pricingSource: 'unavailable',
    matchedPricing: null,
  };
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

function readWorkspaceStoreStrictSymlink(filePath, maxBytes, label, stopDir = null, { strictJson = false } = {}) {
  try {
    return readPlainJsonObjectBounded(filePath, maxBytes, label, stopDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    if (err && (err.code === 'ELOOP' || /Refusing symlinked|Refusing non-regular|exceeds \d+ bytes/i.test(err.message))) {
      throw err;
    }
    if (strictJson) throw err;
    return { __parseError: sanitizeText(err.message, 160) };
  }
}

function readRawWorkspaceLedger(cwd = process.cwd(), env = process.env) {
  const resolvedCwd = path.resolve(cwd);
  const localPath = localLedgerFile(resolvedCwd, env);
  const localCfg = readWorkspaceStoreStrictSymlink(localPath, MAX_INPUT_BYTES, 'local RainMaker ledger', null, { strictJson: false });
  if (localCfg && !localCfg.__parseError && localCfg.shared === false) {
    return {
      rawLedger: localCfg,
      ledger: sanitizeLedger(localCfg, env),
      ledgerFound: true,
      ledgerSource: 'local',
    };
  }

  const sharedPath = sharedLedgerFile(resolvedCwd);
  const sharedCfg = readWorkspaceStoreStrictSymlink(sharedPath, MAX_INPUT_BYTES, RAINMAKER_FILE, resolvedCwd, { strictJson: true });
  if (sharedCfg) {
    return {
      rawLedger: sharedCfg,
      ledger: sanitizeLedger(sharedCfg, env),
      ledgerFound: true,
      ledgerSource: 'shared',
    };
  }
  return {
    rawLedger: {},
    ledger: sanitizeLedger({}, env),
    ledgerFound: false,
    ledgerSource: 'none',
  };
}

function validateGitRef(ref) {
  if (typeof ref !== 'string') {
    throw new Error('Invalid --base git ref: must be a non-empty string');
  }
  const trimmed = ref.trim();
  if (!trimmed) {
    throw new Error('Invalid --base git ref: empty value');
  }
  if (trimmed.startsWith('-')) {
    throw new Error(`Invalid --base git ref "${trimmed}": leading '-' is not allowed`);
  }
  if (/[\x00-\x1f\x7f\s]/.test(trimmed) || trimmed.includes('..') || trimmed.includes(':')) {
    throw new Error(`Invalid --base git ref "${trimmed}": contains disallowed whitespace, control chars, '..', or ':'`);
  }
  return trimmed;
}

function runGit(args, options = {}) {
  const cwd = options.cwd || process.cwd();
  const env = options.env || process.env;
  const gitBin = options.gitBin || 'git';
  const spawnImpl = typeof options.spawnSync === 'function' ? options.spawnSync : spawnSync;
  return spawnImpl(gitBin, args, {
    cwd,
    env: buildScrubbedEnv(env),
    encoding: 'utf8',
    shell: false,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    windowsHide: true,
  });
}

function extractOverrides(obj) {
  if (!isPlainObject(obj)) return {};
  const overrides = {};
  const rawTokens = obj.totalTokens ?? obj.tokensTotal ?? obj.tokens;
  if (rawTokens !== undefined && Number.isFinite(Number(rawTokens))) {
    overrides.totalTokens = Math.max(0, Number(rawTokens));
  }
  const inputTokens = toNonNegInt(obj.inputTokens ?? obj.input_tokens ?? obj.promptTokens ?? obj.prompt_tokens);
  if (inputTokens > 0) overrides.inputTokens = inputTokens;
  const outputTokens = toNonNegInt(obj.outputTokens ?? obj.output_tokens ?? obj.completionTokens ?? obj.completion_tokens);
  if (outputTokens > 0) overrides.outputTokens = outputTokens;
  const cacheReadTokens = toNonNegInt(
    obj.cacheReadTokens ?? obj.cache_read_tokens ?? obj.cacheReadInputTokens ?? obj.cache_read_input_tokens ?? obj.cachedTokens ?? obj.cached_tokens
  );
  if (cacheReadTokens > 0) overrides.cacheReadTokens = cacheReadTokens;
  const cacheWriteTokens = toNonNegInt(
    obj.cacheWriteTokens ?? obj.cache_write_tokens ?? obj.cacheCreationInputTokens ?? obj.cache_creation_input_tokens
  );
  if (cacheWriteTokens > 0) overrides.cacheWriteTokens = cacheWriteTokens;
  const model = extractRowModel(obj);
  if (model) overrides.model = model;
  if (Array.isArray(obj.usage)) {
    const usageRows = obj.usage.filter(isPlainObject);
    if (usageRows.length > 0) overrides.usage = usageRows;
  }
  const rawSpend = obj.totalSpendUsd ?? obj.costUsd ?? obj.cost_usd;
  if (rawSpend !== undefined && Number.isFinite(Number(rawSpend))) {
    overrides.totalSpendUsd = Math.max(0, roundUsd(Number(rawSpend)));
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
  const rawSummaryText = String(src.summary || src.title || '');
  const untrusted = (
    src.untrustedData === true ||
    src.untrusted === true ||
    String(src.kind || '').trim().toLowerCase() === 'cross_effort_sync' ||
    FENCED_UNTRUSTED_RE.test(rawSummaryText)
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

function countOpenIncidentsSafe(resolvedCwd, options = {}) {
  const strictSymlink = Boolean(options && options.strictSymlink);
  const isSymlinkError = (err) => Boolean(
    err && (err.code === 'ELOOP' || /Refusing symlinked|Refusing non-regular|exceeds \d+ bytes/i.test(err.message || ''))
  );
  const incidentsDir = path.join(resolvedCwd, '.ai-audit', 'incidents');
  try {
    assertNoAncestorSymlinks(incidentsDir, 'incidents directory', resolvedCwd);
    const dirStat = fs.lstatSync(incidentsDir);
    if (dirStat.isSymbolicLink()) {
      if (strictSymlink) {
        throw new Error(`Refusing symlinked incidents directory: ${incidentsDir}`);
      }
      return 0;
    }
    if (!dirStat.isDirectory()) return 0;
  } catch (err) {
    if (err && err.code === 'ENOENT') return 0;
    if (strictSymlink && isSymlinkError(err)) throw err;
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
    entries = fs.readdirSync(incidentsDir, { withFileTypes: true }).slice(0, MAX_INCIDENT_FILES);
  } catch (err) {
    if (strictSymlink && isSymlinkError(err)) throw err;
    return 0;
  }

  for (const ent of entries) {
    if (ent.name.startsWith('.') || ent.name.endsWith('.tmp')) continue;
    const fp = path.join(incidentsDir, ent.name);
    if (ent.isSymbolicLink()) {
      if (strictSymlink) {
        throw new Error(`Refusing symlinked incident file: ${fp}`);
      }
      continue;
    }
    if (!ent.isFile()) continue;
    if (ent.name.endsWith('.jsonl')) {
      const raw = readTextSafe(fp, MAX_TELEMETRY_BYTES, 'incident JSONL', resolvedCwd, { strict: strictSymlink });
      if (!raw) continue;
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          if (isOpenRecord(JSON.parse(trimmed))) count += 1;
        } catch { /* ignore malformed line */ }
      }
    } else if (ent.name.endsWith('.json')) {
      const raw = readTextSafe(fp, MAX_TELEMETRY_BYTES, 'incident JSON', resolvedCwd, { strict: strictSymlink });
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
      } catch (err) {
        if (strictSymlink && isSymlinkError(err)) throw err;
      }
    }
  }
  return count;
}

function readStudioRoutingSanitized(env = process.env) {
  const studioPath = path.join(crewConfigDir(env), 'studio-setup.json');
  const studioCfg = readWorkspaceStoreStrictSymlink(studioPath, MAX_INPUT_BYTES, 'studio-setup.json', null, { strictJson: false });
  if (!studioCfg || studioCfg.__parseError || !isPlainObject(studioCfg.routing)) {
    return {
      configured: Boolean(studioCfg && !studioCfg.__parseError),
      localControlPlaneActive: false,
      controlPlaneKind: 'unset',
      controlPlaneProvider: null,
      workerPreset: 'unset',
      crossFamilyReview: false,
      taskTiers: {
        leadSpec: null,
        buildCode: null,
        docsCopy: null,
        opsChecksAndTriage: null,
      },
      opsTierConfiguredLocal: false,
    };
  }
  const routing = studioCfg.routing;
  const cp = isPlainObject(routing.controlPlane) ? routing.controlPlane : {};
  const rawTiers = isPlainObject(routing.taskTiers) ? routing.taskTiers : {};
  const sanitizeTierLabel = (val) => {
    if (typeof val !== 'string' || !val.trim()) return null;
    const cleaned = sanitizeText(val.trim(), 48);
    return cleaned || null;
  };
  const taskTiers = {
    leadSpec: sanitizeTierLabel(rawTiers.leadSpec),
    buildCode: sanitizeTierLabel(rawTiers.buildCode),
    docsCopy: sanitizeTierLabel(rawTiers.docsCopy),
    opsChecksAndTriage: sanitizeTierLabel(rawTiers.opsChecksAndTriage),
  };
  const controlPlaneKind = sanitizeText(String(cp.kind || 'unset'), 32) || 'unset';
  const controlPlaneProvider = cp.provider ? sanitizeText(String(cp.provider), 32) : null;
  const localControlPlaneActive = controlPlaneKind === 'local-llm';
  const opsLabel = String(taskTiers.opsChecksAndTriage || '').trim().toLowerCase();
  const opsTierConfiguredLocal = Boolean(
    localControlPlaneActive && (!opsLabel || LOCAL_TIER_LABEL_RE.test(opsLabel) || !FRONTIER_TIER_LABEL_RE.test(opsLabel))
  );

  return {
    configured: true,
    localControlPlaneActive,
    controlPlaneKind,
    controlPlaneProvider,
    workerPreset: sanitizeText(String(routing.workerPreset || 'unset'), 32) || 'unset',
    crossFamilyReview: routing.crossFamilyReview === true,
    taskTiers,
    opsTierConfiguredLocal,
  };
}

function recordPricedModel(modelMap, priced) {
  if (!priced || priced.pricingSource !== 'litellm-model-pricing' || !priced.model) return;
  const key = priced.model.toLowerCase();
  const existing = modelMap.get(key) || {
    model: priced.model,
    provider: priced.matchedPricing ? priced.matchedPricing.provider : null,
    inputCostPerToken: priced.matchedPricing ? priced.matchedPricing.inputCostPerToken : null,
    outputCostPerToken: priced.matchedPricing ? priced.matchedPricing.outputCostPerToken : null,
    tokens: 0,
    spendUsd: 0,
  };
  existing.tokens += priced.tokens ? priced.tokens.totalTokens : 0;
  existing.spendUsd += Number(priced.costUsd) || 0;
  modelMap.set(key, existing);
}

function collectLocalTelemetry(cwd = process.cwd(), env = process.env, options = {}) {
  const resolvedCwd = path.resolve(cwd);
  const projectBase = path.basename(resolvedCwd);
  const pricingResolver = options.pricingResolver || createModelPricingResolver(env);

  let vibesTokens = 0;
  let vibesCostUsd = 0;
  let vibesCacheSavingsUsd = 0;
  let vibesDatasetPricedRows = 0;
  let vibesReportedRows = 0;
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
  const modelBreakdown = new Map();

  const recordTier = (tierRaw, count) => {
    const n = Number(count) || 0;
    if (n <= 0) return;
    const key = normalizeTierName(tierRaw);
    if (key && Object.prototype.hasOwnProperty.call(tierTokens, key)) {
      tierTokens[key] += n;
    }
  };

  const annPath = path.join(resolvedCwd, '.ai-audit', 'annotations.jsonl');
  const annRaw = readTextSafe(annPath, MAX_TELEMETRY_BYTES, 'VIBES annotations', resolvedCwd, { strictSymlink: true });
  if (annRaw) {
    for (const line of annRaw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const row = JSON.parse(t);
        if (!isPlainObject(row)) continue;
        const priced = priceTelemetryRow(row, pricingResolver);
        const rowTokens = priced.tokens.totalTokens;
        const rowCost = priced.costUsd;
        vibesTokens += rowTokens;
        vibesCostUsd += rowCost;
        vibesCacheSavingsUsd += priced.cacheSavingsUsd;
        if (priced.pricingSource === 'litellm-model-pricing') {
          vibesDatasetPricedRows += 1;
          recordPricedModel(modelBreakdown, priced);
        } else if (priced.pricingSource === 'reported') {
          vibesReportedRows += 1;
        }
        linesAdded += Number(row.lines_added ?? row.linesAdded) || 0;
        linesRemoved += Number(row.lines_removed ?? row.linesRemoved) || 0;
        if (row.verified) vibesVerified += 1;
        const explicitLocal = Number(row.local_tokens || row.localTokensUsed || row.control_plane_tokens) || 0;
        const rowTier = row.task_tier || row.taskTier || row.tier || '';
        const canonTier = normalizeTierName(rowTier);
        if (explicitLocal > 0) {
          localControlPlaneTokens += explicitLocal;
        } else if ((priced.isLocal || canonTier === 'opsChecksAndTriage') && rowCost === 0 && rowTokens > 0) {
          localControlPlaneTokens += rowTokens;
        }
        harnessTokensSaved += Number(row.estimated_harness_tokens_saved || row.estimatedHarnessTokensSaved || row.harness_tokens_saved) || 0;
        recordTier(canonTier, explicitLocal > 0 && canonTier === 'opsChecksAndTriage' ? explicitLocal : rowTokens);
      } catch { /* ignore malformed row */ }
    }
  }

  const vibesIncidents = countOpenIncidentsSafe(resolvedCwd);

  let telemetrySessions = 0;
  let telemetryCostUsd = 0;
  let sessionDatasetPricedRows = 0;
  let sessionReportedRows = 0;
  let cacheSavingsUsd = vibesCacheSavingsUsd;
  let agentHours = 0;
  let sessionTokens = 0;

  for (const ns of ['rainmaker', 'neckbeard']) {
    const sessPath = path.join(configBase(env), ns, 'telemetry', 'sessions.jsonl');
    const sessRaw = readTextSafe(sessPath, MAX_TELEMETRY_BYTES, `${ns} telemetry sessions`, null, { strictSymlink: true });
    if (!sessRaw) continue;
    for (const line of sessRaw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const row = JSON.parse(t);
        if (!isPlainObject(row)) continue;
        if (row.project && row.project !== projectBase) continue;
        const priced = priceTelemetryRow(row, pricingResolver);
        telemetrySessions += 1;
        telemetryCostUsd += priced.costUsd;
        const rowCache = Number(row.cacheSavingsUsd ?? row.cache_savings_usd) || 0;
        cacheSavingsUsd += Math.max(rowCache, priced.cacheSavingsUsd);
        agentHours += (Number(row.durationSec ?? row.agentSeconds) || 0) / 3600;
        sessionTokens += priced.tokens.totalTokens;
        if (priced.pricingSource === 'litellm-model-pricing') {
          sessionDatasetPricedRows += 1;
          recordPricedModel(modelBreakdown, priced);
        } else if (priced.pricingSource === 'reported') {
          sessionReportedRows += 1;
        }
        localControlPlaneTokens += Number(row.localTokensUsed || row.local_tokens || row.controlPlaneTokens) || 0;
        harnessTokensSaved += Number(row.estimatedHarnessTokensSaved || row.harnessTokensSaved || row.estimated_harness_tokens_saved) || 0;
        if (isPlainObject(row.tierTokens)) {
          for (const [rawK, val] of Object.entries(row.tierTokens)) {
            recordTier(rawK, val);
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

  const studioRouting = readStudioRoutingSanitized(env);
  const hasDatasetPricing = vibesDatasetPricedRows > 0 || sessionDatasetPricedRows > 0;
  const hasReportedPricing = vibesReportedRows > 0 || sessionReportedRows > 0 || vibesCostUsd > 0 || telemetryCostUsd > 0;
  const pricingSource = hasDatasetPricing
    ? 'litellm-model-pricing'
    : (hasReportedPricing ? 'reported' : 'unavailable');

  return {
    vibesTokens,
    vibesCostUsd: roundUsd(vibesCostUsd),
    linesAdded,
    linesRemoved,
    vibesVerified,
    vibesIncidents,
    telemetrySessions,
    telemetryCostUsd: roundUsd(telemetryCostUsd),
    cacheSavingsUsd: roundUsd(cacheSavingsUsd),
    agentHours: +agentHours.toFixed(2),
    sessionTokens,
    localControlPlaneTokens,
    harnessTokensSaved,
    tierTokens,
    localControlPlaneActive: studioRouting.localControlPlaneActive,
    routingPreset: studioRouting.workerPreset,
    crossFamilyReview: studioRouting.crossFamilyReview,
    decisionsLogged,
    rainmakerDecisionsLogged,
    pricingSource,
    pricingDatasetSynced: pricingResolver.synced,
    pricingDatasetVersion: pricingResolver.version,
    pricingDatasetStatus: pricingResolver.status,
    pricedModels: [...modelBreakdown.values()].map((m) => ({ ...m, spendUsd: roundUsd(m.spendUsd) })),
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
    : (overrides.overrideTokensTotal !== undefined
        ? overrides.overrideTokensTotal
        : (telemetry.vibesTokens || telemetry.sessionTokens || 0));
  const vvPerMillionTokens = totalTokens > 0
    ? +((verifiedValueTotal / totalTokens) * 1_000_000).toFixed(2)
    : 0;

  const totalSpendUsd = overrides.totalSpendUsd !== undefined
    ? roundUsd(overrides.totalSpendUsd)
    : (overrides.datasetComputedSpendUsd !== undefined
        ? roundUsd(overrides.datasetComputedSpendUsd)
        : roundUsd(telemetry.vibesCostUsd || telemetry.telemetryCostUsd || 0));
  const budgetCapUsd = overrides.budgetCapUsd !== undefined
    ? overrides.budgetCapUsd
    : (Number(ledger.budgetCapUsd) || 25.0);
  const vvPerDollar = totalSpendUsd > 0
    ? +(verifiedValueTotal / totalSpendUsd).toFixed(2)
    : verifiedValueTotal;
  const costPerOutcomeUsd = deliveredItems.length > 0
    ? +(totalSpendUsd / deliveredItems.length).toFixed(2)
    : totalSpendUsd;

  let pricingSource = 'unavailable';
  if (overrides.pricingSource === 'litellm-model-pricing') {
    pricingSource = 'litellm-model-pricing';
  } else if (overrides.totalSpendUsd !== undefined) {
    pricingSource = 'reported';
  } else if (telemetry.pricingSource === 'litellm-model-pricing') {
    pricingSource = 'litellm-model-pricing';
  } else if (telemetry.pricingSource === 'reported' || totalSpendUsd > 0) {
    pricingSource = 'reported';
  }

  const pricedModels = Array.isArray(overrides.pricedModels) && overrides.pricedModels.length > 0
    ? overrides.pricedModels
    : (Array.isArray(telemetry.pricedModels) ? telemetry.pricedModels : []);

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
    pricingSource,
    pricingDatasetSynced: Boolean(overrides.pricingDatasetSynced ?? telemetry.pricingDatasetSynced),
    pricingDatasetVersion: overrides.pricingDatasetVersion ?? telemetry.pricingDatasetVersion ?? null,
    pricingDatasetStatus: overrides.pricingDatasetStatus || telemetry.pricingDatasetStatus || 'unsynced',
    pricedModels,
    cacheSavingsUsd: overrides.overrideCacheSavingsUsd !== undefined ? overrides.overrideCacheSavingsUsd : (telemetry.cacheSavingsUsd || 0),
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

function resolveInputOverridesPricing(overrides = {}, env = process.env, existingResolver = null) {
  const hasUsage = Array.isArray(overrides.usage) && overrides.usage.length > 0;
  const hasModel = Boolean(overrides.model);
  if (overrides.totalSpendUsd !== undefined || (!hasUsage && !hasModel)) {
    return overrides;
  }

  const resolver = existingResolver || createModelPricingResolver(env);
  if (!resolver.synced) {
    return {
      ...overrides,
      pricingDatasetSynced: false,
      pricingDatasetVersion: resolver.version,
      pricingDatasetStatus: resolver.status,
    };
  }

  const rows = hasUsage
    ? overrides.usage
    : [{
        model: overrides.model,
        inputTokens: overrides.inputTokens || 0,
        outputTokens: overrides.outputTokens || 0,
        cacheReadTokens: overrides.cacheReadTokens || 0,
        cacheWriteTokens: overrides.cacheWriteTokens || 0,
        tokensTotal: overrides.totalTokens || 0,
      }];

  let computedSpend = 0;
  let computedCacheSavings = 0;
  let computedTokens = 0;
  let datasetPricedCount = 0;
  const modelMap = new Map();

  for (const row of rows) {
    const priced = priceTelemetryRow(row, resolver);
    computedTokens += priced.tokens.totalTokens;
    computedSpend += priced.costUsd;
    computedCacheSavings += priced.cacheSavingsUsd;
    if (priced.pricingSource === 'litellm-model-pricing') {
      datasetPricedCount += 1;
      recordPricedModel(modelMap, priced);
    }
  }

  if (datasetPricedCount === 0) {
    return {
      ...overrides,
      pricingDatasetSynced: resolver.synced,
      pricingDatasetVersion: resolver.version,
      pricingDatasetStatus: resolver.status,
    };
  }

  return {
    ...overrides,
    ...(overrides.totalTokens === undefined && computedTokens > 0 ? { overrideTokensTotal: computedTokens } : {}),
    datasetComputedSpendUsd: roundUsd(computedSpend),
    overrideCacheSavingsUsd: roundUsd(computedCacheSavings),
    pricingSource: 'litellm-model-pricing',
    pricingDatasetSynced: resolver.synced,
    pricingDatasetVersion: resolver.version,
    pricingDatasetStatus: resolver.status,
    pricedModels: [...modelMap.values()].map((m) => ({ ...m, spendUsd: roundUsd(m.spendUsd) })),
  };
}

function evaluateWithEngine(inputData, telemetry, options = {}) {
  const engine = String(options.engine || 'auto').trim().toLowerCase();
  if (!VALID_ENGINES.has(engine)) {
    throw new Error(`Invalid --engine "${options.engine}": expected auto, foundry, or local`);
  }

  const rawOverrides = inputData.inputOverrides || {};
  const overrides = resolveInputOverridesPricing(rawOverrides, options.env || process.env, options.pricingResolver);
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

  if (isEnclaveEnabled(options.env || process.env)) {
    if (engine === 'foundry') {
      const err = new Error('Crew Foundry valuescore_roi_calc disabled in enclave mode');
      err.code = 'FOUNDRY_UNAVAILABLE';
      err.reason = 'enclave-local-only';
      throw err;
    }
    return {
      ...localReport,
      evaluatorSource: 'local-fallback',
      engineRequested: 'auto',
      foundryFallback: true,
      foundryReason: 'enclave-local-only',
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

function normalizeRelPath(p) {
  return String(p || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function splitPatternList(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim().replace(/^[`'"]+/, '').replace(/(?<![`'"])[`'"]+$/, '').trim())
    .filter(Boolean);
}

function compileGlobNfa(pattern) {
  const norm = normalizeRelPath(pattern);
  if (!norm || norm.length > MAX_GLOB_PATTERN_LEN) return null;
  const states = [];
  for (let i = 0; i < norm.length; ) {
    const ch = norm[i];
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          const prev = states[states.length - 1];
          if (!prev || prev.kind !== 'ds_dir_in') {
            states.push({ kind: 'ds_dir_opt', epsilonJump: 2 });
            states.push({ kind: 'ds_dir_in', epsilonJump: 0 });
          }
          i += 3;
        } else {
          const prev = states[states.length - 1];
          if (!prev || prev.kind !== 'doublestar') {
            states.push({ kind: 'doublestar', epsilonJump: 1 });
          }
          i += 2;
        }
      } else {
        const prev = states[states.length - 1];
        if (!prev || prev.kind !== 'star') {
          states.push({ kind: 'star', epsilonJump: 1 });
        }
        i += 1;
      }
    } else if (ch === '?') {
      states.push({ kind: 'qmark', epsilonJump: 0 });
      i += 1;
    } else {
      states.push({ kind: 'lit', ch: ch.charCodeAt(0), epsilonJump: 0 });
      i += 1;
    }
  }
  return states;
}

function matchGlobLinear(str, compiledStates) {
  if (!compiledStates) return false;
  const m = compiledStates.length;
  let dp = new Uint8Array(m + 1);
  dp[0] = 1;
  const closeEpsilon = (arr) => {
    for (let j = 0; j < m; j += 1) {
      const jump = compiledStates[j].epsilonJump;
      if (arr[j] && jump > 0) arr[j + jump] = 1;
    }
  };
  closeEpsilon(dp);

  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    const isSlash = code === 47; // '/'
    const next = new Uint8Array(m + 1);
    for (let j = 0; j < m; j += 1) {
      if (!dp[j]) continue;
      const st = compiledStates[j];
      if (st.kind === 'ds_dir_opt' || st.kind === 'ds_dir_in') {
        const base = st.kind === 'ds_dir_opt' ? j : j - 1;
        next[base + 1] = 1;
        if (isSlash) next[base + 2] = 1;
      } else if (st.kind === 'doublestar') {
        next[j] = 1;
      } else if (st.kind === 'star') {
        if (!isSlash) next[j] = 1;
      } else if (st.kind === 'qmark') {
        if (!isSlash) next[j + 1] = 1;
      } else if (st.ch === code) {
        next[j + 1] = 1;
      }
    }
    closeEpsilon(next);
    dp = next;
  }
  return dp[m] === 1;
}

function matchesCutlinePattern(filePath, pattern) {
  const cleanFile = normalizeRelPath(filePath);
  const cleanPat = normalizeRelPath(pattern);
  if (!cleanFile || !cleanPat) return false;

  if (cleanPat.endsWith('/')) {
    return cleanFile.startsWith(cleanPat);
  }
  if (!cleanPat.includes('*') && !cleanPat.includes('?')) {
    if (cleanFile === cleanPat || cleanFile.startsWith(`${cleanPat}/`)) return true;
    if (!cleanPat.includes('/') && path.posix.basename(cleanFile) === cleanPat) return true;
    return false;
  }

  const compiled = compileGlobNfa(cleanPat);
  if (!compiled) return false;
  if (matchGlobLinear(cleanFile, compiled)) return true;
  if (!cleanPat.includes('/')) {
    return matchGlobLinear(path.posix.basename(cleanFile), compiled);
  }
  return false;
}

function parseCutlineRules(rawLedger = {}) {
  const ledger = isPlainObject(rawLedger) ? rawLedger : {};
  const rulesObj = isPlainObject(ledger.cutlineRules) ? ledger.cutlineRules : {};
  const cutlineEntries = Array.isArray(ledger.cutline) ? ledger.cutline : [];

  let forbidRuntimeDeps = true;
  if (rulesObj.forbidRuntimeDeps === false || rulesObj.allowRuntimeDeps === true) {
    forbidRuntimeDeps = false;
  }
  let depRule = 'Default Cut-to-Bone rule: zero unrequested runtime npm dependencies';
  let maxFiles = Number.isInteger(rulesObj.maxFiles) && rulesObj.maxFiles >= 0
    ? rulesObj.maxFiles
    : (Number.isInteger(rulesObj.maxFilesTouched) && rulesObj.maxFilesTouched >= 0 ? rulesObj.maxFilesTouched : null);
  let maxLocDelta = Number.isFinite(Number(rulesObj.maxLocDelta ?? rulesObj.maxLoc))
    ? Number(rulesObj.maxLocDelta ?? rulesObj.maxLoc)
    : null;
  let maxBridgeDelta = Number.isFinite(Number(rulesObj.maxBridgeDelta))
    ? Number(rulesObj.maxBridgeDelta)
    : 0;

  const forbiddenPatterns = [];
  const addPattern = (pat, ruleText) => {
    let raw = String(pat || '').trim().replace(/^[`'"]+/, '').replace(/(?<![`'"])[`'"]+$/, '').trim();
    if (!raw) return;
    let negated = false;
    if (raw.startsWith('!')) {
      negated = true;
      raw = raw.slice(1).trim();
    }
    const clean = normalizeRelPath(raw);
    if (!clean) return;
    const prev = forbiddenPatterns[forbiddenPatterns.length - 1];
    if (prev && prev.pattern === clean && prev.negated === negated) return;
    forbiddenPatterns.push({
      pattern: clean,
      rawPattern: negated ? `!${clean}` : clean,
      negated,
      rule: sanitizeText(String(ruleText || (negated ? `!${clean}` : clean)), 160),
    });
  };

  for (const key of ['forbiddenPaths', 'forbiddenGlobs', 'forbidPaths', 'denyPaths']) {
    if (Array.isArray(rulesObj[key])) {
      for (const pat of rulesObj[key]) addPattern(pat, `${key}: ${pat}`);
    }
  }

  for (const entry of cutlineEntries) {
    if (isPlainObject(entry)) {
      if (entry.forbidRuntimeDeps === false) forbidRuntimeDeps = false;
      for (const key of ['forbiddenPaths', 'forbiddenGlobs', 'forbidPaths', 'denyPaths', 'paths', 'globs']) {
        if (Array.isArray(entry[key])) {
          for (const pat of entry[key]) addPattern(pat, `${key}: ${pat}`);
        }
      }
      if (typeof entry.pattern === 'string') addPattern(entry.pattern, entry.rule || entry.pattern);
      if (typeof entry.path === 'string') addPattern(entry.path, entry.rule || entry.path);
      if (typeof entry.glob === 'string') addPattern(entry.glob, entry.rule || entry.glob);
      if (Number.isInteger(entry.maxFiles) && entry.maxFiles >= 0) maxFiles = entry.maxFiles;
      if (Number.isFinite(Number(entry.maxLocDelta))) maxLocDelta = Number(entry.maxLocDelta);
      if (Number.isFinite(Number(entry.maxBridgeDelta))) maxBridgeDelta = Number(entry.maxBridgeDelta);
      continue;
    }

    if (typeof entry !== 'string') continue;
    const text = entry.trim();
    if (!text) continue;

    if (/\b(?:no|forbid(?:den)?|zero|ban(?:ned)?|avoid)\b.{0,40}\b(?:runtime\s+)?(?:npm\s+)?dependenc(?:y|ies)|no[-_\s]?new[-_\s]?(?:npm[-_\s]?)?deps?\b|zero[-_\s]?(?:external[-_\s]?)?(?:npm[-_\s]?)?deps?\b/i.test(text)) {
      forbidRuntimeDeps = true;
      depRule = sanitizeText(text, 160);
    }

    const dirMatch = /^(?:forbid(?:den)?(?:[-_\s]?paths?|[-_\s]?globs?)?|deny(?:[-_\s]?paths?)?|block(?:ed)?(?:[-_\s]?paths?)?|exclude(?:[-_\s]?paths?)?|path|glob)\s*:\s*(.+)$/i.exec(text);
    if (dirMatch) {
      for (const pat of splitPatternList(dirMatch[1])) {
        addPattern(pat, text);
      }
      continue;
    }

    const maxFilesMatch = /^max[-_\s]?files?\s*:\s*(\d+)$/i.exec(text);
    if (maxFilesMatch) {
      maxFiles = Number(maxFilesMatch[1]);
      continue;
    }

    const maxLocMatch = /^max[-_\s]?loc(?:[-_\s]?delta)?\s*:\s*(\d+)$/i.exec(text);
    if (maxLocMatch) {
      maxLocDelta = Number(maxLocMatch[1]);
      continue;
    }

    const maxBridgeMatch = /^max[-_\s]?bridges?(?:[-_\s]?delta)?\s*:\s*(\d+)$/i.exec(text);
    if (maxBridgeMatch) {
      maxBridgeDelta = Number(maxBridgeMatch[1]);
      continue;
    }

    if (!/\s/.test(text) && (text.startsWith('!') || text.includes('/') || text.includes('*') || text.startsWith('.'))) {
      addPattern(text, text);
      continue;
    }

    const impMatch = /^(?:no|do\s+not|don't|never|forbid(?:den)?|avoid)\s+(?:changes?|edits?|modifications?|writes?|touch(?:ing)?|files?|adding|creating)\s+(?:(?:in|to|under|matching)\s+)?[`'"]?([^\s`'"]+)[`'"]?$/i.exec(text);
    if (impMatch) {
      const candidate = impMatch[1];
      if (candidate.includes('/') || candidate.includes('*')) {
        addPattern(candidate, text);
      }
    }
  }

  return {
    cutlineCount: cutlineEntries.length,
    forbidRuntimeDeps,
    depRule,
    forbiddenPatterns,
    maxFiles,
    maxLocDelta,
    maxBridgeDelta,
  };
}

function evaluateCutlinePatterns(filePath, forbiddenPatterns = []) {
  let matched = null;
  for (let i = 0; i < forbiddenPatterns.length; i += 1) {
    const entry = forbiddenPatterns[i];
    if (!entry || !entry.pattern) continue;
    if (matchesCutlinePattern(filePath, entry.pattern)) {
      matched = entry.negated ? null : entry;
    }
  }
  return matched;
}

function expandGitNumstatPath(fileRaw) {
  let raw = String(fileRaw || '').trim();
  if (!raw) {
    return { isRename: false, oldPath: null, newPath: '' };
  }
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    raw = raw.slice(1, -1);
  }
  let braceOpen = -1;
  let braceClose = -1;
  let oldMid = '';
  let newMid = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== '{') continue;
    const close = raw.indexOf('}', i + 1);
    if (close === -1) break;
    const nextOpen = raw.indexOf('{', i + 1);
    if (nextOpen !== -1 && nextOpen < close) {
      i = nextOpen - 1;
      continue;
    }
    const inner = raw.slice(i + 1, close);
    const arrowPos = inner.indexOf('=>');
    if (arrowPos > 0 && /\s/.test(inner[arrowPos - 1]) && arrowPos + 2 < inner.length && /\s/.test(inner[arrowPos + 2])) {
      braceOpen = i;
      braceClose = close;
      oldMid = inner.slice(0, arrowPos).trimEnd();
      newMid = inner.slice(arrowPos + 2).trimStart();
    }
    i = close;
  }
  if (braceOpen !== -1) {
    const prefix = raw.slice(0, braceOpen);
    const suffix = raw.slice(braceClose + 1);
    const collapse = (s) => normalizeRelPath(s.replace(/\/+/g, '/').replace(/^\/+/, ''));
    return {
      isRename: true,
      oldPath: collapse(`${prefix}${oldMid}${suffix}`),
      newPath: collapse(`${prefix}${newMid}${suffix}`),
    };
  }
  const arrowIdx = raw.indexOf(' => ');
  if (arrowIdx !== -1) {
    return {
      isRename: true,
      oldPath: normalizeRelPath(raw.slice(0, arrowIdx)),
      newPath: normalizeRelPath(raw.slice(arrowIdx + 4)),
    };
  }
  return {
    isRename: false,
    oldPath: null,
    newPath: normalizeRelPath(raw),
  };
}

function parseGitNumstat(stdout) {
  let locAdded = 0;
  let locRemoved = 0;
  const files = [];
  const renames = [];
  const binaryFiles = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const addRaw = parts[0].trim();
    const remRaw = parts[1].trim();
    const fileRaw = parts.slice(2).join('\t').trim();
    const isBinary = addRaw === '-' && remRaw === '-';
    if (/^\d+$/.test(addRaw)) locAdded += Number(addRaw);
    if (/^\d+$/.test(remRaw)) locRemoved += Number(remRaw);
    if (fileRaw) {
      const expanded = expandGitNumstatPath(fileRaw);
      if (expanded.newPath) {
        files.push(expanded.newPath);
        if (isBinary) binaryFiles.push(expanded.newPath);
      }
      if (expanded.isRename && expanded.oldPath && expanded.newPath) {
        renames.push({ from: expanded.oldPath, to: expanded.newPath });
      }
    }
  }
  return { locAdded, locRemoved, files, renames, binaryFiles };
}

function parseGitNameOnly(stdout) {
  return String(stdout || '')
    .split(/\r?\n/)
    .map((line) => normalizeRelPath(line))
    .filter(Boolean);
}

function extractBridgeCount(obj) {
  if (!isPlainObject(obj) || !isPlainObject(obj.architecture)) return null;
  const n = Number(obj.architecture.bridgeCount);
  return Number.isFinite(n) ? n : null;
}

function readGitShowJson(effectiveBase, repoRelPath, gitOpts) {
  if (!effectiveBase) return { ok: false, data: null };
  const res = runGit(['show', `${effectiveBase}:${repoRelPath}`], gitOpts);
  if (!res || res.error || res.status !== 0) {
    return { ok: false, data: null };
  }
  try {
    const parsed = JSON.parse(String(res.stdout || ''));
    return isPlainObject(parsed) ? { ok: true, data: parsed } : { ok: false, data: null };
  } catch {
    return { ok: false, data: null };
  }
}

function checkDiffCutline(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const env = options.env || process.env;
  const baseRef = options.baseRef !== undefined && options.baseRef !== null
    ? validateGitRef(options.baseRef)
    : null;
  const gitOpts = { cwd, env, spawnSync: options.spawnSync, gitBin: options.gitBin };

  let rawLedger = {};
  if (options.inputPath) {
    const resolvedInput = path.resolve(cwd, options.inputPath);
    const stopDir = resolveStopDir(resolvedInput, cwd);
    const loaded = readWorkspaceStoreStrictSymlink(resolvedInput, MAX_INPUT_BYTES, 'cutline ledger input', stopDir, { strictJson: true });
    if (loaded) rawLedger = loaded;
  } else {
    rawLedger = readRawWorkspaceLedger(cwd, env).rawLedger;
  }

  const rules = parseCutlineRules(rawLedger);

  let effectiveBase = baseRef;
  let numstatStdout = '';
  let nameOnlyStdout = '';

  if (effectiveBase) {
    const numRes = runGit(['diff', '--no-ext-diff', '--numstat', effectiveBase, '--'], gitOpts);
    if (numRes.error) {
      throw new Error(`git diff --numstat failed: ${numRes.error.message}`);
    }
    if (numRes.status !== 0) {
      const detail = sanitizeText(String(numRes.stderr || numRes.stdout || ''), 160);
      throw new Error(`git diff --numstat ${effectiveBase} failed (exit ${numRes.status})${detail ? `: ${detail}` : ''}`);
    }
    numstatStdout = numRes.stdout || '';

    const nameRes = runGit(['diff', '--no-ext-diff', '--name-only', effectiveBase, '--'], gitOpts);
    if (nameRes.error) {
      throw new Error(`git diff --name-only failed: ${nameRes.error.message}`);
    }
    if (nameRes.status !== 0) {
      const detail = sanitizeText(String(nameRes.stderr || nameRes.stdout || ''), 160);
      throw new Error(`git diff --name-only ${effectiveBase} failed (exit ${nameRes.status})${detail ? `: ${detail}` : ''}`);
    }
    nameOnlyStdout = nameRes.stdout || '';
  } else {
    const headRes = runGit(['rev-parse', '--verify', 'HEAD'], gitOpts);
    if (headRes.error) {
      throw new Error(`git rev-parse HEAD failed: ${headRes.error.message}`);
    }
    if (headRes.status === 0) {
      effectiveBase = 'HEAD';
      const numRes = runGit(['diff', '--no-ext-diff', '--numstat', 'HEAD', '--'], gitOpts);
      if (numRes.error) throw new Error(`git diff --numstat HEAD failed: ${numRes.error.message}`);
      if (numRes.status !== 0) {
        const detail = sanitizeText(String(numRes.stderr || numRes.stdout || ''), 160);
        throw new Error(`git diff --numstat HEAD failed (exit ${numRes.status})${detail ? `: ${detail}` : ''}`);
      }
      numstatStdout = numRes.stdout || '';

      const nameRes = runGit(['diff', '--no-ext-diff', '--name-only', 'HEAD', '--'], gitOpts);
      if (nameRes.error) throw new Error(`git diff --name-only HEAD failed: ${nameRes.error.message}`);
      if (nameRes.status !== 0) {
        const detail = sanitizeText(String(nameRes.stderr || nameRes.stdout || ''), 160);
        throw new Error(`git diff --name-only HEAD failed (exit ${nameRes.status})${detail ? `: ${detail}` : ''}`);
      }
      nameOnlyStdout = nameRes.stdout || '';
    } else {
      effectiveBase = null;
      const stagedNum = runGit(['diff', '--no-ext-diff', '--cached', '--numstat', '--'], gitOpts);
      const workNum = runGit(['diff', '--no-ext-diff', '--numstat', '--'], gitOpts);
      const stagedNames = runGit(['diff', '--no-ext-diff', '--cached', '--name-only', '--'], gitOpts);
      const workNames = runGit(['diff', '--no-ext-diff', '--name-only', '--'], gitOpts);
      numstatStdout = `${stagedNum.stdout || ''}\n${workNum.stdout || ''}`;
      nameOnlyStdout = `${stagedNames.stdout || ''}\n${workNames.stdout || ''}`;
    }
  }

  const untrackedRes = runGit(['ls-files', '--others', '--exclude-standard'], gitOpts);
  const untrackedFiles = untrackedRes && !untrackedRes.error && untrackedRes.status === 0
    ? parseGitNameOnly(untrackedRes.stdout)
    : [];

  const parsedNum = parseGitNumstat(numstatStdout);
  const nameFiles = parseGitNameOnly(nameOnlyStdout);
  const filesSet = new Set([...parsedNum.files, ...nameFiles, ...untrackedFiles]);
  const filesTouched = [...filesSet].sort();
  const locAdded = parsedNum.locAdded;
  const locRemoved = parsedNum.locRemoved;
  const netLocDelta = locAdded - locRemoved;

  const violations = [];

  // 1. Forbidden new runtime npm dependencies in package.json
  const currentPkgPath = path.join(cwd, 'package.json');
  const currentPkg = readWorkspaceStoreStrictSymlink(currentPkgPath, MAX_INPUT_BYTES, 'package.json', cwd);
  let addedDeps = [];
  if (currentPkg && !currentPkg.__parseError && isPlainObject(currentPkg.dependencies)) {
    let baseDeps = {};
    if (effectiveBase) {
      const basePkgRes = readGitShowJson(effectiveBase, 'package.json', gitOpts);
      if (basePkgRes.ok) {
        baseDeps = isPlainObject(basePkgRes.data.dependencies) ? basePkgRes.data.dependencies : {};
      } else if (!filesSet.has('package.json')) {
        baseDeps = currentPkg.dependencies;
      }
    } else if (!filesSet.has('package.json')) {
      baseDeps = currentPkg.dependencies;
    }

    addedDeps = Object.keys(currentPkg.dependencies)
      .filter((dep) => !Object.prototype.hasOwnProperty.call(baseDeps, dep))
      .sort();

    if (addedDeps.length > 0 && rules.forbidRuntimeDeps) {
      violations.push({
        type: 'added-runtime-dep',
        deps: addedDeps,
        rule: rules.depRule,
        message: `Forbidden runtime npm dependency addition(s) in package.json: ${addedDeps.join(', ')}`,
      });
    }
  }

  // 2. Forbidden paths / globs from .rainmaker.json cutline (supports negated !globs & renames)
  const violatingPaths = new Set();
  for (const file of filesTouched) {
    const matched = evaluateCutlinePatterns(file, rules.forbiddenPatterns);
    if (matched) {
      violatingPaths.add(file);
      violations.push({
        type: 'forbidden-path',
        file,
        pattern: matched.pattern,
        rule: matched.rule,
        message: `Touched path "${file}" violates cutline pattern "${matched.pattern}"`,
      });
    }
  }
  for (const rename of parsedNum.renames) {
    if (!rename.from || violatingPaths.has(rename.from)) continue;
    const matchedFrom = evaluateCutlinePatterns(rename.from, rules.forbiddenPatterns);
    if (matchedFrom) {
      violatingPaths.add(rename.from);
      violations.push({
        type: 'forbidden-path',
        file: rename.from,
        renamedTo: rename.to,
        pattern: matchedFrom.pattern,
        rule: matchedFrom.rule,
        message: `Renamed source path "${rename.from}" (-> "${rename.to}") violates cutline pattern "${matchedFrom.pattern}"`,
      });
    }
  }

  // 3. File count & LOC delta caps
  if (rules.maxFiles !== null && filesTouched.length > rules.maxFiles) {
    violations.push({
      type: 'max-files-exceeded',
      limit: rules.maxFiles,
      actual: filesTouched.length,
      message: `Touched ${filesTouched.length} file(s), exceeding cutline cap of ${rules.maxFiles}`,
    });
  }
  if (rules.maxLocDelta !== null && netLocDelta > rules.maxLocDelta) {
    violations.push({
      type: 'max-loc-exceeded',
      limit: rules.maxLocDelta,
      actual: netLocDelta,
      message: `Net LOC delta +${netLocDelta} exceeds cutline cap of +${rules.maxLocDelta}`,
    });
  }

  // 4. .neckbeard.json architecture.bridgeCount delta
  const neckbeardPath = path.join(cwd, '.neckbeard.json');
  const currentNb = readWorkspaceStoreStrictSymlink(neckbeardPath, MAX_INPUT_BYTES, '.neckbeard.json', cwd);
  const currentBridges = currentNb && !currentNb.__parseError ? extractBridgeCount(currentNb) : null;
  let baseBridges = null;
  let bridgeDelta = 0;

  if (currentBridges !== null) {
    if (effectiveBase) {
      const baseNbRes = readGitShowJson(effectiveBase, '.neckbeard.json', gitOpts);
      const parsedBaseBridges = baseNbRes.ok ? extractBridgeCount(baseNbRes.data) : null;
      if (parsedBaseBridges !== null) {
        baseBridges = parsedBaseBridges;
        bridgeDelta = currentBridges - baseBridges;
      } else if (filesSet.has('.neckbeard.json')) {
        baseBridges = 0;
        bridgeDelta = currentBridges;
      } else {
        baseBridges = currentBridges;
        bridgeDelta = 0;
      }
    } else if (filesSet.has('.neckbeard.json')) {
      baseBridges = 0;
      bridgeDelta = currentBridges;
    }
  }

  if (bridgeDelta > rules.maxBridgeDelta) {
    violations.push({
      type: 'bridge-count-increase',
      baseBridges,
      currentBridges,
      bridgeDelta,
      limit: rules.maxBridgeDelta,
      message: `.neckbeard.json architecture.bridgeCount increased by +${bridgeDelta} (limit: +${rules.maxBridgeDelta})`,
    });
  }

  const binaryFiles = [...new Set(parsedNum.binaryFiles)].sort();

  return {
    ok: true,
    schemaVersion: 1,
    gate: 'cut-to-bone',
    mode: 'check-diff',
    baseRef: effectiveBase,
    pass: violations.length === 0,
    violations,
    addedDeps,
    filesTouched,
    filesTouchedCount: filesTouched.length,
    binaryFiles,
    binaryFilesCount: binaryFiles.length,
    renames: parsedNum.renames,
    locAdded,
    locRemoved,
    netLocDelta,
    bridgeDelta,
    ...(currentBridges !== null ? { currentBridgeCount: currentBridges } : {}),
    ...(baseBridges !== null ? { baseBridgeCount: baseBridges } : {}),
    cutlineCount: rules.cutlineCount,
  };
}

function evaluateAcceptanceProof(rawProof) {
  const proof = String(rawProof || '').trim();
  if (!proof) {
    return { valid: false, reason: 'missing-proof', hasCommandEvidence: false, hasExitZero: false, hasCountEvidence: false };
  }

  if (/\bexit(?:\s+code)?\s*[=:]?\s*[1-9]\d*\b/i.test(proof) || /\b[1-9]\d*\s+fail(?:ed|ure|ures)\b/i.test(proof)) {
    return { valid: false, reason: 'failing-proof', hasCommandEvidence: true, hasExitZero: false, hasCountEvidence: false };
  }

  const hasCommandEvidence = (
    /\b(?:node|npm|npx|pnpm|yarn|bun|pytest|python3?|cargo|go\s+test|jest|vitest|mocha|rspec|phpunit|mvn|gradle|make|bash|sh|deno|crew(?:-bench)?|git|curl)\s+[^\s]+/i.test(proof) ||
    /(?:^|\s)--(?:test|check|json|verify|audit)\b/i.test(proof) ||
    /(?<![\w./-])[\w./-]+\.(?:test|spec)\.[a-z0-9]+\b/i.test(proof)
  );
  const hasExitZero = /\bexit(?:\s+code)?\s*[=:]?\s*0\b|\brc\s*=\s*0\b|\bstatus\s*=\s*0\b/i.test(proof);
  const hasCountEvidence = /\b\d+\s*\/\s*\d+\b|\b\d+\s+(?:pass(?:ed|ing)?|tests?|assertions?|specs?|checks?|suites?)\b|\b(?:0|zero)\s+(?:fail(?:ure)?s?|errors?|skips?)\b|\b100%\s*(?:pass(?:ed|ing)?|ok)?\b|\bpasses?\s+100%\b/i.test(proof);
  const hasPassWord = /\b(?:pass(?:es|ed|ing)?|ok|succeed(?:s|ed)?|verified)\b/i.test(proof);

  const valid = (hasCommandEvidence && (hasExitZero || hasCountEvidence || hasPassWord)) ||
    (hasExitZero && hasCountEvidence);

  return {
    valid,
    reason: valid ? 'verified-command-proof' : 'prose-only-proof',
    hasCommandEvidence,
    hasExitZero,
    hasCountEvidence,
  };
}

function countOpenFaultEntries(rawField) {
  if (typeof rawField === 'number' && Number.isFinite(rawField)) {
    return Math.max(0, Math.floor(rawField));
  }
  if (!Array.isArray(rawField)) return null;
  let open = 0;
  for (const item of rawField) {
    if (!isPlainObject(item)) {
      open += 1;
      continue;
    }
    const st = String(item.status || item.state || 'open').trim().toLowerCase();
    if (!CLOSED_FAULT_STATUSES.has(st)) open += 1;
  }
  return open;
}

function inspectCrossStoreGates(cwd) {
  const blockers = [];

  // 1. .edgelord.json (openFaults / openBreaches)
  const edgelordPath = path.join(cwd, '.edgelord.json');
  const el = readWorkspaceStoreStrictSymlink(edgelordPath, MAX_INPUT_BYTES, '.edgelord.json', cwd);
  let edgelordStatus = { present: false, openFaults: 0 };
  if (el) {
    if (el.__parseError) {
      edgelordStatus = { present: true, openFaults: 1, parseError: el.__parseError };
      blockers.push({
        store: '.edgelord.json',
        code: 'edgelord-store-corrupt',
        message: `.edgelord.json is unreadable: ${el.__parseError}`,
      });
    } else {
      const counts = [
        countOpenFaultEntries(el.openFaults),
        countOpenFaultEntries(el.openBreaches),
        countOpenFaultEntries(el.faults),
        countOpenFaultEntries(el.breaches),
      ].filter((n) => n !== null);
      const openFaults = counts.length > 0 ? counts[0] : 0;
      edgelordStatus = { present: true, openFaults };
      if (openFaults > 0) {
        blockers.push({
          store: '.edgelord.json',
          code: 'edgelord-open-faults',
          count: openFaults,
          message: `.edgelord.json reports ${openFaults} open fault(s)/breach(es)`,
        });
      }
    }
  }

  // 2. .hipster.json (glassStatus / liveProofs)
  const hipsterPath = path.join(cwd, '.hipster.json');
  const hp = readWorkspaceStoreStrictSymlink(hipsterPath, MAX_INPUT_BYTES, '.hipster.json', cwd);
  let hipsterStatus = { present: false, glassStatus: null, failingLiveProofs: 0 };
  if (hp) {
    if (hp.__parseError) {
      hipsterStatus = { present: true, glassStatus: 'error', failingLiveProofs: 1, parseError: hp.__parseError };
      blockers.push({
        store: '.hipster.json',
        code: 'hipster-store-corrupt',
        message: `.hipster.json is unreadable: ${hp.__parseError}`,
      });
    } else {
      const glassStatus = hp.glassStatus !== undefined ? sanitizeText(String(hp.glassStatus), 48) : null;
      const glassNorm = String(glassStatus || '').trim().toLowerCase();
      let failingLiveProofs = 0;
      if (Array.isArray(hp.liveProofs)) {
        for (const proof of hp.liveProofs) {
          if (!isPlainObject(proof)) continue;
          const pStatus = String(proof.status || proof.result || '').trim().toLowerCase();
          if (proof.pass === false || proof.passed === false || proof.ok === false || FAILING_GLASS_STATUSES.has(pStatus)) {
            failingLiveProofs += 1;
          }
        }
      }
      const emptyLiveProofs = Array.isArray(hp.liveProofs) && hp.liveProofs.length === 0 && !glassNorm;
      const glassFailed = Boolean(glassNorm && FAILING_GLASS_STATUSES.has(glassNorm));
      hipsterStatus = { present: true, glassStatus, failingLiveProofs };
      if (glassFailed || failingLiveProofs > 0 || emptyLiveProofs) {
        blockers.push({
          store: '.hipster.json',
          code: 'hipster-glass-failed',
          ...(glassStatus ? { glassStatus } : {}),
          failingLiveProofs,
          message: `.hipster.json Live-Glass gate failed (glassStatus=${glassStatus || 'unset'}, failingLiveProofs=${failingLiveProofs})`,
        });
      }
    }
  }

  // 3. .ai-audit/incidents/ open incidents
  const vibesIncidents = countOpenIncidentsSafe(cwd, { strictSymlink: true });
  if (vibesIncidents > 0) {
    blockers.push({
      store: '.ai-audit/incidents/',
      code: 'open-vibes-incidents',
      count: vibesIncidents,
      message: `.ai-audit/incidents/ has ${vibesIncidents} open incident(s)`,
    });
  }

  return {
    crossStoreStatus: {
      edgelord: edgelordStatus,
      hipster: hipsterStatus,
      vibesIncidents,
    },
    crossStoreBlockers: blockers,
  };
}

function auditDeliveryGate(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const env = options.env || process.env;
  const requestedId = options.itemId ? sanitizeText(String(options.itemId).trim(), 32) : null;

  let rawBacklog = [];
  let ledgerFound = false;
  let ledgerSource = 'none';

  if (options.inputPath) {
    const inputData = loadInputPayload(options.inputPath, cwd, env);
    const resolvedInput = path.resolve(cwd, options.inputPath);
    const stopDir = resolveStopDir(resolvedInput, cwd);
    const parsedRaw = JSON.parse(readRegularFileBounded(resolvedInput, MAX_INPUT_BYTES, 'audit input', stopDir));
    if (Array.isArray(parsedRaw)) {
      rawBacklog = parsedRaw;
    } else if (isPlainObject(parsedRaw)) {
      rawBacklog = parsedRaw.approvedBacklog || parsedRaw.items || parsedRaw.backlog || inputData.items;
    }
    ledgerFound = true;
    ledgerSource = 'input';
  } else {
    const loaded = readRawWorkspaceLedger(cwd, env);
    rawBacklog = Array.isArray(loaded.rawLedger.approvedBacklog) ? loaded.rawLedger.approvedBacklog : [];
    ledgerFound = loaded.ledgerFound;
    ledgerSource = loaded.ledgerSource;
  }

  const { crossStoreStatus, crossStoreBlockers } = inspectCrossStoreGates(cwd);

  const candidates = rawBacklog
    .map((item, idx) => ({ raw: item, idx }))
    .filter(({ raw }) => isPlainObject(raw));

  const filtered = requestedId
    ? candidates.filter(({ raw, idx }) => {
        const id = sanitizeText(String(raw.id || `VAL-${String(idx + 1).padStart(2, '0')}`), 32);
        return id.toLowerCase() === requestedId.toLowerCase();
      })
    : candidates;

  const found = !requestedId || filtered.length > 0;
  const auditedItems = [];
  let deliveredCount = 0;
  let passedCount = 0;
  let failedCount = 0;
  let churnCappedCount = 0;
  let proseOnlyRejectedCount = 0;

  for (const { raw, idx } of filtered) {
    const norm = normalizeItem(raw, idx);
    const rawProof = raw.acceptanceProof ?? raw.acceptance_proof ?? '';
    const proofEval = evaluateAcceptanceProof(rawProof);
    const churnCapped = norm.churnCapped || isChurnCapped(raw);
    const reasons = [];
    let reSliceAction = null;
    let verifiedValue = 0;
    let gateStatus = norm.status.toUpperCase();
    let itemPass = true;

    if (churnCapped) {
      churnCappedCount += 1;
      verifiedValue = 0;
      itemPass = false;
      gateStatus = 'CHURN-CAPPED';
      reSliceAction = 'propellerhead';
      reasons.push('inv-llm-07-churn-cap');
      if (norm.churnReasons) {
        for (const r of norm.churnReasons) reasons.push(r);
      } else if (Number(raw.stuckSeconds) > STUCK_TIMEOUT_MINUTES * 60) {
        reasons.push(`stuckSeconds>${STUCK_TIMEOUT_MINUTES * 60}`);
      }
    } else if (norm.status === 'delivered') {
      if (!proofEval.valid) {
        itemPass = false;
        gateStatus = 'REJECTED';
        reasons.push(proofEval.reason);
        if (proofEval.reason === 'prose-only-proof' || proofEval.reason === 'missing-proof') {
          proseOnlyRejectedCount += 1;
        }
      }
      if (raw.verified === false) {
        itemPass = false;
        gateStatus = 'REJECTED';
        reasons.push('unverified-item');
      }
      if (crossStoreBlockers.length > 0) {
        itemPass = false;
        if (gateStatus === 'DELIVERED') gateStatus = 'BLOCKED';
        for (const blocker of crossStoreBlockers) {
          reasons.push(blocker.code);
        }
      }
      if (itemPass) {
        deliveredCount += 1;
        verifiedValue = Math.min(9999, +norm.valueScore.toFixed(2));
        gateStatus = 'DELIVERED';
      }
    }

    if (itemPass) {
      passedCount += 1;
    } else {
      failedCount += 1;
    }

    auditedItems.push({
      id: norm.id,
      title: norm.title,
      priority: norm.priority,
      ...(norm.isSafeGateFailure ? { isSafeGateFailure: true } : {}),
      status: norm.status,
      gateStatus,
      pass: itemPass,
      valueScore: norm.valueScore,
      verifiedValue,
      reviewRounds: norm.reviewRounds,
      stuckMinutes: norm.stuckMinutes,
      churnCapped,
      ...(reSliceAction ? { reSliceAction } : {}),
      proofValid: proofEval.valid,
      proofReason: proofEval.reason,
      reasons,
    });
  }

  const verifiedValueTotal = +auditedItems.reduce((sum, it) => sum + it.verifiedValue, 0).toFixed(2);
  const pass = found && failedCount === 0 && crossStoreBlockers.length === 0;

  return {
    ok: true,
    schemaVersion: 1,
    gate: 'measured',
    mode: 'audit-delivery',
    ledgerFound,
    ledgerSource,
    requestedId,
    found,
    pass,
    totalAudited: auditedItems.length,
    deliveredCount,
    passedCount,
    failedCount,
    churnCappedCount,
    proseOnlyRejectedCount,
    verifiedValueTotal,
    reSliceRequired: churnCappedCount > 0,
    ...(churnCappedCount > 0 ? { reSliceAction: 'propellerhead' } : {}),
    crossStoreStatus,
    crossStoreBlockers,
    ...(!found ? { errors: [`Backlog item "${requestedId}" not found`] } : {}),
    items: auditedItems,
  };
}

const PRIVATE_KEY_OR_KEY_RE = /(?:-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----|\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b|\bAIza[0-9A-Za-z_-]{35}\b)/;

function categorizeSensitiveSnippet(snippet) {
  const s = String(snippet || '');
  if (/^(?:https?|wss?|ssh|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?):\/\//i.test(s)) return 'url';
  if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/i.test(s)) return 'email';
  if (/^(?:\/(?:Users|home|private|var\/folders)\/|[A-Za-z]:\\|\\\\)/i.test(s)) return 'local-path';
  if (/^(?:\b(?:AKIA|ASIA)|gh[pousr]_|github_pat_|sk-|xox[abprs]-|npm_)/i.test(s)) return 'secret';
  if (/^(?:\[|::|(?:\d{1,3}\.){3}\d{1,3}$|[0-9a-f:]+$)/i.test(s)) return 'ip';
  if (/\.(?:internal|corp|local|lan|amazonaws\.com|svc\.cluster\.local)$/i.test(s)) return 'internal-host';
  return 'sensitive-data';
}

function detectCensorshipViolation(rawLine) {
  const text = String(rawLine || '');
  const issue = findSensitiveIssue(text);
  if (issue) {
    if (issue.kind === 'base64') {
      return {
        violated: true,
        category: 'base64-secret',
        reason: issue.detail || 'Base64-encoded secret or path/URL',
      };
    }
    const category = categorizeSensitiveSnippet(issue.snippet);
    return {
      violated: true,
      category,
      reason: `Disallowed ${category} detected in inbox entry`,
    };
  }
  if (PRIVATE_KEY_OR_KEY_RE.test(text)) {
    return {
      violated: true,
      category: 'secret',
      reason: 'Disallowed private key or live API secret detected in inbox entry',
    };
  }
  return null;
}

function triageInboxReadOnly(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const targetPath = options.inputPath
    ? path.resolve(cwd, options.inputPath)
    : path.join(cwd, RAINMAKER_INBOX_FILE);
  const stopDir = resolveStopDir(targetPath, cwd);

  let rawText;
  try {
    rawText = readRegularFileBounded(targetPath, MAX_INPUT_BYTES, RAINMAKER_INBOX_FILE, stopDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return {
        ok: true,
        schemaVersion: 1,
        gate: 'valuable',
        mode: 'triage-inbox',
        readOnly: true,
        inboxFound: false,
        pass: true,
        totalRawLines: 0,
        parsedCount: 0,
        deduplicatedCount: 0,
        duplicateCount: 0,
        skippedNonPendingCount: 0,
        censorshipViolationCount: 0,
        censorshipViolations: [],
        malformedLineCount: 0,
        malformedLines: [],
        untrustedRefusalCount: 0,
        untrustedRefusals: [],
        counts: { 'P0-MUST-FIX': 0, Promote: 0, Defer: 0, Cut: 0 },
        buckets: { 'P0-MUST-FIX': [], Promote: [], Defer: [], Cut: [] },
        items: [],
      };
    }
    throw err;
  }

  const lines = rawText.split(/\r?\n/);
  const seen = new Set();
  const items = [];
  const duplicates = [];
  const censorshipViolations = [];
  const malformedLines = [];
  const untrustedRefusals = [];
  let totalRawLines = 0;
  let parsedCount = 0;
  let duplicateCount = 0;
  let skippedNonPendingCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    totalRawLines += 1;
    const lineNum = i + 1;

    const censorHit = detectCensorshipViolation(trimmed);
    if (censorHit) {
      let safeId = null;
      try {
        const probe = JSON.parse(trimmed);
        if (isPlainObject(probe) && probe.id) {
          safeId = sanitizeText(stripSpoofedWireTags(String(probe.id)), 32);
        }
      } catch { /* ignore */ }
      censorshipViolations.push({
        line: lineNum,
        ...(safeId ? { id: safeId } : {}),
        category: censorHit.category,
        reason: censorHit.reason,
      });
      continue;
    }

    let rawObj;
    try {
      rawObj = JSON.parse(trimmed);
    } catch {
      malformedLines.push({ line: lineNum, reason: 'invalid-json' });
      continue;
    }
    if (!isPlainObject(rawObj)) {
      malformedLines.push({ line: lineNum, reason: 'line-not-plain-object' });
      continue;
    }
    parsedCount += 1;

    const rawStatus = String(rawObj.status || 'pending').trim().toLowerCase();
    if (rawStatus !== 'pending' && rawStatus !== 'proposed') {
      skippedNonPendingCount += 1;
      continue;
    }

    const from = sanitizeText(stripSpoofedWireTags(String(rawObj.from || 'unknown').toLowerCase()), 32) || 'unknown';
    const boundary = sanitizeText(stripSpoofedWireTags(String(rawObj.boundary || '')), 80);
    const summary = sanitizeText(stripSpoofedWireTags(String(rawObj.summary || rawObj.title || '')), 160);
    if (!summary) continue;

    const dedupeKey = `${from}::${boundary.toLowerCase()}::${summary.toLowerCase()}`;
    if (seen.has(dedupeKey)) {
      duplicateCount += 1;
      duplicates.push({
        line: lineNum,
        id: sanitizeText(String(rawObj.id || ''), 32) || null,
        from,
        boundary,
        summary,
      });
      continue;
    }
    seen.add(dedupeKey);

    const kind = sanitizeText(stripSpoofedWireTags(String(rawObj.kind || 'audit-finding')), 32) || 'audit-finding';
    const kindLower = kind.toLowerCase();
    const rawSummary = String(rawObj.summary || rawObj.title || '');
    const isFencedUntrusted = FENCED_UNTRUSTED_RE.test(rawSummary);
    const isUntrusted = (
      rawObj.untrustedData === true ||
      rawObj.untrusted === true ||
      kindLower === 'cross_effort_sync' ||
      isFencedUntrusted
    );
    const rawPriority = String(rawObj.priority || '').trim().toUpperCase();
    const strippedForClaimProbe = rawSummary.replace(/<\s*(?:\/\s*)?untrusted_(?:external_human|event|cross_effort)_data\b[^>]*>/gi, ' ');
    const claimedSafeGate = (
      rawObj.isSafeGateFailure === true ||
      rawObj.is_safe_gate_failure === true ||
      rawObj.safeGateBreach === true ||
      rawObj.safe_gate_breach === true ||
      rawPriority === 'P0-MUST-FIX' ||
      rawPriority === 'P0' ||
      isSafeGateProposal({ ...rawObj, summary: strippedForClaimProbe, untrustedData: false, untrusted: false, kind: kindLower === 'cross_effort_sync' ? 'audit-finding' : kind })
    );

    const isSafeGateFailure = isUntrusted ? false : (claimedSafeGate || isSafeGateProposal(rawObj));
    const p0BypassRefused = isUntrusted && claimedSafeGate;

    const id = sanitizeText(stripSpoofedWireTags(String(rawObj.id || `INB-${String(items.length + 1).padStart(2, '0')}`)), 32) || `INB-${items.length + 1}`;
    if (p0BypassRefused) {
      untrustedRefusals.push({
        id,
        from,
        kind,
        reason: 'untrusted-ingress-p0-bypass-refused',
      });
    }

    const defaultImpact = isSafeGateFailure ? 10 : (kindLower === 'ux-friction' || kindLower === 'variant-cluster' ? 8 : 7);
    const defaultUrgency = isSafeGateFailure ? 10 : (kindLower === 'expired-debt' || kindLower === 'boundary-drift' ? 8 : 6);
    const rawImpact = Number(rawObj.userImpact ?? rawObj.user_impact ?? defaultImpact);
    const rawUrgency = Number(rawObj.urgency ?? defaultUrgency);
    const userImpact = Math.min(10, Math.max(1, Number.isFinite(rawImpact) ? rawImpact : defaultImpact));
    const urgency = Math.min(10, Math.max(1, Number.isFinite(rawUrgency) ? rawUrgency : defaultUrgency));
    const ePatchHours = parseHoursStrict(rawObj.ePatchHours ?? rawObj.e_patch_hours ?? rawObj.ePatch ?? rawObj.e_patch);
    const rawBridges = Number(rawObj.newBridges ?? rawObj.new_bridges ?? 0);
    const newBridges = Math.max(0, Number.isFinite(rawBridges) ? rawBridges : 0);

    const denominator = Math.max(0.25, +(ePatchHours + newBridges * 0.5).toFixed(4));
    const valueScore = isSafeGateFailure ? 9999 : +((userImpact * urgency) / denominator).toFixed(2);

    let bucket;
    let priority;
    if (isSafeGateFailure) {
      bucket = 'P0-MUST-FIX';
      priority = 'P0-MUST-FIX';
    } else if (valueScore >= 40) {
      bucket = 'Promote';
      priority = 'P1';
    } else if (valueScore >= 15) {
      bucket = 'Defer';
      priority = 'P2';
    } else {
      bucket = 'Cut';
      priority = 'CUT';
    }

    items.push({
      id,
      from,
      kind,
      boundary,
      summary,
      userImpact,
      urgency,
      ePatchHours,
      newBridges,
      valueScore,
      priority,
      bucket,
      isSafeGateFailure,
      ...(isUntrusted ? { untrustedData: true } : {}),
      ...(p0BypassRefused ? { p0BypassRefused: true } : {}),
    });
  }

  items.sort((a, b) => {
    if (a.isSafeGateFailure !== b.isSafeGateFailure) return a.isSafeGateFailure ? -1 : 1;
    if (b.valueScore !== a.valueScore) return b.valueScore - a.valueScore;
    if (a.ePatchHours !== b.ePatchHours) return a.ePatchHours - b.ePatchHours;
    return a.id.localeCompare(b.id);
  });

  const buckets = {
    'P0-MUST-FIX': [],
    Promote: [],
    Defer: [],
    Cut: [],
  };
  for (const item of items) {
    buckets[item.bucket].push(item);
  }

  return {
    ok: true,
    schemaVersion: 1,
    gate: 'valuable',
    mode: 'triage-inbox',
    readOnly: true,
    inboxFound: true,
    pass: censorshipViolations.length === 0 && malformedLines.length === 0,
    totalRawLines,
    parsedCount,
    deduplicatedCount: items.length,
    duplicateCount,
    skippedNonPendingCount,
    censorshipViolationCount: censorshipViolations.length,
    censorshipViolations,
    malformedLineCount: malformedLines.length,
    malformedLines,
    untrustedRefusalCount: untrustedRefusals.length,
    untrustedRefusals,
    counts: {
      'P0-MUST-FIX': buckets['P0-MUST-FIX'].length,
      Promote: buckets.Promote.length,
      Defer: buckets.Defer.length,
      Cut: buckets.Cut.length,
    },
    buckets,
    items,
  };
}

function auditTiersLeakage(options = {}) {
  const resolvedCwd = path.resolve(options.cwd || process.cwd());
  const env = options.env || process.env;
  const projectBase = path.basename(resolvedCwd);
  const pricingResolver = options.pricingResolver || createModelPricingResolver(env);
  const studioRouting = readStudioRoutingSanitized(env);

  const inputData = loadInputPayload(options.inputPath, resolvedCwd, env);
  const scoredItems = scoreBacklog(inputData.items);
  const verifiedValueTotal = +scoredItems.reduce((sum, it) => sum + it.verifiedValue, 0).toFixed(2);
  const churnCappedItems = scoredItems.filter((it) => it.churnCapped);
  const churnCappedIdSet = new Set(churnCappedItems.map((it) => it.id.toLowerCase()));
  const churnItemById = new Map(churnCappedItems.map((it) => [it.id.toLowerCase(), it]));

  let totalTokens = 0;
  let totalSpendUsd = 0;
  let datasetPricedRows = 0;
  let reportedCostRows = 0;
  let unavailableCostRows = 0;
  let opsLocalTokens = 0;
  let opsLeakTokens = 0;
  let opsLeakUsd = 0;
  let opsLeakEventCount = 0;
  let churnLeakTokens = 0;
  let churnLeakUsd = 0;
  let churnLeakEventCount = 0;
  let overlapTokens = 0;
  let overlapSpendUsd = 0;
  let annotationsScanned = 0;
  let sessionsScanned = 0;

  const tierSpend = {
    leadSpec: 0,
    buildCode: 0,
    docsCopy: 0,
    opsChecksAndTriage: 0,
    unassigned: 0,
  };
  const tierTokens = {
    leadSpec: 0,
    buildCode: 0,
    docsCopy: 0,
    opsChecksAndTriage: 0,
    unassigned: 0,
  };

  const modelStats = new Map();
  const findings = [];
  const attributedChurnIds = new Set();
  const reportedChurnIds = new Set();
  const annotationSessionIds = new Set();

  const recordModelUsage = (priced, leakedSpend, leakedTokens) => {
    const key = (priced.model || 'unknown').toLowerCase();
    const entry = modelStats.get(key) || {
      model: priced.model || 'unknown',
      provider: priced.matchedPricing ? priced.matchedPricing.provider : null,
      isLocal: priced.isLocal,
      pricingSource: priced.pricingSource,
      tokens: 0,
      spendUsd: 0,
      leakedTokens: 0,
      leakedSpendUsd: 0,
    };
    entry.tokens += priced.tokens.totalTokens;
    entry.spendUsd += Number(priced.costUsd) || 0;
    entry.leakedTokens += leakedTokens;
    entry.leakedSpendUsd += Number(leakedSpend) || 0;
    modelStats.set(key, entry);
  };

  const processTelemetryRow = (row, sourceKind) => {
    const priced = priceTelemetryRow(row, pricingResolver);
    const rowTokens = priced.tokens.totalTokens;
    const rowSpend = priced.costUsd;
    const tier = normalizeTierName(row.task_tier || row.taskTier || row.tier || '');
    const explicitLocalTokens = toNonNegInt(row.local_tokens ?? row.localTokensUsed ?? row.control_plane_tokens ?? row.controlPlaneTokens);

    const rawItemId = row.item_id ?? row.itemId ?? row.backlog_id ?? row.backlogId ?? '';
    const itemId = typeof rawItemId === 'string' && rawItemId.trim()
      ? sanitizeText(rawItemId.trim(), 32)
      : '';
    if (itemId && churnCappedIdSet.has(itemId.toLowerCase())) {
      attributedChurnIds.add(itemId.toLowerCase());
    }

    const rowRounds = toNonNegInt(row.review_rounds ?? row.reviewRounds);
    const rowStuckMins = Number(row.stuck_minutes ?? row.stuckMinutes) || 0;
    const rowStuckSecs = toNonNegInt(row.stuck_seconds ?? row.stuckSeconds);
    const rowChurn = Boolean(
      row.churn_capped === true ||
      row.churnCapped === true ||
      row.inv_llm_07 === true ||
      isChurnCapped({ reviewRounds: rowRounds, stuckMinutes: rowStuckMins, stuckSeconds: rowStuckSecs }) ||
      (itemId && churnCappedIdSet.has(itemId.toLowerCase()))
    );

    if (rowTokens === 0 && rowSpend === 0 && !isPlainObject(row.tierTokens)) {
      return;
    }

    totalTokens += rowTokens;
    totalSpendUsd += rowSpend;

    if (priced.pricingSource === 'litellm-model-pricing') {
      datasetPricedRows += 1;
    } else if (priced.pricingSource === 'reported') {
      reportedCostRows += 1;
    } else if (!priced.isLocal && rowTokens > 0) {
      unavailableCostRows += 1;
    }

    if (tier) {
      tierTokens[tier] += rowTokens;
      tierSpend[tier] += rowSpend;
    } else if (isPlainObject(row.tierTokens)) {
      let distributed = 0;
      for (const [rawK, rawVal] of Object.entries(row.tierTokens)) {
        const canon = normalizeTierName(rawK);
        const val = toNonNegInt(rawVal);
        if (canon && val > 0) {
          tierTokens[canon] += val;
          distributed += val;
        }
      }
      if (rowTokens > distributed) {
        tierTokens.unassigned += (rowTokens - distributed);
      }
      tierSpend.unassigned += rowSpend;
    } else {
      tierTokens.unassigned += rowTokens;
      tierSpend.unassigned += rowSpend;
    }

    if (priced.isLocal && (tier === 'opsChecksAndTriage' || !tier)) {
      opsLocalTokens += rowTokens;
    } else if (explicitLocalTokens > 0) {
      opsLocalTokens += explicitLocalTokens;
    }

    let rowOpsLeakTokens = 0;
    let rowOpsLeakUsd = 0;

    if (tier === 'opsChecksAndTriage' && !priced.isLocal) {
      const paidOpsTokens = Math.max(0, rowTokens - explicitLocalTokens);
      if (paidOpsTokens > 0) {
        rowOpsLeakTokens = paidOpsTokens;
        if (explicitLocalTokens === 0) {
          rowOpsLeakUsd = rowSpend;
        } else if (rowSpend > 0 && rowTokens > 0) {
          rowOpsLeakUsd = rowSpend * Math.min(1, paidOpsTokens / rowTokens);
        }
      }
    } else if (!tier && isPlainObject(row.tierTokens) && !priced.isLocal) {
      const opsBucketTokens = toNonNegInt(row.tierTokens.opsChecksAndTriage ?? row.tierTokens.ops_checks_and_triage);
      const paidOpsTokens = Math.max(0, opsBucketTokens - explicitLocalTokens);
      if (paidOpsTokens > 0) {
        rowOpsLeakTokens = paidOpsTokens;
        if (priced.matchedPricing) {
          const est = estimateTokenCostUsd({ totalTokens: paidOpsTokens }, priced.matchedPricing);
          rowOpsLeakUsd = est.computable ? Math.min(rowSpend > 0 ? rowSpend : est.costUsd, est.costUsd) : 0;
        } else if (rowSpend > 0) {
          const paidDenom = Math.max(1, rowTokens - explicitLocalTokens);
          rowOpsLeakUsd = roundUsd(rowSpend * Math.min(1, paidOpsTokens / paidDenom));
        }
      }
    }

    if (rowOpsLeakTokens > 0 || rowOpsLeakUsd > 0) {
      opsLeakEventCount += 1;
      opsLeakTokens += rowOpsLeakTokens;
      opsLeakUsd += rowOpsLeakUsd;
      findings.push({
        type: 'ops-tier-frontier-leakage',
        severity: 'high',
        source: sourceKind,
        ...(itemId ? { itemId } : {}),
        ...(priced.model ? { model: priced.model } : {}),
        tier: 'opsChecksAndTriage',
        tokens: rowOpsLeakTokens,
        leakedUsd: roundUsd(rowOpsLeakUsd),
        pricingSource: priced.pricingSource,
        message: `Paid frontier usage (${rowOpsLeakTokens} tok, $${roundUsd(rowOpsLeakUsd)}) on opsChecksAndTriage instead of $0 local control plane`,
      });
    }

    let rowChurnLeakTokens = 0;
    let rowChurnLeakUsd = 0;
    if (rowChurn && !priced.isLocal && (rowSpend > 0 || rowTokens > 0)) {
      rowChurnLeakTokens = rowTokens;
      rowChurnLeakUsd = rowSpend;
      churnLeakEventCount += 1;
      churnLeakTokens += rowChurnLeakTokens;
      churnLeakUsd += rowChurnLeakUsd;
      findings.push({
        type: 'inv-llm-07-churn-leakage',
        severity: 'high',
        source: sourceKind,
        ...(itemId ? { itemId } : {}),
        ...(priced.model ? { model: priced.model } : {}),
        tokens: rowChurnLeakTokens,
        leakedUsd: roundUsd(rowChurnLeakUsd),
        pricingSource: priced.pricingSource,
        message: `INV-LLM-07 churn-capped loop burned ${rowChurnLeakTokens} tok ($${roundUsd(rowChurnLeakUsd)}) for 0 VV`,
      });
    }

    let rowLeakedTokens = rowOpsLeakTokens + rowChurnLeakTokens;
    let rowLeakedUsd = rowOpsLeakUsd + rowChurnLeakUsd;
    if (rowOpsLeakTokens > 0 && rowChurnLeakTokens > 0) {
      const ovTok = Math.min(rowOpsLeakTokens, rowChurnLeakTokens);
      const ovUsd = Math.min(rowOpsLeakUsd, rowChurnLeakUsd);
      overlapTokens += ovTok;
      overlapSpendUsd += ovUsd;
      rowLeakedTokens -= ovTok;
      rowLeakedUsd -= ovUsd;
    }

    recordModelUsage(priced, rowLeakedUsd, rowLeakedTokens);
  };

  const annPath = path.join(resolvedCwd, '.ai-audit', 'annotations.jsonl');
  const annRaw = readTextSafe(annPath, MAX_TELEMETRY_BYTES, 'VIBES annotations', resolvedCwd, { strictSymlink: true });
  if (annRaw) {
    for (const line of annRaw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const row = JSON.parse(t);
        if (!isPlainObject(row)) continue;
        annotationsScanned += 1;
        const sid = row.session_id ?? row.sessionId;
        const hasUsage = extractRowTokens(row).totalTokens > 0 || extractReportedCost(row).hasReported;
        if (typeof sid === 'string' && sid.trim() && hasUsage) {
          annotationSessionIds.add(sid.trim());
        }
        processTelemetryRow(row, 'annotations');
      } catch { /* ignore malformed row */ }
    }
  }

  for (const ns of ['rainmaker', 'neckbeard']) {
    const sessPath = path.join(configBase(env), ns, 'telemetry', 'sessions.jsonl');
    const sessRaw = readTextSafe(sessPath, MAX_TELEMETRY_BYTES, `${ns} telemetry sessions`, null, { strictSymlink: true });
    if (!sessRaw) continue;
    for (const line of sessRaw.split('\n')) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const row = JSON.parse(t);
        if (!isPlainObject(row)) continue;
        if (row.project && row.project !== projectBase) continue;
        const sid = row.sessionId ?? row.session_id;
        if (typeof sid === 'string' && sid.trim() && annotationSessionIds.has(sid.trim())) {
          continue;
        }
        sessionsScanned += 1;
        processTelemetryRow(row, `${ns}-sessions`);
      } catch { /* ignore malformed row */ }
    }
  }

  // Account for churn-capped backlog items that carry inline token/cost telemetry not seen in JSONL logs.
  for (const item of churnCappedItems) {
    if (attributedChurnIds.has(item.id.toLowerCase())) continue;
    const rawItem = (inputData.items || []).find((r) => isPlainObject(r) && String(r.id || '').trim().toLowerCase() === item.id.toLowerCase());
    if (!rawItem) continue;
    const priced = priceTelemetryRow(rawItem, pricingResolver);
    if (priced.isLocal || (priced.tokens.totalTokens === 0 && priced.costUsd === 0)) continue;
    totalTokens += priced.tokens.totalTokens;
    totalSpendUsd += priced.costUsd;
    if (priced.pricingSource === 'litellm-model-pricing') datasetPricedRows += 1;
    else if (priced.pricingSource === 'reported') reportedCostRows += 1;
    churnLeakEventCount += 1;
    churnLeakTokens += priced.tokens.totalTokens;
    churnLeakUsd += priced.costUsd;
    recordModelUsage(priced, priced.costUsd, priced.tokens.totalTokens);
    reportedChurnIds.add(item.id.toLowerCase());
    findings.push({
      type: 'inv-llm-07-churn-leakage',
      severity: 'high',
      source: 'ledger',
      itemId: item.id,
      ...(priced.model ? { model: priced.model } : {}),
      tokens: priced.tokens.totalTokens,
      leakedUsd: roundUsd(priced.costUsd),
      pricingSource: priced.pricingSource,
      message: `INV-LLM-07 churn-capped item ${item.id} burned ${priced.tokens.totalTokens} tok ($${roundUsd(priced.costUsd)}) for 0 VV`,
    });
  }

  // Flag unattributed churn-capped backlog items (0 VV governance warning even without per-item cost).
  for (const item of churnCappedItems) {
    const idLower = item.id.toLowerCase();
    if (attributedChurnIds.has(idLower) || reportedChurnIds.has(idLower)) continue;
    const matchedItem = churnItemById.get(idLower);
    if (!matchedItem) continue;
    findings.push({
      type: 'inv-llm-07-churn-cap-active',
      severity: 'warning',
      source: 'ledger',
      itemId: matchedItem.id,
      tokens: 0,
      leakedUsd: 0,
      message: `Item ${matchedItem.id} hit INV-LLM-07 churn cap (${(matchedItem.churnReasons || []).join(', ') || 'churnCapped'}) -> 0 VV; PropellerHead re-slice required`,
    });
  }

  if (!studioRouting.configured || !studioRouting.localControlPlaneActive) {
    findings.push({
      type: 'local-control-plane-unconfigured',
      severity: 'warning',
      source: 'studio-setup',
      tokens: 0,
      leakedUsd: 0,
      message: 'Local $0 control plane (routing.controlPlane.kind === "local-llm") is not active in studio-setup.json',
    });
  }
  const opsTierLabel = studioRouting.taskTiers.opsChecksAndTriage;
  if (opsTierLabel && FRONTIER_TIER_LABEL_RE.test(opsTierLabel) && !LOCAL_TIER_LABEL_RE.test(opsTierLabel)) {
    findings.push({
      type: 'ops-tier-routed-to-frontier',
      severity: 'high',
      source: 'studio-setup',
      tokens: 0,
      leakedUsd: 0,
      message: `studio-setup.json routes opsChecksAndTriage to paid tier "${opsTierLabel}" instead of $0 local control plane`,
    });
  }

  totalSpendUsd = roundUsd(totalSpendUsd);
  const opsLeakUsdRounded = roundUsd(opsLeakUsd);
  const churnLeakUsdRounded = roundUsd(churnLeakUsd);
  const overlapSpendRounded = roundUsd(overlapSpendUsd);
  const rawLeakedTokens = Math.max(0, opsLeakTokens + churnLeakTokens - overlapTokens);
  const totalLeakedTokens = totalTokens > 0 ? Math.min(totalTokens, rawLeakedTokens) : rawLeakedTokens;
  const totalLeakedSpendUsd = roundUsd(Math.min(totalSpendUsd, Math.max(0, opsLeakUsd + churnLeakUsd - overlapSpendUsd)));

  const recoverableSpendUsd = totalLeakedSpendUsd;
  const recoverablePctOfSpend = totalSpendUsd > 0 ? +((recoverableSpendUsd / totalSpendUsd) * 100).toFixed(1) : 0;
  const projectedSpendUsd = roundUsd(Math.max(0, totalSpendUsd - recoverableSpendUsd));
  const currentVvPerDollar = totalSpendUsd > 0 ? +(verifiedValueTotal / totalSpendUsd).toFixed(2) : verifiedValueTotal;
  const projectedVvPerDollar = projectedSpendUsd > 0 ? +(verifiedValueTotal / projectedSpendUsd).toFixed(2) : verifiedValueTotal;
  const vvPerDollarDelta = +(projectedVvPerDollar - currentVvPerDollar).toFixed(2);
  const vvPerDollarLiftPct = currentVvPerDollar > 0
    ? +(((projectedVvPerDollar - currentVvPerDollar) / currentVvPerDollar) * 100).toFixed(1)
    : 0;

  const pricingSource = datasetPricedRows > 0
    ? 'litellm-model-pricing'
    : ((reportedCostRows > 0 || totalSpendUsd > 0) ? 'reported' : 'unavailable');

  const recommendations = [];
  if (opsLeakTokens > 0 || opsLeakUsdRounded > 0 || !studioRouting.opsTierConfiguredLocal) {
    recommendations.push('Route opsChecksAndTriage (inbox triage, health checks, delta briefs) to $0 local-llm control plane');
  }
  if (churnLeakTokens > 0 || churnLeakUsdRounded > 0 || churnCappedItems.length > 0) {
    recommendations.push('Enforce INV-LLM-07: halt at >3 review rounds or >20m stuck (0 VV) and trigger PropellerHead re-slice');
  }
  if (!pricingResolver.synced) {
    recommendations.push('Sync litellm-model-pricing under $CREW_CONFIG_DIR/datasets/ for token-level rate auditing');
  }

  const roundedTierSpend = {
    leadSpec: roundUsd(tierSpend.leadSpec),
    buildCode: roundUsd(tierSpend.buildCode),
    docsCopy: roundUsd(tierSpend.docsCopy),
    opsChecksAndTriage: roundUsd(tierSpend.opsChecksAndTriage),
    unassigned: roundUsd(tierSpend.unassigned),
  };
  const roundedModels = [...modelStats.values()].map((entry) => ({
    ...entry,
    spendUsd: roundUsd(entry.spendUsd),
    leakedSpendUsd: roundUsd(entry.leakedSpendUsd),
  }));

  const hasFrontierOpsRouting = findings.some((f) => f.type === 'ops-tier-routed-to-frontier');
  const pass = totalLeakedSpendUsd === 0 && opsLeakTokens === 0 && churnLeakTokens === 0 && churnCappedItems.length === 0 && !hasFrontierOpsRouting;

  return {
    ok: true,
    schemaVersion: 1,
    gate: 'tier-roi',
    mode: 'audit-tiers',
    pass,
    pricingSource,
    pricingDatasetSynced: pricingResolver.synced,
    pricingDatasetVersion: pricingResolver.version,
    pricingDatasetStatus: pricingResolver.status,
    offlineFallback: !pricingResolver.synced,
    ledgerFound: Boolean(inputData.ledgerFound),
    ledgerSource: inputData.ledgerSource || 'none',
    annotationsScanned,
    sessionsScanned,
    verifiedValueTotal,
    totalTokens,
    totalSpendUsd,
    opsLocalTokens,
    tierTokens,
    tierSpend: roundedTierSpend,
    studioRouting,
    leakage: {
      opsChecksAndTriage: {
        events: opsLeakEventCount,
        tokens: opsLeakTokens,
        spendUsd: opsLeakUsdRounded,
      },
      invLlm07Churn: {
        events: churnLeakEventCount,
        churnCappedItems: churnCappedItems.length,
        tokens: churnLeakTokens,
        spendUsd: churnLeakUsdRounded,
      },
      overlapTokens,
      overlapSpendUsd: overlapSpendRounded,
      totalLeakedTokens,
      totalLeakedSpendUsd,
    },
    recovery: {
      recoverableSpendUsd,
      recoverablePctOfSpend,
      projectedSpendUsd,
      currentVvPerDollar,
      projectedVvPerDollar,
      vvPerDollarDelta,
      vvPerDollarLiftPct,
    },
    datasetPricedRows,
    reportedCostRows,
    unavailableCostRows,
    models: roundedModels,
    findings,
    recommendations,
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

function isP0SafeItem(item) {
  if (!item || typeof item !== 'object') return false;
  return Boolean(
    item.isSafeGateFailure === true ||
    item.priority === 'P0-MUST-FIX' ||
    item.priority === 'P0' ||
    item.bucket === 'P0-MUST-FIX'
  );
}

function selectWithP0Preserved(list, limit, isBlockerFn = isP0SafeItem, mapFn = (x) => x) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const blockers = [];
  const others = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (isBlockerFn(item)) {
      blockers.push(mapFn(item));
    } else {
      others.push(item);
    }
  }
  if (limit <= 0) return blockers;
  const extraCount = Math.max(0, limit - blockers.length);
  return [...blockers, ...others.slice(0, extraCount).map(mapFn)];
}

function slimItem(item) {
  return {
    id: item.id,
    ...(item.bucket ? { bucket: item.bucket } : {}),
    ...(item.gateStatus ? { gateStatus: item.gateStatus } : {}),
    ...(item.pass !== undefined ? { pass: item.pass } : {}),
    priority: item.priority,
    valueScore: item.valueScore,
    ...(item.verifiedValue !== undefined ? { verifiedValue: item.verifiedValue } : {}),
    ...(item.status !== undefined ? { status: item.status } : {}),
    ...(item.churnCapped !== undefined ? { churnCapped: item.churnCapped } : {}),
    ...(item.isSafeGateFailure ? { isSafeGateFailure: true } : {}),
  };
}

function buildCompactSummary(payload, outputPath, limit) {
  if (payload.mode === 'check-diff') {
    const viols = Array.isArray(payload.violations) ? payload.violations : [];
    const violSlice = limit > 0 ? viols.slice(0, limit) : viols.slice(0, Math.min(viols.length, 4));
    return {
      ok: payload.ok,
      schemaVersion: payload.schemaVersion,
      gate: payload.gate,
      mode: payload.mode,
      baseRef: payload.baseRef,
      pass: payload.pass,
      addedDeps: payload.addedDeps,
      filesTouchedCount: payload.filesTouchedCount,
      locAdded: payload.locAdded,
      locRemoved: payload.locRemoved,
      netLocDelta: payload.netLocDelta,
      bridgeDelta: payload.bridgeDelta,
      violationCount: viols.length,
      violations: violSlice,
      filesTouched: Array.isArray(payload.filesTouched) && limit > 0 ? payload.filesTouched.slice(0, limit) : [],
      truncated: true,
      outputPath,
    };
  }

  if (payload.mode === 'audit-delivery') {
    const crossStoreBlockers = Array.isArray(payload.crossStoreBlockers) ? payload.crossStoreBlockers : [];
    const ordered = Array.isArray(payload.items)
      ? [...payload.items].sort((a, b) => {
          const aScore = isP0SafeItem(a) ? 0 : (a && a.pass === false ? 1 : 2);
          const bScore = isP0SafeItem(b) ? 0 : (b && b.pass === false ? 1 : 2);
          return aScore - bScore;
        })
      : [];
    const items = selectWithP0Preserved(ordered, limit, isP0SafeItem, slimItem);
    return {
      ok: payload.ok,
      schemaVersion: payload.schemaVersion,
      gate: payload.gate,
      mode: payload.mode,
      requestedId: payload.requestedId,
      found: payload.found,
      pass: payload.pass,
      totalAudited: payload.totalAudited,
      deliveredCount: payload.deliveredCount,
      passedCount: payload.passedCount,
      failedCount: payload.failedCount,
      churnCappedCount: payload.churnCappedCount,
      proseOnlyRejectedCount: payload.proseOnlyRejectedCount,
      verifiedValueTotal: payload.verifiedValueTotal,
      reSliceRequired: payload.reSliceRequired,
      ...(payload.reSliceAction ? { reSliceAction: payload.reSliceAction } : {}),
      crossStoreStatus: payload.crossStoreStatus,
      crossStoreBlockers,
      items,
      truncated: true,
      outputPath,
    };
  }

  if (payload.mode === 'triage-inbox') {
    const preservedItems = selectWithP0Preserved(payload.items, limit, isP0SafeItem, slimItem);
    const p0Bucket = Array.isArray(payload.items) ? payload.items.filter(isP0SafeItem).map(slimItem) : [];
    const censors = Array.isArray(payload.censorshipViolations) ? payload.censorshipViolations : [];
    const refusals = Array.isArray(payload.untrustedRefusals) ? payload.untrustedRefusals : [];
    return {
      ok: payload.ok,
      schemaVersion: payload.schemaVersion,
      gate: payload.gate,
      mode: payload.mode,
      readOnly: payload.readOnly,
      inboxFound: payload.inboxFound,
      pass: payload.pass,
      totalRawLines: payload.totalRawLines,
      parsedCount: payload.parsedCount,
      deduplicatedCount: payload.deduplicatedCount,
      duplicateCount: payload.duplicateCount,
      skippedNonPendingCount: payload.skippedNonPendingCount,
      censorshipViolationCount: payload.censorshipViolationCount,
      malformedLineCount: payload.malformedLineCount,
      untrustedRefusalCount: payload.untrustedRefusalCount,
      counts: payload.counts,
      censorshipViolations: limit > 0 ? censors.slice(0, limit) : censors.slice(0, Math.min(censors.length, 4)),
      untrustedRefusals: limit > 0 ? refusals.slice(0, limit) : refusals.slice(0, Math.min(refusals.length, 4)),
      ...(p0Bucket.length > 0 ? { buckets: { 'P0-MUST-FIX': p0Bucket } } : {}),
      items: preservedItems,
      truncated: true,
      outputPath,
    };
  }

  if (payload.mode === 'audit-tiers') {
    const rawFindings = Array.isArray(payload.findings) ? payload.findings : [];
    const sortedFindings = [...rawFindings].sort((a, b) => {
      const aHigh = a && a.severity === 'high' ? 0 : 1;
      const bHigh = b && b.severity === 'high' ? 0 : 1;
      return aHigh - bHigh;
    });
    return {
      ok: payload.ok,
      schemaVersion: payload.schemaVersion,
      gate: payload.gate,
      mode: payload.mode,
      pass: payload.pass,
      pricingSource: payload.pricingSource,
      pricingDatasetSynced: payload.pricingDatasetSynced,
      pricingDatasetVersion: payload.pricingDatasetVersion,
      pricingDatasetStatus: payload.pricingDatasetStatus,
      offlineFallback: payload.offlineFallback,
      verifiedValueTotal: payload.verifiedValueTotal,
      totalTokens: payload.totalTokens,
      totalSpendUsd: payload.totalSpendUsd,
      opsLocalTokens: payload.opsLocalTokens,
      studioRouting: payload.studioRouting,
      leakage: payload.leakage,
      recovery: payload.recovery,
      modelsCount: Array.isArray(payload.models) ? payload.models.length : 0,
      models: Array.isArray(payload.models) && limit > 0 ? payload.models.slice(0, limit) : [],
      findingsCount: sortedFindings.length,
      findings: limit > 0 ? sortedFindings.slice(0, limit) : sortedFindings.filter((f) => f && f.severity === 'high'),
      recommendations: Array.isArray(payload.recommendations) ? payload.recommendations.slice(0, Math.max(1, limit)) : [],
      truncated: true,
      outputPath,
    };
  }

  const summary = {
    ok: payload.ok,
    schemaVersion: payload.schemaVersion,
    ...(payload.evaluatorSource ? { evaluatorSource: payload.evaluatorSource } : {}),
    ...(payload.engineRequested ? { engineRequested: payload.engineRequested } : {}),
    ...(payload.foundryFallback !== undefined ? { foundryFallback: payload.foundryFallback } : {}),
    ...(payload.foundryReason ? { foundryReason: payload.foundryReason } : {}),
    modes: payload.modes,
    ...(payload.pass !== undefined ? { pass: payload.pass } : {}),
    truncated: true,
    outputPath,
  };

  if (payload.roi) {
    summary.roi = Array.isArray(payload.roi.pricedModels) && payload.roi.pricedModels.length > limit
      ? { ...payload.roi, pricedModelsCount: payload.roi.pricedModels.length, pricedModels: limit > 0 ? payload.roi.pricedModels.slice(0, limit) : [] }
      : payload.roi;
  }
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
      aboveCutline: selectWithP0Preserved(payload.cutline.aboveCutline, limit, isP0SafeItem, slimItem),
      belowCutline: limit > 0 ? payload.cutline.belowCutline.slice(0, limit).map(slimItem) : [],
    };
  }

  if (payload.checkDiff) {
    summary.checkDiff = buildCompactSummary(payload.checkDiff, outputPath, limit);
  }
  if (payload.auditDelivery) {
    summary.auditDelivery = buildCompactSummary(payload.auditDelivery, outputPath, limit);
  }
  if (payload.triageInbox) {
    summary.triageInbox = buildCompactSummary(payload.triageInbox, outputPath, limit);
  }
  if (payload.auditTiers) {
    summary.auditTiers = buildCompactSummary(payload.auditTiers, outputPath, limit);
  }

  if (Array.isArray(payload.items)) {
    summary.totalItems = payload.items.length;
    summary.items = selectWithP0Preserved(payload.items, limit, isP0SafeItem, slimItem);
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

  const displayOutPath = options.outPath || options.defaultOutPath || path.join('.local', 'roi-report.json');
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

  const allP0Map = new Map();
  const collectP0 = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (isP0SafeItem(item) && item.id && !allP0Map.has(item.id)) {
        allP0Map.set(item.id, { id: item.id, priority: 'P0-MUST-FIX', isSafeGateFailure: true });
      }
    }
  };
  collectP0(payload.items);
  if (payload.cutline) collectP0(payload.cutline.aboveCutline);
  if (payload.auditDelivery) collectP0(payload.auditDelivery.items);
  if (payload.triageInbox) collectP0(payload.triageInbox.items);
  const allP0 = [...allP0Map.values()];
  const crossBlockers = Array.isArray(payload.crossStoreBlockers)
    ? payload.crossStoreBlockers
    : (payload.auditDelivery && Array.isArray(payload.auditDelivery.crossStoreBlockers) ? payload.auditDelivery.crossStoreBlockers : []);

  const buildMinimal = (p0Slice, csSlice) => ({
    ok: Boolean(payload.ok),
    ...(payload.gate ? { gate: payload.gate } : {}),
    ...(payload.mode ? { mode: payload.mode } : {}),
    ...(payload.pass !== undefined ? { pass: Boolean(payload.pass) } : {}),
    ...(payload.evaluatorSource ? { evaluatorSource: payload.evaluatorSource } : {}),
    truncated: true,
    outputPath: displayOutPath,
    ...(payload.roi ? {
      verifiedValueTotal: payload.roi.verifiedValueTotal,
      vvPerMillionTokens: payload.roi.vvPerMillionTokens,
      churnCappedCount: payload.roi.churnCappedCount,
    } : {}),
    ...(allP0.length > 0 ? { totalP0Count: allP0.length, preservedP0Count: p0Slice.length, p0Blockers: p0Slice } : {}),
    ...(csSlice.length > 0 ? { crossStoreBlockers: csSlice } : {}),
  });

  const minimal = buildMinimal(allP0, crossBlockers);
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

  for (const cap of [32, 16, 8, 4, 1, 0]) {
    const trimmed = buildMinimal(allP0.slice(0, cap), crossBlockers.slice(0, cap));
    const trimmedJson = JSON.stringify(trimmed);
    if (Buffer.byteLength(trimmedJson, 'utf8') <= jsonBudget) {
      return {
        json: trimmedJson,
        bytes: Buffer.byteLength(trimmedJson, 'utf8'),
        truncated: true,
        outputPath: displayOutPath,
        data: trimmed,
      };
    }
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

function enforceBoundedToonOutput(payload, options = {}) {
  const cwd = options.cwd || process.cwd();
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_STDOUT_BYTES;
  // Reserve 1 byte for trailing newline when printed to stdout.
  const toonBudget = Math.max(64, maxBytes - 1);

  let wroteExplicitOut = false;
  if (options.outPath) {
    writeSpillFile(options.outPath, payload, cwd);
    wroteExplicitOut = true;
  }

  const directPayload = options.outPath
    ? { ...payload, truncated: false, outputPath: options.outPath }
    : payload;
  const directToon = encodeToon(directPayload);
  const directBytes = Buffer.byteLength(directToon, 'utf8');
  if (directBytes <= toonBudget) {
    return {
      toon: directToon,
      bytes: directBytes,
      truncated: false,
      outputPath: options.outPath || null,
    };
  }

  const displayOutPath = options.outPath || options.defaultOutPath || path.join('.local', 'roi-report.json');
  if (!wroteExplicitOut) {
    writeSpillFile(displayOutPath, payload, cwd);
  }

  const toon = capToonPayload({ ...payload, outputPath: displayOutPath }, toonBudget);
  return {
    toon,
    bytes: Buffer.byteLength(toon, 'utf8'),
    truncated: true,
    outputPath: displayOutPath,
  };
}

function formatHumanSummary(report, outputPath = null) {
  if (report.mode === 'check-diff') {
    const lines = [
      `RainMaker Cut-to-Bone Gate (--check-diff): ${report.pass ? 'PASS' : 'FAIL'} (base=${report.baseRef || 'working-tree'})`,
      `Diff: files=${report.filesTouchedCount} | LOC +${report.locAdded}/-${report.locRemoved} (net ${report.netLocDelta >= 0 ? '+' : ''}${report.netLocDelta}) | addedDeps=${(report.addedDeps || []).length} | bridgeDelta=${report.bridgeDelta}`,
    ];
    if (Array.isArray(report.violations) && report.violations.length > 0) {
      lines.push(`Violations (${report.violations.length}): ${report.violations.slice(0, 4).map((v) => v.message).join(' ; ')}`);
    }
    if (outputPath) lines.push(`Full report: ${outputPath}`);
    return lines.join('\n').slice(0, MAX_STDOUT_BYTES - 1);
  }

  if (report.mode === 'audit-delivery') {
    const lines = [
      `RainMaker Measured Gate (--audit-delivery): ${report.pass ? 'PASS' : 'FAIL'} | audited=${report.totalAudited} | delivered=${report.deliveredCount} | VV=${report.verifiedValueTotal}`,
      `Gates: failed=${report.failedCount} | churnCapped=${report.churnCappedCount} | proseRejected=${report.proseOnlyRejectedCount} | blockers=${(report.crossStoreBlockers || []).length}`,
    ];
    if (report.reSliceAction) {
      lines.push(`INV-LLM-07 Action: trigger ${report.reSliceAction} re-slice (0 VV)`);
    }
    if (outputPath) lines.push(`Full report: ${outputPath}`);
    return lines.join('\n').slice(0, MAX_STDOUT_BYTES - 1);
  }

  if (report.mode === 'triage-inbox') {
    const c = report.counts || {};
    const lines = [
      `RainMaker Valuable Gate (--triage-inbox): ${report.pass ? 'PASS' : 'FAIL'} | readOnly=true | unique=${report.deduplicatedCount} (dupes=${report.duplicateCount})`,
      `Buckets: P0=${c['P0-MUST-FIX'] || 0} | Promote=${c.Promote || 0} | Defer=${c.Defer || 0} | Cut=${c.Cut || 0} | censorshipViolations=${report.censorshipViolationCount} | untrustedRefusals=${report.untrustedRefusalCount}`,
    ];
    if (outputPath) lines.push(`Full report: ${outputPath}`);
    return lines.join('\n').slice(0, MAX_STDOUT_BYTES - 1);
  }

  if (report.mode === 'audit-tiers') {
    const l = report.leakage || {};
    const rec = report.recovery || {};
    const ops = l.opsChecksAndTriage || {};
    const churn = l.invLlm07Churn || {};
    const lines = [
      `RainMaker Tier ROI Audit (--audit-tiers): ${report.pass ? 'PASS' : 'LEAKAGE_DETECTED'} | pricing=${report.pricingSource || 'unavailable'} (synced=${Boolean(report.pricingDatasetSynced)})`,
      `Spend: $${report.totalSpendUsd} (${report.totalTokens} tok) | Leaked: $${l.totalLeakedSpendUsd || 0} (ops=$${ops.spendUsd || 0}/${ops.tokens || 0} tok, churn=$${churn.spendUsd || 0}/${churn.tokens || 0} tok)`,
      `Recovery: -$${rec.recoverableSpendUsd || 0} (${rec.recoverablePctOfSpend || 0}%) | VV/$: ${rec.currentVvPerDollar || 0} -> ${rec.projectedVvPerDollar || 0} (+${rec.vvPerDollarDelta || 0})`,
    ];
    if (outputPath) lines.push(`Full report: ${outputPath}`);
    return lines.join('\n').slice(0, MAX_STDOUT_BYTES - 1);
  }

  const lines = [
    `RainMaker ROI Engine (${report.evaluatorSource || '3-gate'}, engine=${report.engineRequested || 'local'}${report.foundryFallback ? `, fallback=${report.foundryReason}` : ''})`,
  ];
  if (report.roi) {
    const r = report.roi;
    lines.push(
      `ROI: VV=${r.verifiedValueTotal} | VV/1M tok=${r.vvPerMillionTokens} (${r.totalTokens} tok) | Spend=$${r.totalSpendUsd}/$${r.budgetCapUsd} (${r.pricingSource || 'unavailable'}) | VV/$=${r.vvPerDollar} | INV-LLM-07 churn-capped=${r.churnCappedCount}`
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
  if (report.checkDiff) {
    lines.push(`Cut-to-Bone (--check-diff): ${report.checkDiff.pass ? 'PASS' : 'FAIL'} (files=${report.checkDiff.filesTouchedCount}, bridgeDelta=${report.checkDiff.bridgeDelta})`);
  }
  if (report.auditDelivery) {
    lines.push(`Measured (--audit-delivery): ${report.auditDelivery.pass ? 'PASS' : 'FAIL'} (VV=${report.auditDelivery.verifiedValueTotal}, churnCapped=${report.auditDelivery.churnCappedCount})`);
  }
  if (report.triageInbox) {
    lines.push(`Valuable (--triage-inbox): ${report.triageInbox.pass ? 'PASS' : 'FAIL'} (unique=${report.triageInbox.deduplicatedCount}, censorshipViolations=${report.triageInbox.censorshipViolationCount})`);
  }
  if (report.auditTiers) {
    const r = report.auditTiers.recovery || {};
    const l = report.auditTiers.leakage || {};
    lines.push(`Tier Audit (--audit-tiers): ${report.auditTiers.pass ? 'PASS' : 'LEAKAGE'} (leaked=$${l.totalLeakedSpendUsd || 0}, VV/$ +${r.vvPerDollarDelta || 0})`);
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
  let baseRef = null;
  let itemId = null;
  let sawJson = false;
  let sawToon = false;
  const seenFormats = new Set();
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
    } else if (arg === '--check-diff') {
      modes.add('check-diff');
    } else if (arg === '--audit-delivery') {
      modes.add('audit-delivery');
    } else if (arg === '--triage-inbox') {
      modes.add('triage-inbox');
    } else if (arg === '--audit-tiers') {
      modes.add('audit-tiers');
    } else if (arg === '--json') {
      sawJson = true;
    } else if (arg === '--toon') {
      sawToon = true;
    } else if (arg === '--format' || arg.startsWith('--format=')) {
      const { value, nextIdx } = takeValue(arg, i, '--format');
      i = nextIdx;
      seenFormats.add(parseOutputFormatFlag(value));
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--base' || arg.startsWith('--base=')) {
      const { value, nextIdx } = takeValue(arg, i, '--base');
      i = nextIdx;
      baseRef = validateGitRef(value);
    } else if (arg === '--id' || arg.startsWith('--id=')) {
      const { value, nextIdx } = takeValue(arg, i, '--id');
      i = nextIdx;
      if (!String(value || '').trim()) throw new Error('Missing value for --id');
      itemId = String(value).trim();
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

  if (seenFormats.size > 1) {
    throw new Error(`Conflicting --format values: ${[...seenFormats].join(', ')}`);
  }
  const explicitFormat = seenFormats.size === 1 ? [...seenFormats][0] : null;
  if (sawJson && sawToon) {
    throw new Error('Conflicting output flags: --json and --toon cannot be combined');
  }
  if (sawJson && explicitFormat === 'toon') {
    throw new Error('Conflicting output flags: --json and --format toon cannot be combined');
  }
  if (sawToon && explicitFormat === 'json') {
    throw new Error('Conflicting output flags: --toon and --format json cannot be combined');
  }

  const format = explicitFormat || (sawJson ? 'json' : (sawToon ? 'toon' : 'text'));
  if (modes.size === 0) modes.add('roi');
  return {
    modes,
    engine,
    inputPath,
    outPath,
    cwd,
    baseRef,
    itemId,
    json: format === 'json',
    toon: format === 'toon',
    format,
    help,
  };
}

function cliHelpText() {
  return [
    'Usage: node engine/roi-calc.js [--score] [--cutline] [--pace] [--roi]',
    '  [--check-diff [--base <ref>]] [--audit-delivery [--id <VAL-XX>]] [--triage-inbox] [--audit-tiers]',
    '  [--engine auto|foundry|local] [--input <path>] [--out <path>] [--cwd <path>] [--json | --format json|toon | --toon]',
  ].join('\n');
}

function detectRequestedErrorFormat(argv, err) {
  const msg = String((err && err.message) || '');
  if ((err && err.code === 'INVALID_OUTPUT_FORMAT') || /--format|--toon|Conflicting output flags/i.test(msg)) {
    return 'text';
  }
  let explicit = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') explicit = 'json';
    else if (a === '--toon') explicit = 'toon';
    else if (a.startsWith('--format=')) {
      const v = a.slice('--format='.length).trim().toLowerCase();
      if (v === 'json' || v === 'toon') explicit = v;
    } else if (a === '--format' && i + 1 < argv.length) {
      const v = String(argv[i + 1]).trim().toLowerCase();
      if (v === 'json' || v === 'toon') explicit = v;
    }
  }
  return explicit || 'text';
}

function runCli(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    const errFmt = detectRequestedErrorFormat(argv, err);
    if (errFmt === 'json') {
      const errOut = enforceBoundedJsonOutput(
        { ok: false, error: sanitizeText(err.message, 240), code: 'CLI_ARG_ERROR' },
        { maxBytes: MAX_STDOUT_BYTES }
      );
      process.stdout.write(errOut.json + '\n');
    } else if (errFmt === 'toon') {
      const errToon = capToonPayload(
        { ok: false, error: sanitizeText(err.message, 240), code: 'CLI_ARG_ERROR' },
        MAX_STDOUT_BYTES - 1
      );
      process.stdout.write(errToon + '\n');
    } else {
      process.stderr.write(`${sanitizeText(err.message, 500)}\n`);
    }
    return 2;
  }

  if (opts.help) {
    process.stdout.write(cliHelpText() + '\n');
    return 0;
  }

  try {
    const resolvedCwd = path.resolve(opts.cwd);
    const roiModes = new Set([...opts.modes].filter((m) => m === 'score' || m === 'cutline' || m === 'pace' || m === 'roi'));
    const hasCheckDiff = opts.modes.has('check-diff');
    const hasAuditDelivery = opts.modes.has('audit-delivery');
    const hasTriageInbox = opts.modes.has('triage-inbox');
    const hasAuditTiers = opts.modes.has('audit-tiers');

    let selected;
    let defaultOutPath = path.join('.local', 'roi-report.json');

    if (roiModes.size === 0 && opts.modes.size === 1) {
      if (hasCheckDiff) {
        selected = checkDiffCutline({ cwd: resolvedCwd, env, baseRef: opts.baseRef, inputPath: opts.inputPath });
        defaultOutPath = path.join('.local', 'check-diff-report.json');
      } else if (hasAuditDelivery) {
        selected = auditDeliveryGate({ cwd: resolvedCwd, env, itemId: opts.itemId, inputPath: opts.inputPath });
        defaultOutPath = path.join('.local', 'audit-delivery-report.json');
      } else if (hasTriageInbox) {
        selected = triageInboxReadOnly({ cwd: resolvedCwd, inputPath: opts.inputPath });
        defaultOutPath = path.join('.local', 'triage-inbox-report.json');
      } else if (hasAuditTiers) {
        selected = auditTiersLeakage({ cwd: resolvedCwd, env, inputPath: opts.inputPath });
        defaultOutPath = path.join('.local', 'audit-tiers-report.json');
      }
    } else {
      let basePayload = { ok: true, schemaVersion: 1, modes: [...opts.modes] };
      const sharedPricingResolver = (roiModes.size > 0 || hasAuditTiers) ? createModelPricingResolver(env) : null;
      if (roiModes.size > 0) {
        const inputData = loadInputPayload(opts.inputPath, resolvedCwd, env);
        const telemetry = collectLocalTelemetry(resolvedCwd, env, { pricingResolver: sharedPricingResolver });
        const fullReport = evaluateWithEngine(inputData, telemetry, {
          cwd: resolvedCwd,
          env,
          engine: opts.engine,
          pricingResolver: sharedPricingResolver,
        });
        basePayload = {
          ...selectModePayload(fullReport, roiModes),
          modes: [...opts.modes],
        };
      }
      if (hasCheckDiff) {
        basePayload.checkDiff = checkDiffCutline({ cwd: resolvedCwd, env, baseRef: opts.baseRef, inputPath: opts.inputPath });
      }
      if (hasAuditDelivery) {
        basePayload.auditDelivery = auditDeliveryGate({ cwd: resolvedCwd, env, itemId: opts.itemId, inputPath: opts.inputPath });
      }
      if (hasTriageInbox) {
        basePayload.triageInbox = triageInboxReadOnly({ cwd: resolvedCwd, inputPath: opts.inputPath });
      }
      if (hasAuditTiers) {
        basePayload.auditTiers = auditTiersLeakage({
          cwd: resolvedCwd,
          env,
          inputPath: opts.inputPath,
          pricingResolver: sharedPricingResolver,
        });
      }
      if (hasCheckDiff || hasAuditDelivery || hasTriageInbox || hasAuditTiers) {
        basePayload.pass = (
          (basePayload.checkDiff ? basePayload.checkDiff.pass : true) &&
          (basePayload.auditDelivery ? basePayload.auditDelivery.pass : true) &&
          (basePayload.triageInbox ? basePayload.triageInbox.pass : true) &&
          (basePayload.auditTiers ? basePayload.auditTiers.pass : true)
        );
      }
      selected = basePayload;
    }

    if (opts.format === 'toon') {
      const boundedToon = enforceBoundedToonOutput(selected, {
        cwd: resolvedCwd,
        outPath: opts.outPath,
        defaultOutPath,
        maxBytes: MAX_STDOUT_BYTES,
      });
      process.stdout.write(boundedToon.toon + '\n');
    } else {
      const bounded = enforceBoundedJsonOutput(selected, {
        cwd: resolvedCwd,
        outPath: opts.outPath,
        defaultOutPath,
        maxBytes: MAX_STDOUT_BYTES,
      });

      if (opts.json) {
        process.stdout.write(bounded.json + '\n');
      } else {
        process.stdout.write(formatHumanSummary(bounded.data, bounded.outputPath) + '\n');
      }
    }
    return 0;
  } catch (err) {
    if (opts.format === 'toon') {
      const errToon = capToonPayload(
        { ok: false, error: sanitizeText(err.message, 240), code: err.code || 'ROI_CALC_ERROR' },
        MAX_STDOUT_BYTES - 1
      );
      process.stdout.write(errToon + '\n');
    } else if (opts.json) {
      const errOut = enforceBoundedJsonOutput(
        { ok: false, error: sanitizeText(err.message, 240), code: err.code || 'ROI_CALC_ERROR' },
        { maxBytes: MAX_STDOUT_BYTES }
      );
      process.stdout.write(errOut.json + '\n');
    } else {
      process.stderr.write(`${sanitizeText(err.message, 500)}\n`);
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
  LONG_CONTEXT_THRESHOLD,
  DEFAULT_CUT_RATIO,
  VALID_ENGINES,
  SCRUBBED_ENV_KEYS,
  buildScrubbedEnv,
  validateGitRef,
  loadWorkspaceLedger,
  readRawWorkspaceLedger,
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
  parseCutlineRules,
  matchesCutlinePattern,
  evaluateCutlinePatterns,
  expandGitNumstatPath,
  parseGitNumstat,
  checkDiffCutline,
  evaluateAcceptanceProof,
  auditDeliveryGate,
  detectCensorshipViolation,
  triageInboxReadOnly,
  createModelPricingResolver,
  estimateTokenCostUsd,
  readStudioRoutingSanitized,
  auditTiersLeakage,
  isP0SafeItem,
  selectModePayload,
  enforceBoundedJsonOutput,
  enforceBoundedToonOutput,
  formatHumanSummary,
  parseCliArgs,
  runCli,
};
