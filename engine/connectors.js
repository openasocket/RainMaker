#!/usr/bin/env node
'use strict';

// RainMaker INV-16 Read-Only MCP/API Connector Validator & Untrusted External Human Data Fence.
// Zero external npm dependencies, zero network I/O, zero child_process calls.
// Enforces env-var-only auth, read-only scopes/tools, --enclave isolation,
// <untrusted_external_human_data> prompt-injection/secret/wire-tag fencing,
// and <= 8192-byte bounded JSON stdout.

const fs = require('fs');
const path = require('path');
const {
  isPlainObject,
  readRegularFileBounded,
  readPlainJsonObjectBounded,
  writeAtomicNoFollow,
} = require('../lib/fs-safe');
const {
  decodeEscapesForScan,
  findBase64Secret,
  sanitizeText,
} = require('../hooks/ledger');

const MAX_STDOUT_BYTES = 8192;
const DEFAULT_FENCE_MAX_BYTES = 8192;
const MIN_FENCE_MAX_BYTES = 256;
const HARD_FENCE_MAX_BYTES = 16384;
const MAX_CONFIG_BYTES = 262144; // 256 KiB
const MAX_INPUT_FILE_BYTES = 1048576; // 1 MiB
const MAX_CONFIG_NODES = 10000;
const STDIN_READ_TIMEOUT_MS = 5000;
const UNTRUSTED_DATA_TAG = 'untrusted_external_human_data';
const DEFAULT_TEMPLATE_PATH = path.join(__dirname, '..', 'templates', 'mcp-connectors.rainmaker.json');

const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const ENV_PLACEHOLDER_RE = /^\$\{[A-Z][A-Z0-9_]{1,63}\}$/;
const FORBIDDEN_OWN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const FORBIDDEN_SECRET_PROP_KEYS = new Set([
  'token',
  'apikey',
  'api_key',
  'xapikey',
  'secret',
  'password',
  'passwd',
  'privatekey',
  'private_key',
  'accesstoken',
  'access_token',
  'xaccesstoken',
  'refreshtoken',
  'refresh_token',
  'clientsecret',
  'client_secret',
  'bearertoken',
  'bearer_token',
  'authorization',
  'authtoken',
  'auth_token',
  'xauthtoken',
  'cookie',
  'setcookie',
  'sessiontoken',
  'xsecret',
  'xtoken',
]);

const READ_ONLY_TOOL_VERBS = new Set([
  'get',
  'list',
  'search',
  'query',
  'fetch',
  'read',
  'find',
  'lookup',
  'describe',
  'inspect',
  'show',
  'view',
  'count',
]);

const READ_ONLY_SCOPE_TOKENS = new Set([
  'read',
  'readonly',
  'read_only',
  'view',
  'get',
  'list',
  'search',
  'query',
  'fetch',
  'metrics',
]);

const MUTATING_TOKENS = new Set([
  'write',
  'create',
  'update',
  'delete',
  'del',
  'remove',
  'rm',
  'destroy',
  'mutate',
  'mutation',
  'modify',
  'edit',
  'patch',
  'put',
  'post',
  'merge',
  'push',
  'commit',
  'close',
  'reopen',
  'assign',
  'unassign',
  'publish',
  'deploy',
  'exec',
  'execute',
  'run',
  'shell',
  'eval',
  'admin',
  'manage',
  'charge',
  'refund',
  'cancel',
  'revoke',
  'grant',
  'approve',
  'reject',
  'dismiss',
  'archive',
  'unarchive',
  'transfer',
  'send',
  'trigger',
  'set',
  'add',
  'insert',
  'upsert',
  'drop',
  'alter',
  'truncate',
  'fork',
  'invite',
  'ban',
  'kick',
  'lock',
  'unlock',
  'reset',
  'wipe',
  'purge',
  'overwrite',
  'append',
  'replace',
]);

const WILDCARD_SCOPES = new Set(['*', '*:*', 'all', 'full', 'repo', 'admin', 'write', 'read:write', 'read_write']);
const ALLOWED_HTTP_METHODS = new Set(['GET', 'HEAD']);
const ALLOWED_AUTH_MODES = new Set(['env', 'env-optional', 'none']);

// Literal credential / token patterns (never echoed in validation errors).
const PEM_BEGIN_RE = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_END_ANCHORED_RE = /^-----END [A-Z ]+PRIVATE KEY(?: BLOCK)?-----/;
const MAX_PEM_BLOCK_SPAN = 16384;

const LITERAL_SECRET_REGEXES = [
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
  /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\blin_api_[A-Za-z0-9]{20,}\b/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bwhsec_[A-Za-z0-9]{16,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{0,64}T3BlbkFJ[A-Za-z0-9_-]+\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bnpm_[A-Za-z0-9]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g,
  /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,31}:\/\/(?:[^/\s:@]+:[^/\s@]+|(?![A-Za-z0-9._-]{1,7}@)[^/\s@]{8,})@[^\s/]+/gi,
  /[?&](?:token|api[_-]?key|secret|access[_-]?token|client[_-]?secret|auth[_-]?token|private[_-]?key|password|passwd|auth)=(?!\$\{[A-Z][A-Z0-9_]{1,63}\}|\[redacted(?:-secret)?\])[^&\s]+/gi,
];

function redactPemSecretBlocks(text) {
  if (!text.includes('-----BEGIN ')) return { text, count: 0 };
  PEM_BEGIN_RE.lastIndex = 0;
  let out = '';
  let cursor = 0;
  let count = 0;
  let m;
  while ((m = PEM_BEGIN_RE.exec(text)) !== null) {
    if (m.index < cursor) continue;
    out += text.slice(cursor, m.index) + '[redacted-secret]';
    count += 1;
    const beginEnd = m.index + m[0].length;
    const nextEndIdx = text.indexOf('-----END ', beginEnd);
    if (nextEndIdx !== -1 && nextEndIdx - beginEnd <= MAX_PEM_BLOCK_SPAN) {
      const endMatch = PEM_END_ANCHORED_RE.exec(text.slice(nextEndIdx, nextEndIdx + 64));
      if (endMatch) {
        cursor = nextEndIdx + endMatch[0].length;
        PEM_BEGIN_RE.lastIndex = cursor;
        continue;
      }
    }
    cursor = text.length;
    break;
  }
  PEM_BEGIN_RE.lastIndex = 0;
  if (count === 0) return { text, count: 0 };
  return { text: out + text.slice(cursor), count };
}

const INLINE_KV_SECRET_RE = /(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|bearer[_-]?token|client[_-]?secret|private[_-]?key|token|secret|password|passwd)\s*[:=]\s*["']?)(?!\$\{[A-Z][A-Z0-9_]{1,63}\}|\[redacted(?:-secret)?\])([^\s"',;}{)\]]{6,})(["']?)/gi;
const BEARER_OR_BASIC_LITERAL_RE = /\b(Bearer|Basic)\s+(?!\$\{[A-Z][A-Z0-9_]{1,63}\}|\[redacted(?:-secret)?\])([A-Za-z0-9._~+/=-]{8,})/gi;
const AUTH_SCHEME_TOKEN_RE = /(^|[:=]\s*)\b(Token|ApiKey)\s+(?!\$\{[A-Z][A-Z0-9_]{1,63}\}|\[redacted(?:-secret)?\])([A-Za-z0-9._~+/=-]{8,})/gi;

// ANSI escape sequences: OSC, DCS/SOS/PM/APC, CSI, 8-bit CSI, and 2-byte ESC sequences.
const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_DCS_RE = /\x1b[PX^_][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const ANSI_ESC_2BYTE_RE = /\x1b[@-Z\\-_]/g;

// Unicode bidi controls, zero-width/invisible format chars, and remaining C0/C1 controls (keep \n and \t).
const BIDI_CONTROL_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
const C0_C1_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

// Untrusted wrapper tag breakout neutralization (closed or unclosed, whitespace/case-tolerant).
const NESTED_UNTRUSTED_TAG_RE = /<\s*(?:\/\s*)?untrusted_(?:external_human|event|cross_effort)_data(?:\b[^>]*>?|(?=\s|$))/gi;

// Spoofed Crew/RainMaker wire-tag smuggling neutralization.
const CREW_RAINMAKER_WIRE_TAG_RE = /\[(?:CREW|RAINMAKER|HEADHONCHO|PROPELLERHEAD|NECKBEARD|HIPSTER|EDGELORD|INFRASMITH|STORYTELLER|CLOUTCHASER|USERCHAMP|REDLINE|MEASUREUP|DEALMAKER|MARKETING|SALES|SUPPORT|LEGAL|DESIGN|FINANCE|OPS)-[A-Z0-9_-]+(?:[\s=:][^\[\]]*)?\]/gi;
const UPPERCASE_WIRE_TAG_RE = /\[[A-Z]{2,}-[A-Z]{2,}(?:-[A-Z0-9]+)*(?:[\s=:][^\[\]]*)?\]/g;

function createCodedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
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

function isEnclaveEnabled(env = process.env, flag = false) {
  if (flag) return true;
  const raw = env && typeof env === 'object' ? env.CREW_ENCLAVE : undefined;
  const norm = String(raw || '').trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on';
}

function splitIdentifierTokens(raw) {
  return String(raw || '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function safeErrorValue(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (hasLiteralSecretInString(text)) return '[redacted-secret]';
  return sanitizeText(text, 64);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const NETWORK_TRANSPORTS = new Set(['https-readonly', 'https', 'http', 'sse', 'streamable-http', 'ws', 'wss', 'grpc']);
const NETWORK_ENDPOINT_KEYS = ['url', 'baseUrl', 'endpoint', 'serverUrl', 'host', 'hostname'];

function isLoopbackHost(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase();
  if (!host) return false;
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host.startsWith('[')) {
    const endBracket = host.indexOf(']');
    if (endBracket !== -1) {
      return LOOPBACK_HOSTS.has(host.slice(0, endBracket + 1));
    }
  }
  const colonIdx = host.indexOf(':');
  if (colonIdx !== -1 && host.indexOf(':', colonIdx + 1) === -1) {
    return LOOPBACK_HOSTS.has(host.slice(0, colonIdx));
  }
  return false;
}

function hasExternalNetworkIndicators(connector) {
  if (!isPlainObject(connector)) return false;
  const transport = typeof connector.transport === 'string' ? connector.transport.trim().toLowerCase() : '';
  if (transport && NETWORK_TRANSPORTS.has(transport)) return true;

  if (Array.isArray(connector.allowedHosts)) {
    for (const h of connector.allowedHosts) {
      if (typeof h === 'string' && h.trim() && !isLoopbackHost(h)) {
        return true;
      }
    }
  }

  for (const key of NETWORK_ENDPOINT_KEYS) {
    const val = connector[key];
    if (typeof val !== 'string' || !val.trim()) continue;
    const trimmed = val.trim();
    if (trimmed.includes('://')) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.hostname && !isLoopbackHost(parsed.hostname)) return true;
      } catch {
        return true;
      }
    } else if (!isLoopbackHost(trimmed)) {
      return true;
    }
  }
  return false;
}

function hasLiteralSecretInString(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  const candidates = [raw];
  const decoded = decodeEscapesForScan(raw);
  if (decoded !== raw) candidates.push(decoded);

  for (const text of candidates) {
    for (const re of LITERAL_SECRET_REGEXES) {
      re.lastIndex = 0;
      const matched = re.test(text);
      re.lastIndex = 0;
      if (matched) return true;
    }
    for (const re of [BEARER_OR_BASIC_LITERAL_RE, AUTH_SCHEME_TOKEN_RE, INLINE_KV_SECRET_RE]) {
      re.lastIndex = 0;
      const matched = re.test(text);
      re.lastIndex = 0;
      if (matched) return true;
    }

    const b64 = findBase64Secret(text);
    if (b64 && b64.kind === 'Base64-encoded secret') return true;
  }
  return false;
}

function scanConfigTree(value, pathLabel, errors, depth = 0, seen = new WeakSet(), state = { nodes: 0, sizeExceeded: false }) {
  if (state.nodes >= MAX_CONFIG_NODES) {
    if (!state.sizeExceeded) {
      state.sizeExceeded = true;
      errors.push({ code: 'CONFIG_SIZE_EXCEEDED', path: pathLabel, message: `Connector configuration exceeds node limit (${MAX_CONFIG_NODES})` });
    }
    return;
  }
  state.nodes += 1;
  if (depth > 16) {
    errors.push({ code: 'CONFIG_DEPTH_EXCEEDED', path: pathLabel, message: 'Connector configuration nesting exceeds depth limit' });
    return;
  }
  if (typeof value === 'string') {
    if (hasLiteralSecretInString(value)) {
      errors.push({
        code: 'LITERAL_SECRET_FORBIDDEN',
        path: pathLabel,
        message: `Literal credential or secret pattern detected at ${pathLabel}; use environment variable names only`,
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      errors.push({
        code: 'CONFIG_CYCLE_FORBIDDEN',
        path: pathLabel,
        message: `Circular reference detected in connector configuration at ${pathLabel}`,
      });
      return;
    }
    seen.add(value);
    try {
      for (let i = 0; i < value.length; i += 1) {
        if (state.sizeExceeded) break;
        scanConfigTree(value[i], `${pathLabel}[${i}]`, errors, depth + 1, seen, state);
      }
    } finally {
      seen.delete(value);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    if (seen.has(value)) {
      errors.push({
        code: 'CONFIG_CYCLE_FORBIDDEN',
        path: pathLabel,
        message: `Circular reference detected in connector configuration at ${pathLabel}`,
      });
      return;
    }
    seen.add(value);
    try {
      for (const key of Object.getOwnPropertyNames(value)) {
        if (state.sizeExceeded) break;
        if (FORBIDDEN_OWN_KEYS.has(key)) {
          errors.push({
            code: 'PROTOTYPE_POLLUTION_FORBIDDEN',
            path: `${pathLabel}.${key}`,
            message: `Forbidden property key "${key}" at ${pathLabel}`,
          });
          continue;
        }
        const lowerKey = key.toLowerCase();
        const compactKey = lowerKey.replace(/[-_]/g, '');
        const childPath = `${pathLabel}.${key}`;
        const childVal = value[key];

        if (FORBIDDEN_SECRET_PROP_KEYS.has(lowerKey) || FORBIDDEN_SECRET_PROP_KEYS.has(compactKey)) {
          const isNonEmpty = typeof childVal === 'string' ? childVal.trim().length > 0 : childVal !== null && childVal !== undefined;
          if (isNonEmpty) {
            errors.push({
              code: 'LITERAL_SECRET_FORBIDDEN',
              path: childPath,
              message: `Secret-bearing property "${key}" is forbidden at ${childPath}; use auth.envVars with environment variable names only`,
            });
          }
        }

        if (lowerKey === 'env' && isPlainObject(childVal)) {
          for (const envKey of Object.getOwnPropertyNames(childVal)) {
            if (FORBIDDEN_OWN_KEYS.has(envKey)) {
              errors.push({
                code: 'PROTOTYPE_POLLUTION_FORBIDDEN',
                path: `${childPath}.${envKey}`,
                message: `Forbidden property key "${envKey}" in env map`,
              });
              continue;
            }
            const envVal = childVal[envKey];
            if (typeof envVal !== 'string' || !ENV_PLACEHOLDER_RE.test(envVal.trim())) {
              errors.push({
                code: 'LITERAL_ENV_VALUE_FORBIDDEN',
                path: `${childPath}.${envKey}`,
                message: `Env entry "${envKey}" must reference a placeholder like \${VAR_NAME}, never a literal secret`,
              });
            }
          }
          continue;
        }

        scanConfigTree(childVal, childPath, errors, depth + 1, seen, state);
      }
    } finally {
      seen.delete(value);
    }
  }
}

function validateScopesList(scopes, connectorPath, errors) {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    errors.push({
      code: 'MISSING_READONLY_SCOPES',
      path: `${connectorPath}.scopes`,
      message: `Connector at ${connectorPath} must declare a non-empty read-only scopes array`,
    });
    return;
  }
  for (let i = 0; i < scopes.length; i += 1) {
    const scope = scopes[i];
    const scopePath = `${connectorPath}.scopes[${i}]`;
    if (typeof scope !== 'string' || !scope.trim()) {
      errors.push({
        code: 'INVALID_SCOPE',
        path: scopePath,
        message: `Scope at ${scopePath} must be a non-empty string`,
      });
      continue;
    }
    const trimmedScope = scope.trim();
    const norm = trimmedScope.toLowerCase();
    const safeScope = safeErrorValue(trimmedScope);
    if (WILDCARD_SCOPES.has(norm) || norm.includes('*')) {
      errors.push({
        code: 'MUTATING_SCOPE_FORBIDDEN',
        path: scopePath,
        message: `Broad or wildcard scope "${safeScope}" is forbidden; declare explicit read-only scopes`,
      });
      continue;
    }
    const tokens = splitIdentifierTokens(norm);
    const badToken = tokens.find((t) => MUTATING_TOKENS.has(t));
    if (badToken) {
      errors.push({
        code: 'MUTATING_SCOPE_FORBIDDEN',
        path: scopePath,
        message: `Mutating or privileged scope "${safeScope}" (token "${badToken}") is forbidden under INV-16`,
      });
      continue;
    }
    if (/[,;|\s]/.test(trimmedScope)) {
      errors.push({
        code: 'INVALID_SCOPE',
        path: scopePath,
        message: `Scope "${safeScope}" contains illegal delimiter characters`,
      });
      continue;
    }
    const hasReadIndicator = tokens.some((t) => READ_ONLY_SCOPE_TOKENS.has(t)) || norm === 'read-only';
    if (!hasReadIndicator) {
      errors.push({
        code: 'NON_READONLY_SCOPE',
        path: scopePath,
        message: `Scope "${safeScope}" must explicitly indicate read-only access`,
      });
    }
  }
}

function validateToolsList(tools, fieldName, connectorPath, errors) {
  if (!Array.isArray(tools) || tools.length === 0) {
    errors.push({
      code: 'MISSING_ALLOWED_TOOLS',
      path: `${connectorPath}.${fieldName}`,
      message: `Connector at ${connectorPath} must declare a non-empty ${fieldName} allowlist of read-only tools`,
    });
    return;
  }
  for (let i = 0; i < tools.length; i += 1) {
    const tool = tools[i];
    const toolPath = `${connectorPath}.${fieldName}[${i}]`;
    if (typeof tool !== 'string' || !tool.trim()) {
      errors.push({
        code: 'INVALID_TOOL_NAME',
        path: toolPath,
        message: `Tool entry at ${toolPath} must be a non-empty string`,
      });
      continue;
    }
    const trimmed = tool.trim();
    const safeTool = safeErrorValue(trimmed);
    const tokens = splitIdentifierTokens(trimmed);
    if (tokens.length === 0) {
      errors.push({
        code: 'INVALID_TOOL_NAME',
        path: toolPath,
        message: `Invalid tool name at ${toolPath}`,
      });
      continue;
    }
    const mutating = tokens.find((t) => MUTATING_TOKENS.has(t));
    if (mutating) {
      errors.push({
        code: 'MUTATING_TOOL_FORBIDDEN',
        path: toolPath,
        message: `Mutating tool "${safeTool}" (token "${mutating}") is forbidden under INV-16`,
      });
      continue;
    }
    if (!/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(trimmed)) {
      errors.push({
        code: 'INVALID_TOOL_NAME',
        path: toolPath,
        message: `Tool "${safeTool}" contains invalid characters`,
      });
      continue;
    }
    if (!READ_ONLY_TOOL_VERBS.has(tokens[0])) {
      errors.push({
        code: 'NON_READONLY_TOOL',
        path: toolPath,
        message: `Tool "${safeTool}" must start with an explicit read-only verb (${[...READ_ONLY_TOOL_VERBS].join(', ')})`,
      });
    }
  }
}

function validateAuthDescriptor(connector, connectorPath, errors) {
  const auth = connector.auth;
  const topEnvVars = connector.envVars;

  if (topEnvVars !== undefined) {
    if (!Array.isArray(topEnvVars)) {
      errors.push({
        code: 'INVALID_AUTH_ENV_VARS',
        path: `${connectorPath}.envVars`,
        message: `envVars at ${connectorPath} must be an array of uppercase environment variable names`,
      });
    } else {
      for (let i = 0; i < topEnvVars.length; i += 1) {
        if (typeof topEnvVars[i] !== 'string' || !ENV_VAR_NAME_RE.test(topEnvVars[i])) {
          errors.push({
            code: 'INVALID_ENV_VAR_NAME',
            path: `${connectorPath}.envVars[${i}]`,
            message: `Environment variable reference at ${connectorPath}.envVars[${i}] must match ${ENV_VAR_NAME_RE.source}`,
          });
        }
      }
    }
  }

  if (auth === undefined) return;
  if (!isPlainObject(auth)) {
    errors.push({
      code: 'INVALID_AUTH_DESCRIPTOR',
      path: `${connectorPath}.auth`,
      message: `auth at ${connectorPath} must be a plain object`,
    });
    return;
  }

  const mode = auth.mode !== undefined ? String(auth.mode).trim() : 'env';
  if (!ALLOWED_AUTH_MODES.has(mode)) {
    errors.push({
      code: 'INVALID_AUTH_MODE',
      path: `${connectorPath}.auth.mode`,
      message: `auth.mode "${safeErrorValue(mode)}" must be one of: ${[...ALLOWED_AUTH_MODES].join(', ')}`,
    });
  }

  const envVars = auth.envVars !== undefined ? auth.envVars : [];
  if (!Array.isArray(envVars)) {
    errors.push({
      code: 'INVALID_AUTH_ENV_VARS',
      path: `${connectorPath}.auth.envVars`,
      message: `auth.envVars at ${connectorPath} must be an array of uppercase environment variable names`,
    });
    return;
  }

  for (let i = 0; i < envVars.length; i += 1) {
    if (typeof envVars[i] !== 'string' || !ENV_VAR_NAME_RE.test(envVars[i])) {
      errors.push({
        code: 'INVALID_ENV_VAR_NAME',
        path: `${connectorPath}.auth.envVars[${i}]`,
        message: `auth.envVars[${i}] at ${connectorPath} must be an uppercase env var name (never a literal secret)`,
      });
    }
  }

  if (mode === 'env' && envVars.length === 0) {
    errors.push({
      code: 'MISSING_AUTH_ENV_VAR',
      path: `${connectorPath}.auth.envVars`,
      message: `Connector at ${connectorPath} with auth.mode="env" must declare at least one env var name`,
    });
  }
  if (mode === 'none' && envVars.length > 0) {
    errors.push({
      code: 'UNEXPECTED_AUTH_ENV_VAR',
      path: `${connectorPath}.auth.envVars`,
      message: `Connector at ${connectorPath} with auth.mode="none" must not declare envVars`,
    });
  }
}

function validateHttpMethods(connector, connectorPath, errors) {
  if (connector.method !== undefined) {
    const rawM = String(connector.method || '').trim();
    const m = rawM.toUpperCase();
    if (!ALLOWED_HTTP_METHODS.has(m)) {
      errors.push({
        code: 'MUTATING_METHOD_FORBIDDEN',
        path: `${connectorPath}.method`,
        message: `HTTP method "${safeErrorValue(rawM)}" is forbidden; only GET or HEAD is allowed`,
      });
    }
  }
  if (connector.allowedMethods !== undefined) {
    if (!Array.isArray(connector.allowedMethods) || connector.allowedMethods.length === 0) {
      errors.push({
        code: 'INVALID_ALLOWED_METHODS',
        path: `${connectorPath}.allowedMethods`,
        message: `allowedMethods at ${connectorPath} must be a non-empty array of GET/HEAD`,
      });
    } else {
      for (let i = 0; i < connector.allowedMethods.length; i += 1) {
        const rawM = String(connector.allowedMethods[i] || '').trim();
        const m = rawM.toUpperCase();
        if (!ALLOWED_HTTP_METHODS.has(m)) {
          errors.push({
            code: 'MUTATING_METHOD_FORBIDDEN',
            path: `${connectorPath}.allowedMethods[${i}]`,
            message: `HTTP method "${safeErrorValue(rawM)}" is forbidden; only GET or HEAD is allowed`,
          });
        }
      }
    }
  }
}

function extractConnectorsFromConfig(cfg, errors = []) {
  const entries = [];
  let sawContainer = false;

  if (cfg.connectors !== undefined) {
    sawContainer = true;
    if (!Array.isArray(cfg.connectors)) {
      errors.push({
        code: 'INVALID_CONNECTOR_SCHEMA',
        path: '$.connectors',
        message: 'connectors must be an array of connector objects',
      });
    } else {
      for (let idx = 0; idx < cfg.connectors.length; idx += 1) {
        entries.push({
          connector: cfg.connectors[idx],
          pathLabel: `connectors[${idx}]`,
          fallbackId: null,
        });
      }
    }
  }

  if (cfg.mcpServers !== undefined) {
    sawContainer = true;
    if (!isPlainObject(cfg.mcpServers)) {
      errors.push({
        code: 'INVALID_CONNECTOR_SCHEMA',
        path: '$.mcpServers',
        message: 'mcpServers must be a plain object keyed by server ID',
      });
    } else {
      for (const serverId of Object.getOwnPropertyNames(cfg.mcpServers)) {
        if (FORBIDDEN_OWN_KEYS.has(serverId)) continue;
        entries.push({
          connector: cfg.mcpServers[serverId],
          pathLabel: `mcpServers.${serverId}`,
          fallbackId: serverId,
        });
      }
    }
  }

  if (sawContainer) {
    return entries;
  }

  if (
    typeof cfg.id === 'string' ||
    cfg.allowedTools !== undefined ||
    cfg.tools !== undefined ||
    cfg.scopes !== undefined ||
    cfg.auth !== undefined ||
    cfg.accessMode !== undefined
  ) {
    return [{ connector: cfg, pathLabel: 'connector', fallbackId: null }];
  }
  return null;
}

function validateConnectorConfig(cfg, opts = {}) {
  const enclave = opts.enclave !== undefined
    ? Boolean(opts.enclave)
    : isEnclaveEnabled(opts.env || process.env, false);

  const errors = [];
  if (!isPlainObject(cfg)) {
    return {
      ok: false,
      valid: false,
      schemaVersion: 1,
      invariant: 'INV-16',
      enclave,
      connectorCount: 0,
      connectors: [],
      errors: [{
        code: 'INVALID_CONNECTOR_SCHEMA',
        path: '$',
        message: 'Connector configuration must be a plain JSON object',
      }],
    };
  }

  scanConfigTree(cfg, '$', errors);

  if (isPlainObject(cfg.policy)) {
    if (cfg.policy.readOnlyOnly === false) {
      errors.push({
        code: 'NON_READONLY_POLICY',
        path: '$.policy.readOnlyOnly',
        message: 'policy.readOnlyOnly must not be false under INV-16',
      });
    }
    if (cfg.policy.allowLiteralSecrets === true) {
      errors.push({
        code: 'LITERAL_SECRET_POLICY_FORBIDDEN',
        path: '$.policy.allowLiteralSecrets',
        message: 'policy.allowLiteralSecrets must not be true under INV-16',
      });
    }
  }

  const extracted = extractConnectorsFromConfig(cfg, errors);
  if (!extracted || extracted.length === 0) {
    if (!errors.some((e) => e.code === 'INVALID_CONNECTOR_SCHEMA')) {
      errors.push({
        code: 'INVALID_CONNECTOR_SCHEMA',
        path: '$',
        message: 'Configuration must define non-empty connectors[] or mcpServers{} entries',
      });
    }
    return {
      ok: false,
      valid: false,
      schemaVersion: 1,
      invariant: 'INV-16',
      enclave,
      connectorCount: 0,
      connectors: [],
      errors,
    };
  }

  const seenIds = new Set();
  const summaries = [];

  for (const entry of extracted) {
    const { connector, pathLabel, fallbackId } = entry;
    if (!isPlainObject(connector)) {
      errors.push({
        code: 'INVALID_CONNECTOR_ENTRY',
        path: pathLabel,
        message: `Connector entry at ${pathLabel} must be a plain object`,
      });
      continue;
    }

    const id = typeof connector.id === 'string' && connector.id.trim()
      ? connector.id.trim()
      : (typeof fallbackId === 'string' ? fallbackId.trim() : '');
    const safeId = safeErrorValue(id || pathLabel);

    if (!id || !CONNECTOR_ID_RE.test(id)) {
      errors.push({
        code: 'INVALID_CONNECTOR_ID',
        path: `${pathLabel}.id`,
        message: `Connector at ${pathLabel} must have a valid id matching ${CONNECTOR_ID_RE.source}`,
      });
    } else if (seenIds.has(id)) {
      errors.push({
        code: 'DUPLICATE_CONNECTOR_ID',
        path: `${pathLabel}.id`,
        message: `Duplicate connector id "${safeId}"`,
      });
    } else {
      seenIds.add(id);
    }

    if (connector.readOnly === false || String(connector.accessMode || '').trim().toLowerCase() !== 'read-only') {
      errors.push({
        code: 'NON_READONLY_CONNECTOR',
        path: `${pathLabel}.accessMode`,
        message: `Connector "${safeId}" must set accessMode="read-only"`,
      });
    }

    validateAuthDescriptor(connector, pathLabel, errors);
    validateScopesList(connector.scopes, pathLabel, errors);

    if (connector.allowedTools === undefined && connector.tools === undefined) {
      validateToolsList(undefined, 'allowedTools', pathLabel, errors);
    } else {
      if (connector.allowedTools !== undefined) {
        validateToolsList(connector.allowedTools, 'allowedTools', pathLabel, errors);
      }
      if (connector.tools !== undefined) {
        validateToolsList(connector.tools, 'tools', pathLabel, errors);
      }
    }
    validateHttpMethods(connector, pathLabel, errors);

    const inferredExternal = hasExternalNetworkIndicators(connector);
    const externalNetwork = connector.externalNetwork !== false || inferredExternal;
    if (connector.externalNetwork === false && inferredExternal) {
      errors.push({
        code: 'INVALID_ENCLAVE_POLICY',
        path: `${pathLabel}.externalNetwork`,
        message: `Connector "${safeId}" declares external transport/hosts/URLs and cannot set externalNetwork=false`,
      });
    }
    if (externalNetwork && connector.enclaveAllowed === true) {
      errors.push({
        code: 'INVALID_ENCLAVE_POLICY',
        path: `${pathLabel}.enclaveAllowed`,
        message: `External network connector "${safeId}" must set enclaveAllowed=false`,
      });
    }
    if (enclave && (externalNetwork || connector.enclaveAllowed !== true)) {
      errors.push({
        code: 'ENCLAVE_EXTERNAL_CONNECTOR_REFUSED',
        path: pathLabel,
        message: `External connector "${safeId}" is refused when --enclave / CREW_ENCLAVE is active`,
      });
    }

    const toolCount = (Array.isArray(connector.allowedTools) ? connector.allowedTools.length : 0)
      + (Array.isArray(connector.tools) ? connector.tools.length : 0);

    summaries.push({
      id: id || null,
      accessMode: connector.accessMode || null,
      externalNetwork,
      enclaveAllowed: connector.enclaveAllowed === true,
      envVars: connector.auth && Array.isArray(connector.auth.envVars)
        ? connector.auth.envVars
        : (Array.isArray(connector.envVars) ? connector.envVars : []),
      toolCount,
      scopeCount: Array.isArray(connector.scopes) ? connector.scopes.length : 0,
    });
  }

  return {
    ok: errors.length === 0,
    valid: errors.length === 0,
    schemaVersion: 1,
    invariant: 'INV-16',
    enclave,
    connectorCount: extracted.length,
    connectors: summaries,
    errors,
  };
}

function loadConnectorTemplate(templatePath = DEFAULT_TEMPLATE_PATH) {
  const cfg = readPlainJsonObjectBounded(templatePath, MAX_CONFIG_BYTES, 'connector template');
  const validation = validateConnectorConfig(cfg, { enclave: false });
  if (!validation.ok) {
    const first = validation.errors[0];
    throw createCodedError(
      `Invalid connector template (${first ? first.message : 'validation failed'})`,
      first ? first.code : 'INVALID_CONNECTOR_SCHEMA'
    );
  }
  return cfg;
}

function listConnectors(options = {}) {
  const enclave = options.enclave !== undefined
    ? Boolean(options.enclave)
    : isEnclaveEnabled(options.env || process.env, false);
  const templatePath = options.templatePath || DEFAULT_TEMPLATE_PATH;
  const cfg = loadConnectorTemplate(templatePath);

  const connectors = cfg.connectors.map((c) => {
    const externalNetwork = c.externalNetwork !== false;
    const enclaveAllowed = c.enclaveAllowed === true;
    return {
      id: c.id,
      title: c.title,
      transport: c.transport,
      accessMode: c.accessMode,
      externalNetwork,
      enclaveAllowed,
      availableInCurrentMode: !(enclave && (externalNetwork || !enclaveAllowed)),
      untrustedHumanData: c.untrustedHumanData !== false,
      fenceOutput: c.fenceOutput !== false,
      allowedHosts: Array.isArray(c.allowedHosts) ? [...c.allowedHosts] : [],
      auth: isPlainObject(c.auth)
        ? {
            mode: c.auth.mode || 'env',
            required: Boolean(c.auth.required),
            envVars: Array.isArray(c.auth.envVars) ? [...c.auth.envVars] : [],
          }
        : { mode: 'none', required: false, envVars: [] },
      scopes: Array.isArray(c.scopes) ? [...c.scopes] : [],
      allowedTools: Array.isArray(c.allowedTools) ? [...c.allowedTools] : [],
      description: String(c.description || ''),
    };
  });

  return {
    ok: true,
    schemaVersion: 1,
    mode: 'list',
    invariant: 'INV-16',
    enclave,
    count: connectors.length,
    policy: isPlainObject(cfg.policy) ? { ...cfg.policy } : {},
    connectors,
  };
}

function sanitizeSourceAttr(source) {
  const raw = String(source || '')
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_DCS_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_ESC_2BYTE_RE, '')
    .replace(BIDI_CONTROL_RE, '')
    .replace(ZERO_WIDTH_RE, '')
    .replace(C0_C1_CONTROL_RE, '')
    .trim();
  const cleaned = raw.replace(/[^a-zA-Z0-9._:/-]/g, '_').replace(/^_+/, '').replace(/(?<!_)_+$/, '').slice(0, 64);
  return cleaned || 'unknown';
}

function countMatches(text, re) {
  re.lastIndex = 0;
  const matches = text.match(re);
  re.lastIndex = 0;
  return matches ? matches.length : 0;
}

function scrubSecretsInText(rawText) {
  let text = String(rawText || '');
  let count = 0;

  // Check if unicode/hex escapes conceal a secret pattern before scrubbing.
  const decoded = decodeEscapesForScan(text);
  if (decoded !== text && hasLiteralSecretInString(decoded)) {
    text = decoded;
  }

  const pemRes = redactPemSecretBlocks(text);
  if (pemRes.count > 0) {
    text = pemRes.text;
    count += pemRes.count;
  }

  for (let i = 1; i < LITERAL_SECRET_REGEXES.length; i += 1) {
    const re = LITERAL_SECRET_REGEXES[i];
    const n = countMatches(text, re);
    if (n > 0) {
      count += n;
      re.lastIndex = 0;
      text = text.replace(re, '[redacted-secret]');
      re.lastIndex = 0;
    }
  }

  const bearerMatches = countMatches(text, BEARER_OR_BASIC_LITERAL_RE);
  if (bearerMatches > 0) {
    count += bearerMatches;
    BEARER_OR_BASIC_LITERAL_RE.lastIndex = 0;
    text = text.replace(BEARER_OR_BASIC_LITERAL_RE, '$1 [redacted-secret]');
    BEARER_OR_BASIC_LITERAL_RE.lastIndex = 0;
  }

  const schemeMatches = countMatches(text, AUTH_SCHEME_TOKEN_RE);
  if (schemeMatches > 0) {
    count += schemeMatches;
    AUTH_SCHEME_TOKEN_RE.lastIndex = 0;
    text = text.replace(AUTH_SCHEME_TOKEN_RE, (_m, prefix, scheme) => `${prefix || ''}${scheme} [redacted-secret]`);
    AUTH_SCHEME_TOKEN_RE.lastIndex = 0;
  }

  const kvMatches = countMatches(text, INLINE_KV_SECRET_RE);
  if (kvMatches > 0) {
    count += kvMatches;
    INLINE_KV_SECRET_RE.lastIndex = 0;
    text = text.replace(INLINE_KV_SECRET_RE, '$1[redacted-secret]$3');
    INLINE_KV_SECRET_RE.lastIndex = 0;
  }

  let b64;
  let guard = 0;
  while ((b64 = findBase64Secret(text)) && guard < 20) {
    if (b64.kind !== 'Base64-encoded secret') break;
    const parts = text.split(b64.token);
    if (parts.length <= 1) break;
    count += parts.length - 1;
    text = parts.join('[redacted-secret]');
    guard += 1;
  }

  return { text, count };
}

function sliceUtf8Bounded(text, maxBytes) {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    let slice = text.slice(0, mid);
    // Avoid splitting a UTF-16 surrogate pair at the boundary.
    const lastCode = slice.charCodeAt(slice.length - 1);
    if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
      slice = slice.slice(0, -1);
    }
    if (Buffer.byteLength(slice, 'utf8') <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  let out = text.slice(0, lo);
  if (out.length > 0) {
    const lastCode = out.charCodeAt(out.length - 1);
    if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
      out = out.slice(0, -1);
    }
  }
  return out;
}

function stripUnsafeControls(rawText) {
  let text = String(rawText || '');

  let ansiStripped = 0;
  for (const re of [ANSI_OSC_RE, ANSI_DCS_RE, ANSI_CSI_RE, ANSI_ESC_2BYTE_RE]) {
    const n = countMatches(text, re);
    if (n > 0) {
      ansiStripped += n;
      re.lastIndex = 0;
      text = text.replace(re, '');
      re.lastIndex = 0;
    }
  }

  const bidiStripped = countMatches(text, BIDI_CONTROL_RE);
  if (bidiStripped > 0) {
    BIDI_CONTROL_RE.lastIndex = 0;
    text = text.replace(BIDI_CONTROL_RE, '');
    BIDI_CONTROL_RE.lastIndex = 0;
  }

  const zeroWidthCount = countMatches(text, ZERO_WIDTH_RE);
  if (zeroWidthCount > 0) {
    ZERO_WIDTH_RE.lastIndex = 0;
    text = text.replace(ZERO_WIDTH_RE, '');
    ZERO_WIDTH_RE.lastIndex = 0;
  }

  const c0c1Count = countMatches(text, C0_C1_CONTROL_RE);
  if (c0c1Count > 0) {
    C0_C1_CONTROL_RE.lastIndex = 0;
    text = text.replace(C0_C1_CONTROL_RE, '');
    C0_C1_CONTROL_RE.lastIndex = 0;
  }

  return {
    text,
    ansiStripped,
    bidiStripped,
    controlsStripped: zeroWidthCount + c0c1Count,
  };
}

function fenceUntrustedExternalData(source, rawText, opts = {}) {
  const safeSource = sanitizeSourceAttr(source);
  const requestedMax = opts && opts.maxBytes !== undefined && opts.maxBytes !== null
    ? Number(opts.maxBytes)
    : DEFAULT_FENCE_MAX_BYTES;
  const clampedMax = Number.isFinite(requestedMax)
    ? Math.max(MIN_FENCE_MAX_BYTES, Math.min(HARD_FENCE_MAX_BYTES, Math.floor(requestedMax)))
    : DEFAULT_FENCE_MAX_BYTES;

  const inputStr = rawText === null || rawText === undefined ? '' : String(rawText);
  const originalBytes = Buffer.byteLength(inputStr, 'utf8');

  let text = inputStr.replace(/\r\n?/g, '\n');

  const pass1 = stripUnsafeControls(text);
  text = pass1.text;
  let ansiStripped = pass1.ansiStripped;
  let bidiStripped = pass1.bidiStripped;
  let controlsStripped = pass1.controlsStripped;

  const secretResult = scrubSecretsInText(text);
  text = secretResult.text;
  const secretsScrubbed = secretResult.count;

  // Re-strip controls after escape-decoding secret scrub so decoded ANSI/bidi/C0/zero-width chars cannot survive or split tags.
  const pass2 = stripUnsafeControls(text.replace(/\r\n?/g, '\n'));
  text = pass2.text;
  ansiStripped += pass2.ansiStripped;
  bidiStripped += pass2.bidiStripped;
  controlsStripped += pass2.controlsStripped;

  let tagsNeutralized = 0;
  for (let pass = 0; pass < 8; pass += 1) {
    const n = countMatches(text, NESTED_UNTRUSTED_TAG_RE);
    if (n === 0) break;
    tagsNeutralized += n;
    NESTED_UNTRUSTED_TAG_RE.lastIndex = 0;
    text = text.replace(NESTED_UNTRUSTED_TAG_RE, '[neutralized-tag]');
    NESTED_UNTRUSTED_TAG_RE.lastIndex = 0;
  }

  let wireTagsNeutralized = 0;
  for (let pass = 0; pass < 8; pass += 1) {
    let changed = false;
    const nCrew = countMatches(text, CREW_RAINMAKER_WIRE_TAG_RE);
    if (nCrew > 0) {
      wireTagsNeutralized += nCrew;
      CREW_RAINMAKER_WIRE_TAG_RE.lastIndex = 0;
      text = text.replace(CREW_RAINMAKER_WIRE_TAG_RE, '[neutralized-wire-tag]');
      CREW_RAINMAKER_WIRE_TAG_RE.lastIndex = 0;
      changed = true;
    }
    const nUpper = countMatches(text, UPPERCASE_WIRE_TAG_RE);
    if (nUpper > 0) {
      wireTagsNeutralized += nUpper;
      UPPERCASE_WIRE_TAG_RE.lastIndex = 0;
      text = text.replace(UPPERCASE_WIRE_TAG_RE, '[neutralized-wire-tag]');
      UPPERCASE_WIRE_TAG_RE.lastIndex = 0;
      changed = true;
    }
    if (!changed) break;
  }

  text = text.trim();

  const openTag = `<${UNTRUSTED_DATA_TAG} source="${safeSource}">\n`;
  const closeTag = `\n</${UNTRUSTED_DATA_TAG}>`;
  const wrapperBytes = Buffer.byteLength(openTag, 'utf8') + Buffer.byteLength(closeTag, 'utf8');
  const bodyBudget = Math.max(0, clampedMax - wrapperBytes);

  let truncated = false;
  let body = text;
  if (Buffer.byteLength(body, 'utf8') > bodyBudget) {
    truncated = true;
    const suffix = '\n...[truncated]';
    const suffixBytes = Buffer.byteLength(suffix, 'utf8');
    if (bodyBudget > suffixBytes) {
      body = sliceUtf8Bounded(body, bodyBudget - suffixBytes).trimEnd() + suffix;
    } else {
      body = sliceUtf8Bounded(body, bodyBudget);
    }
  }

  const fenced = `${openTag}${body}${closeTag}`;
  const bytes = Buffer.byteLength(fenced, 'utf8');

  return {
    ok: true,
    schemaVersion: 1,
    invariant: 'INV-16',
    source: safeSource,
    tag: UNTRUSTED_DATA_TAG,
    fenced,
    bytes,
    originalBytes,
    maxBytes: clampedMax,
    truncated,
    stats: {
      ansiStripped,
      bidiStripped,
      controlsStripped,
      secretsScrubbed,
      tagsNeutralized,
      wireTagsNeutralized,
    },
  };
}

function writeSpillFile(targetPath, payload, cwd) {
  const resolved = path.resolve(cwd, targetPath);
  const stopDir = resolveStopDir(resolved, cwd);
  writeAtomicNoFollow(resolved, JSON.stringify(payload, null, 2) + '\n', {
    label: 'connectors output',
    mode: 0o600,
    dirMode: 0o700,
    stopDir,
  });
  return resolved;
}

function buildCompactSummary(payload, outputPath, limit) {
  const summary = {
    ok: Boolean(payload.ok),
    schemaVersion: payload.schemaVersion || 1,
    ...(payload.mode ? { mode: payload.mode } : {}),
    ...(payload.invariant ? { invariant: payload.invariant } : {}),
    ...(payload.enclave !== undefined ? { enclave: Boolean(payload.enclave) } : {}),
    ...(payload.source ? { source: payload.source } : {}),
    ...(payload.tag ? { tag: payload.tag } : {}),
    ...(payload.count !== undefined ? { count: payload.count } : {}),
    ...(payload.connectorCount !== undefined ? { connectorCount: payload.connectorCount } : {}),
    ...(payload.bytes !== undefined ? { bytes: payload.bytes } : {}),
    ...(payload.originalBytes !== undefined ? { originalBytes: payload.originalBytes } : {}),
    ...(payload.maxBytes !== undefined ? { maxBytes: payload.maxBytes } : {}),
    truncated: true,
    outputPath,
  };

  if (Array.isArray(payload.connectors)) {
    summary.connectors = limit > 0 ? payload.connectors.slice(0, limit) : [];
  }
  if (Array.isArray(payload.errors)) {
    summary.errorCount = payload.errors.length;
    summary.errors = limit > 0 ? payload.errors.slice(0, limit) : [];
  }
  if (typeof payload.fenced === 'string') {
    const previewBudget = limit > 0 ? limit * 512 : 0;
    if (previewBudget <= 0) {
      summary.fenced = '';
    } else if (Buffer.byteLength(payload.fenced, 'utf8') <= previewBudget) {
      summary.fenced = payload.fenced;
    } else {
      const tag = payload.tag || UNTRUSTED_DATA_TAG;
      const sourceAttr = sanitizeSourceAttr(payload.source || 'unknown');
      const openTag = `<${tag} source="${sourceAttr}">\n`;
      const closeTag = `\n</${tag}>`;
      const suffix = '\n...[truncated]';
      const overhead = Buffer.byteLength(openTag, 'utf8') + Buffer.byteLength(suffix, 'utf8') + Buffer.byteLength(closeTag, 'utf8');
      if (previewBudget > overhead && payload.fenced.startsWith(openTag) && payload.fenced.endsWith(closeTag)) {
        const inner = payload.fenced.slice(openTag.length, -closeTag.length);
        const slicedInner = sliceUtf8Bounded(inner, previewBudget - overhead).trimEnd();
        summary.fenced = `${openTag}${slicedInner}${suffix}${closeTag}`;
      } else {
        summary.fenced = '';
      }
    }
  }
  if (payload.error) {
    summary.error = sanitizeText(String(payload.error), 200);
  }
  if (payload.code) {
    summary.code = payload.code;
  }
  return summary;
}

function enforceBoundedJsonOutput(payload, options = {}) {
  const cwd = options.cwd || process.cwd();
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_STDOUT_BYTES;
  // Reserve 1 byte for trailing newline printed to stdout.
  const jsonBudget = Math.max(128, maxBytes - 1);

  let wroteExplicitOut = false;
  if (options.outPath) {
    writeSpillFile(options.outPath, payload, cwd);
    wroteExplicitOut = true;
  }

  const directPayload = options.outPath
    ? { ...payload, outputPath: options.outPath }
    : payload;
  const directJson = JSON.stringify(directPayload);
  if (Buffer.byteLength(directJson, 'utf8') <= jsonBudget) {
    return {
      json: directJson,
      bytes: Buffer.byteLength(directJson, 'utf8'),
      truncated: Boolean(payload.truncated),
      outputPath: options.outPath || null,
      data: directPayload,
    };
  }

  const displayOutPath = options.outPath || options.defaultOutPath || path.join('.local', 'connectors-report.json');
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
    ...(payload.mode ? { mode: payload.mode } : {}),
    ...(payload.code ? { code: payload.code } : {}),
    truncated: true,
    outputPath: displayOutPath,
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
  const lines = [];
  if (report.mode === 'list') {
    lines.push(`RainMaker INV-16 Read-Only Connectors (${report.count} descriptors, enclave=${report.enclave ? 'on' : 'off'}):`);
    for (const c of report.connectors || []) {
      const authDesc = c.auth && c.auth.envVars && c.auth.envVars.length > 0
        ? `env:${c.auth.envVars.join(',')}`
        : 'public';
      lines.push(`- ${c.id} [${c.transport}, ${authDesc}, enclaveAllowed=${c.enclaveAllowed}] — ${c.description}`);
    }
  } else if (report.mode === 'validate') {
    lines.push(
      `RainMaker Connector Validation (ok=${report.ok}, enclave=${report.enclave ? 'on' : 'off'}, connectors=${report.connectorCount}, errors=${(report.errors || []).length})`
    );
    for (const err of (report.errors || []).slice(0, 10)) {
      lines.push(`  [${err.code}] ${err.path}: ${err.message}`);
    }
  } else if (report.mode === 'fence') {
    lines.push(report.fenced || '');
  } else {
    lines.push(JSON.stringify(report));
  }
  if (outputPath) lines.push(`Full output: ${outputPath}`);
  return lines.join('\n');
}

function parseCliArgs(argv = []) {
  const modes = new Set();
  let validatePath = null;
  let source = null;
  let inputPath = null;
  let text = null;
  let maxBytes = DEFAULT_FENCE_MAX_BYTES;
  let enclave = false;
  let outPath = null;
  let cwd = process.cwd();
  let json = false;
  let help = false;

  const takeValue = (arg, idx, flagName) => {
    const eq = arg.indexOf('=');
    if (eq !== -1) return { value: arg.slice(eq + 1), nextIdx: idx };
    if (idx + 1 >= argv.length) {
      throw createCodedError(`Missing value for ${flagName}`, 'CLI_ARG_ERROR');
    }
    return { value: argv[idx + 1], nextIdx: idx + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--list') {
      modes.add('list');
    } else if (arg === '--validate' || arg.startsWith('--validate=')) {
      const { value, nextIdx } = takeValue(arg, i, '--validate');
      i = nextIdx;
      if (!String(value || '').trim()) throw createCodedError('Missing path for --validate', 'CLI_ARG_ERROR');
      modes.add('validate');
      validatePath = value;
    } else if (arg === '--fence') {
      modes.add('fence');
    } else if (arg === '--source' || arg.startsWith('--source=')) {
      const { value, nextIdx } = takeValue(arg, i, '--source');
      i = nextIdx;
      if (!String(value || '').trim()) throw createCodedError('Missing value for --source', 'CLI_ARG_ERROR');
      source = value;
    } else if (arg === '--input' || arg.startsWith('--input=')) {
      const { value, nextIdx } = takeValue(arg, i, '--input');
      i = nextIdx;
      if (!String(value || '').trim()) throw createCodedError('Missing value for --input', 'CLI_ARG_ERROR');
      inputPath = value;
    } else if (arg === '--text' || arg.startsWith('--text=')) {
      const { value, nextIdx } = takeValue(arg, i, '--text');
      i = nextIdx;
      text = value;
    } else if (arg === '--max-bytes' || arg.startsWith('--max-bytes=')) {
      const { value, nextIdx } = takeValue(arg, i, '--max-bytes');
      i = nextIdx;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < MIN_FENCE_MAX_BYTES || parsed > HARD_FENCE_MAX_BYTES) {
        throw createCodedError(
          `Invalid --max-bytes "${value}": expected integer ${MIN_FENCE_MAX_BYTES}..${HARD_FENCE_MAX_BYTES}`,
          'CLI_ARG_ERROR'
        );
      }
      maxBytes = parsed;
    } else if (arg === '--enclave') {
      enclave = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      const { value, nextIdx } = takeValue(arg, i, '--out');
      i = nextIdx;
      if (!String(value || '').trim()) throw createCodedError('Missing value for --out', 'CLI_ARG_ERROR');
      outPath = value;
    } else if (arg === '--cwd' || arg.startsWith('--cwd=')) {
      const { value, nextIdx } = takeValue(arg, i, '--cwd');
      i = nextIdx;
      if (!String(value || '').trim()) throw createCodedError('Missing value for --cwd', 'CLI_ARG_ERROR');
      cwd = value;
    } else if (arg === '-h' || arg === '--help') {
      help = true;
    } else {
      throw createCodedError(`Unknown argument: ${arg}`, 'CLI_ARG_ERROR');
    }
  }

  if (modes.size === 0) modes.add('list');
  if (modes.size > 1) {
    throw createCodedError(`Conflicting mode flags: ${[...modes].join(', ')}`, 'CLI_ARG_ERROR');
  }

  return {
    mode: [...modes][0],
    validatePath,
    source,
    inputPath,
    text,
    maxBytes,
    enclave,
    outPath,
    cwd,
    json,
    help,
  };
}

function readBoundedStdin(maxBytes = MAX_INPUT_FILE_BYTES) {
  if (process.stdin.isTTY) {
    throw createCodedError('--fence requires --input <path>, --text <str>, or piped stdin', 'CLI_ARG_ERROR');
  }
  const chunks = [];
  const buf = Buffer.allocUnsafe(Math.min(65536, maxBytes + 1));
  const deadline = Date.now() + STDIN_READ_TIMEOUT_MS;
  const waitBuf = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;
  let total = 0;

  while (true) {
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      if (err && err.code === 'EAGAIN') {
        if (Date.now() > deadline) {
          throw createCodedError(`stdin read timed out after ${STDIN_READ_TIMEOUT_MS}ms`, 'INPUT_TIMEOUT');
        }
        if (waitBuf) Atomics.wait(waitBuf, 0, 0, 5);
        continue;
      }
      if (err && err.code === 'EOF') break;
      throw err;
    }
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) {
      throw createCodedError(`stdin input exceeds ${maxBytes} bytes`, 'INPUT_TOO_LARGE');
    }
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
  }

  return Buffer.concat(chunks, total).toString('utf8');
}

function cliHelpText() {
  return [
    'Usage: node engine/connectors.js (--list | --validate <path> |',
    '  --fence --source <id> [--input <path> | --text <str>] [--max-bytes <n>])',
    '  [--enclave] [--out <path>] [--cwd <path>] [--json]',
  ].join('\n');
}

function runCli(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    const wantsJson = argv.includes('--json');
    if (wantsJson) {
      const errOut = enforceBoundedJsonOutput(
        { ok: false, error: sanitizeText(err.message, 240), code: err.code || 'CLI_ARG_ERROR' },
        { maxBytes: MAX_STDOUT_BYTES }
      );
      process.stdout.write(errOut.json + '\n');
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
    const enclave = isEnclaveEnabled(env, opts.enclave);
    let payload;
    let defaultOutPath = path.join('.local', `connectors-${opts.mode}.json`);

    if (opts.mode === 'list') {
      payload = listConnectors({ enclave, env });
    } else if (opts.mode === 'validate') {
      const resolvedTarget = path.resolve(resolvedCwd, opts.validatePath);
      const stopDir = resolveStopDir(resolvedTarget, resolvedCwd);
      const cfg = readPlainJsonObjectBounded(resolvedTarget, MAX_CONFIG_BYTES, 'connector config', stopDir);
      const result = validateConnectorConfig(cfg, { enclave, env });
      payload = {
        ...result,
        mode: 'validate',
        configPath: path.basename(resolvedTarget),
      };
      defaultOutPath = path.join('.local', 'connectors-validate.json');
    } else if (opts.mode === 'fence') {
      if (!opts.source) {
        throw createCodedError('--fence requires --source <id>', 'CLI_ARG_ERROR');
      }
      if (opts.inputPath && opts.text !== null) {
        throw createCodedError('--fence accepts either --input or --text, not both', 'CLI_ARG_ERROR');
      }
      let rawText;
      if (opts.text !== null) {
        rawText = opts.text;
      } else if (opts.inputPath) {
        const resolvedInput = path.resolve(resolvedCwd, opts.inputPath);
        const stopDir = resolveStopDir(resolvedInput, resolvedCwd);
        rawText = readRegularFileBounded(resolvedInput, MAX_INPUT_FILE_BYTES, 'untrusted input', stopDir);
      } else {
        rawText = readBoundedStdin(MAX_INPUT_FILE_BYTES);
      }
      const fencedResult = fenceUntrustedExternalData(opts.source, rawText, { maxBytes: opts.maxBytes });
      payload = {
        ...fencedResult,
        mode: 'fence',
      };
      defaultOutPath = path.join('.local', 'connectors-fence.json');
    }

    const bounded = enforceBoundedJsonOutput(payload, {
      cwd: resolvedCwd,
      outPath: opts.outPath,
      defaultOutPath,
      maxBytes: MAX_STDOUT_BYTES,
    });

    if (opts.json) {
      process.stdout.write(bounded.json + '\n');
    } else {
      process.stdout.write(formatHumanSummary(payload, opts.mode === 'fence' ? null : bounded.outputPath) + '\n');
    }
    return payload.ok ? 0 : 1;
  } catch (err) {
    const code = err.code || 'CONNECTORS_ERROR';
    const exitCode = code === 'CLI_ARG_ERROR' ? 2 : 1;
    if (opts.json) {
      const errOut = enforceBoundedJsonOutput(
        { ok: false, error: sanitizeText(err.message, 240), code },
        { maxBytes: MAX_STDOUT_BYTES }
      );
      process.stdout.write(errOut.json + '\n');
    } else {
      process.stderr.write(`${sanitizeText(err.message, 500)}\n`);
    }
    return exitCode;
  }
}

if (require.main === module) {
  process.exit(runCli());
}

module.exports = {
  MAX_STDOUT_BYTES,
  DEFAULT_FENCE_MAX_BYTES,
  MIN_FENCE_MAX_BYTES,
  HARD_FENCE_MAX_BYTES,
  MAX_CONFIG_BYTES,
  MAX_INPUT_FILE_BYTES,
  UNTRUSTED_DATA_TAG,
  DEFAULT_TEMPLATE_PATH,
  READ_ONLY_TOOL_VERBS,
  MUTATING_TOKENS,
  isEnclaveEnabled,
  loadConnectorTemplate,
  listConnectors,
  validateConnectorConfig,
  fenceUntrustedExternalData,
  enforceBoundedJsonOutput,
  formatHumanSummary,
  parseCliArgs,
  runCli,
};
