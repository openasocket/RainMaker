#!/usr/bin/env node
'use strict';
// RainMaker Cross-Platform Local CLI Tool Installer (macOS / Linux / Windows).
// Explicit, user-invoked installer for optional local CLI utilities (jq, duckdb, gh).
// Never invoked automatically during normal agent turns.
// Security invariants:
//   - shell: false everywhere (strict argv arrays, no shell pipelines)
//   - scrubbed child environment (strips NODE_OPTIONS, LD_PRELOAD, DYLD_*, BASH_ENV, ENV, PROMPT_COMMAND, GIT_*)
//   - fail-closed exit code 2 on unknown tools, categories, platforms, or options

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const VALID_CATEGORIES = Object.freeze(new Set(['data', 'backlog', 'all']));

const SCRUBBED_ENV_KEYS = Object.freeze(new Set([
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
]));

const ALLOWED_WIN_PATHEXT = Object.freeze(['.exe', '.cmd', '.bat', '.com']);
const ALLOWED_WIN_PATHEXT_SET = new Set(ALLOWED_WIN_PATHEXT);

const TOOL_CATALOG = Object.freeze({
  jq: Object.freeze({
    id: 'jq',
    category: 'data',
    binaries: Object.freeze(['jq']),
    description: 'Lightweight JSON processor for ledger, inbox, and connector payloads',
    homepage: 'https://jqlang.org/download/',
  }),
  duckdb: Object.freeze({
    id: 'duckdb',
    category: 'data',
    binaries: Object.freeze(['duckdb']),
    description: 'Embedded analytical SQL engine for CSV, JSONL, and Parquet datasets',
    homepage: 'https://duckdb.org/docs/installation/',
  }),
  gh: Object.freeze({
    id: 'gh',
    category: 'backlog',
    binaries: Object.freeze(['gh']),
    description: 'GitHub CLI for read-only issue, PR, and discussion backlog queries',
    homepage: 'https://cli.github.com/',
  }),
});

const TOOL_INSTALL_RECIPES = Object.freeze({
  jq: Object.freeze({
    homepage: 'https://jqlang.org/download/',
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'jq']) }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'jq']) }),
    ]),
    win32: Object.freeze([
      Object.freeze({ manager: 'winget', args: Object.freeze(['install', '--id', 'jqlang.jq', '-e', '--accept-package-agreements', '--accept-source-agreements']) }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'jq']) }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'jq', '-y']) }),
    ]),
  }),
  duckdb: Object.freeze({
    homepage: 'https://duckdb.org/docs/installation/',
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'duckdb']) }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'duckdb']) }),
    ]),
    win32: Object.freeze([
      Object.freeze({ manager: 'winget', args: Object.freeze(['install', '--id', 'DuckDB.cli', '-e', '--accept-package-agreements', '--accept-source-agreements']) }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'duckdb']) }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'duckdb', '-y']) }),
    ]),
  }),
  gh: Object.freeze({
    homepage: 'https://cli.github.com/',
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'gh']) }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'gh']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'gh']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'github-cli']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'gh']) }),
    ]),
    win32: Object.freeze([
      Object.freeze({ manager: 'winget', args: Object.freeze(['install', '--id', 'GitHub.cli', '-e', '--accept-package-agreements', '--accept-source-agreements']) }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'gh']) }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'gh', '-y']) }),
    ]),
  }),
});

const PACKAGE_MANAGER_BINARIES = Object.freeze({
  brew: Object.freeze(['brew']),
  apt: Object.freeze(['apt-get']),
  dnf: Object.freeze(['dnf']),
  pacman: Object.freeze(['pacman']),
  winget: Object.freeze(['winget']),
  scoop: Object.freeze(['scoop']),
  choco: Object.freeze(['choco']),
  sudo: Object.freeze(['sudo']),
});

function createCliError(message, exitCode = 2) {
  const err = new Error(message);
  err.exitCode = exitCode;
  return err;
}

function getEnvValue(env, key) {
  if (!env || typeof env !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(env, key)) return env[key];
  const target = key.toUpperCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toUpperCase() === target) return v;
  }
  return undefined;
}

function getHomeDir(env = process.env) {
  const safeEnv = env || {};
  const rawHome = getEnvValue(safeEnv, 'HOME');
  const rawProfile = getEnvValue(safeEnv, 'USERPROFILE');
  const home = (typeof rawHome === 'string' && rawHome.trim())
    || (typeof rawProfile === 'string' && rawProfile.trim())
    || os.homedir();
  return home;
}

function filterWindowsPathext(pathextEnv) {
  if (typeof pathextEnv !== 'string' || !pathextEnv.trim()) {
    return [...ALLOWED_WIN_PATHEXT];
  }
  const seen = new Set();
  const filtered = [];
  for (const raw of pathextEnv.split(';')) {
    const ext = raw.trim().toLowerCase();
    if (!ext || seen.has(ext)) continue;
    if (ALLOWED_WIN_PATHEXT_SET.has(ext)) {
      seen.add(ext);
      filtered.push(ext);
    }
  }
  return filtered.length > 0 ? filtered : [...ALLOWED_WIN_PATHEXT];
}

function scrubChildEnv(env = process.env) {
  const clean = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (!SCRUBBED_ENV_KEYS.has(k.toUpperCase())) {
      clean[k] = v;
    }
  }
  return clean;
}

function findExecutable(binName, env = process.env, options = {}) {
  const platform = options.platform || process.platform;
  const isWin = platform === 'win32';
  const home = getHomeDir(env);
  const pathSep = isWin ? ';' : ':';
  const rawDirs = String(getEnvValue(env, 'PATH') || '').split(pathSep).filter(Boolean);
  const extraDirs = options.includeDefaultDirs === false
    ? []
    : (isWin
      ? [
        path.join(home, 'scoop', 'shims'),
        path.join(home, '.local', 'bin'),
        'C:\\ProgramData\\chocolatey\\bin',
      ]
      : [
        '/opt/homebrew/bin',
        '/usr/local/bin',
        path.posix.join('/', 'home', 'linuxbrew', '.linuxbrew', 'bin'),
        path.join(home, '.local', 'bin'),
      ]);
  const dirs = [...new Set([...rawDirs, ...extraDirs])];
  const exts = isWin ? filterWindowsPathext(getEnvValue(env, 'PATHEXT')) : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.resolve(dir, isWin ? `${binName}${ext}` : binName);
      try {
        const st = fs.statSync(candidate);
        if (!st.isFile()) continue;
        if (!isWin) fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // continue searching remaining directories
      }
    }
  }
  return null;
}

function detectPackageManagers(env = process.env, options = {}) {
  const platform = options.platform || process.platform;
  const detected = {};
  for (const [mgr, bins] of Object.entries(PACKAGE_MANAGER_BINARIES)) {
    for (const bin of bins) {
      const found = findExecutable(bin, env, {
        platform,
        includeDefaultDirs: options.includeDefaultDirs,
      });
      if (found) {
        detected[mgr] = found;
        break;
      }
    }
  }
  return detected;
}

function detectToolBinary(toolId, env = process.env, options = {}) {
  const spec = TOOL_CATALOG[toolId];
  if (!spec) return null;
  for (const bin of spec.binaries) {
    const found = findExecutable(bin, env, options);
    if (found) return found;
  }
  return null;
}

function normalizePlatform(rawPlatform) {
  const p = String(rawPlatform || process.platform).trim().toLowerCase();
  if (p === 'macos' || p === 'mac' || p === 'osx' || p === 'darwin') return 'darwin';
  if (p === 'linux') return 'linux';
  if (p === 'windows' || p === 'win' || p === 'win32') return 'win32';
  throw createCliError(`Unsupported platform "${rawPlatform}". Expected darwin, linux, or win32.`, 2);
}

function selectTargetTools({ tools = [], categories = [] } = {}) {
  const allIds = Object.keys(TOOL_CATALOG);

  const normalizedTools = [];
  if (tools.length > 0) {
    const unknown = [];
    for (const raw of tools) {
      const id = String(raw || '').trim().toLowerCase();
      if (!id) continue;
      if (!TOOL_CATALOG[id]) {
        unknown.push(raw);
      } else if (!normalizedTools.includes(id)) {
        normalizedTools.push(id);
      }
    }
    if (unknown.length > 0) {
      throw createCliError(`Unknown tool ID(s): ${unknown.join(', ')}. Valid IDs: ${allIds.join(', ')}`, 2);
    }
  }

  const wantedCats = new Set();
  let includeAllCats = false;
  if (categories.length > 0) {
    for (const raw of categories) {
      const cat = String(raw || '').trim().toLowerCase();
      if (!cat) continue;
      if (!VALID_CATEGORIES.has(cat)) {
        throw createCliError(`Unknown category "${raw}". Valid categories: data, backlog, all`, 2);
      }
      if (cat === 'all') {
        includeAllCats = true;
      } else {
        wantedCats.add(cat);
      }
    }
  }

  if (normalizedTools.length > 0) {
    if (wantedCats.size > 0 && !includeAllCats) {
      return normalizedTools.filter((id) => wantedCats.has(TOOL_CATALOG[id].category));
    }
    return normalizedTools;
  }

  if (wantedCats.size > 0 && !includeAllCats) {
    return allIds.filter((id) => wantedCats.has(TOOL_CATALOG[id].category));
  }

  return allIds;
}

function resolveInstallCommand(toolId, {
  platform = process.platform,
  managers = {},
  noSudo = false,
  isRoot = (typeof process.getuid === 'function' ? process.getuid() === 0 : false),
} = {}) {
  const plat = normalizePlatform(platform);
  const recipe = TOOL_INSTALL_RECIPES[toolId];
  if (!recipe) return null;
  const strategies = recipe[plat] || [];

  for (const strat of strategies) {
    const mgrBin = managers[strat.manager];
    if (!mgrBin) continue;

    if (strat.needsRoot && plat === 'linux' && !isRoot) {
      if (noSudo || !managers.sudo) continue;
      return {
        manager: strat.manager,
        binary: managers.sudo,
        args: [mgrBin, ...strat.args],
        display: `sudo ${path.basename(mgrBin)} ${strat.args.join(' ')}`,
        note: strat.note || null,
        homepage: recipe.homepage,
      };
    }

    return {
      manager: strat.manager,
      binary: mgrBin,
      args: [...strat.args],
      display: `${path.basename(mgrBin)} ${strat.args.join(' ')}`,
      note: strat.note || null,
      homepage: recipe.homepage,
    };
  }

  return {
    manager: null,
    binary: null,
    args: [],
    display: null,
    note: `No supported package manager found on PATH for ${toolId} on ${plat}. Install manually: ${recipe.homepage}`,
    homepage: recipe.homepage,
    suggestedManagers: [...new Set(strategies.map((s) => s.manager))],
  };
}

function buildInstallPlan(options = {}) {
  const env = options.env || process.env;
  const platform = normalizePlatform(options.platform || process.platform);
  const managers = options.managers || detectPackageManagers(env, {
    platform,
    includeDefaultDirs: options.includeDefaultDirs,
  });
  const selectedIds = selectTargetTools({
    tools: options.tools || [],
    categories: options.categories || [],
  });
  const noSudo = Boolean(options.noSudo);
  const isRoot = typeof options.isRoot === 'boolean'
    ? options.isRoot
    : (typeof process.getuid === 'function' ? process.getuid() === 0 : false);

  const items = selectedIds.map((id) => {
    const spec = TOOL_CATALOG[id];
    const installedPath = options.skipDetectInstalled
      ? null
      : detectToolBinary(id, env, { platform, includeDefaultDirs: options.includeDefaultDirs });
    const plan = resolveInstallCommand(id, { platform, managers, noSudo, isRoot });
    return {
      id,
      category: spec.category,
      binaries: [...spec.binaries],
      description: spec.description,
      installed: Boolean(installedPath),
      installedPath: installedPath || null,
      action: installedPath
        ? 'already-installed'
        : (plan && plan.binary ? 'install' : 'manual-required'),
      manager: plan ? plan.manager : null,
      binary: plan ? plan.binary : null,
      args: plan ? plan.args : [],
      command: plan ? plan.display : null,
      note: plan ? plan.note : null,
      homepage: plan ? plan.homepage : null,
      suggestedManagers: (plan && plan.suggestedManagers) || [],
    };
  });

  return {
    platform,
    managers: Object.keys(managers).sort(),
    totalSelected: items.length,
    alreadyInstalled: items.filter((i) => i.installed).length,
    toInstall: items.filter((i) => i.action === 'install').length,
    manualRequired: items.filter((i) => i.action === 'manual-required').length,
    items,
  };
}

function resolveWindowsSafeInvocation(binary, args, env = process.env, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32' || typeof binary !== 'string') {
    return { binary, args };
  }
  const lower = binary.toLowerCase();
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat')) {
    return { binary, args };
  }
  // Prefer sibling .ps1 invoked via pwsh/powershell with shell: false
  const siblingPs1 = binary.slice(0, -4) + '.ps1';
  if (fs.existsSync(siblingPs1)) {
    const pwsh = findExecutable('pwsh', env, { platform })
      || findExecutable('powershell', env, { platform })
      || 'powershell.exe';
    return {
      binary: pwsh,
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', siblingPs1, ...args],
    };
  }
  return { binary, args };
}

function executeInstallPlan(plan, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const checkOnly = Boolean(options.checkOnly);
  const env = scrubChildEnv(options.env || process.env);
  const spawnFn = options.spawnFn || spawnSync;
  const failFast = Boolean(options.failFast);
  const timeoutMs = Math.max(10000, Number(options.timeoutMs) || 300000);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const results = [];
  for (const item of plan.items) {
    if (item.action === 'already-installed') {
      const rec = { ...item, status: 'skipped-installed', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }
    if (item.action === 'manual-required' || !item.binary) {
      const rec = { ...item, status: 'manual-required', ok: false };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }
    if (dryRun) {
      const rec = { ...item, status: 'would-install', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    const inv = resolveWindowsSafeInvocation(item.binary, item.args, env, { platform: plan.platform });
    const res = spawnFn(inv.binary, inv.args, {
      env,
      encoding: 'utf8',
      timeout: timeoutMs,
      shell: false,
      stdio: options.inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const ok = !res.error && res.status === 0;
    const rec = {
      ...item,
      status: ok ? 'installed' : 'failed',
      ok,
      exitCode: typeof res.status === 'number' ? res.status : -1,
      error: res.error
        ? res.error.message
        : (!ok ? String(res.stderr || res.stdout || '').trim().slice(0, 400) : null),
    };
    results.push(rec);
    if (onProgress) onProgress(rec);
    if (!ok && failFast) break;
  }

  const installedCount = results.filter((r) => r.status === 'installed').length;
  const failedCount = results.filter((r) => r.status === 'failed').length;
  const manualCount = results.filter((r) => r.status === 'manual-required').length;
  return {
    platform: plan.platform,
    dryRun,
    checkOnly,
    managers: plan.managers,
    summary: {
      total: plan.totalSelected,
      alreadyInstalled: plan.alreadyInstalled,
      installed: installedCount,
      wouldInstall: results.filter((r) => r.status === 'would-install').length,
      failed: failedCount,
      manualRequired: manualCount,
    },
    results,
  };
}

function readFlagValue(argv, index, flagName) {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw createCliError(`Missing value for ${flagName}`, 2);
  }
  return next;
}

function splitCsvValues(rawValue, flagName) {
  const items = String(rawValue || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (items.length === 0) {
    throw createCliError(`Empty value for ${flagName}`, 2);
  }
  return items;
}

function parseCliArgs(argv = []) {
  const opts = {
    dryRun: false,
    checkOnly: false,
    json: false,
    noSudo: false,
    failFast: false,
    help: false,
    platform: null,
    categories: [],
    tools: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--check' || a === '--list') {
      opts.checkOnly = true;
      opts.dryRun = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--no-sudo') {
      opts.noSudo = true;
    } else if (a === '--fail-fast') {
      opts.failFast = true;
    } else if (a === '-h' || a === '--help') {
      opts.help = true;
    } else if (a === '--platform') {
      opts.platform = readFlagValue(argv, i, '--platform');
      i += 1;
    } else if (a.startsWith('--platform=')) {
      const val = a.slice('--platform='.length).trim();
      if (!val) throw createCliError('Empty value for --platform', 2);
      opts.platform = val;
    } else if (a === '--category' || a === '--categories') {
      const val = readFlagValue(argv, i, a);
      i += 1;
      opts.categories.push(...splitCsvValues(val, a));
    } else if (a.startsWith('--category=') || a.startsWith('--categories=')) {
      const flagName = a.slice(0, a.indexOf('='));
      const val = a.slice(a.indexOf('=') + 1);
      opts.categories.push(...splitCsvValues(val, flagName));
    } else if (a === '--tool' || a === '--tools') {
      const val = readFlagValue(argv, i, a);
      i += 1;
      opts.tools.push(...splitCsvValues(val, a));
    } else if (a.startsWith('--tool=') || a.startsWith('--tools=')) {
      const flagName = a.slice(0, a.indexOf('='));
      const val = a.slice(a.indexOf('=') + 1);
      opts.tools.push(...splitCsvValues(val, flagName));
    } else {
      throw createCliError(`Unknown option: ${a}`, 2);
    }
  }
  return opts;
}

function printUsage() {
  console.log([
    'RainMaker Cross-Platform Local CLI Tool Installer (macOS / Linux / Windows)',
    '',
    'Usage: node scripts/install-tools.js [options]',
    '',
    'Options:',
    '  --dry-run                       Preview exact install plan without installing anything',
    '  --check, --list                 Show installed vs. missing status for optional CLI tools',
    '  --category <list>               Filter by category: data,backlog,all',
    '  --tools <id[,id...]>            Select specific tool IDs only (comma-separated)',
    '  --platform <darwin|linux|win32> Override OS target for --dry-run inspection',
    '  --no-sudo                       Skip Linux root package managers (use user-space managers only)',
    '  --fail-fast                     Stop on first install failure (default: continue remaining tools)',
    '  --json                          Output machine-readable JSON summary',
    '  -h, --help                      Show this help text',
    '',
    'Supported optional CLI tools (3):',
    '  data:    jq, duckdb',
    '  backlog: gh',
    '',
    'Note: RainMaker NEVER auto-installs tools during agent turns; this script is strictly user-invoked.',
  ].join('\n'));
}

function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    console.error(`[rainmaker-install-tools] ${err.message}`);
    process.exit(err.exitCode || 2);
  }

  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  let plan;
  try {
    plan = buildInstallPlan({
      platform: opts.platform || process.platform,
      categories: opts.categories,
      tools: opts.tools,
      noSudo: opts.noSudo,
    });
  } catch (err) {
    console.error(`[rainmaker-install-tools] ${err.message}`);
    process.exit(err.exitCode || 2);
  }

  if (!opts.json) {
    console.log(`RainMaker CLI Tool Installer (${plan.platform}) — detected package managers: ${plan.managers.join(', ') || 'none'}`);
  }

  const report = executeInstallPlan(plan, {
    dryRun: opts.dryRun,
    checkOnly: opts.checkOnly,
    failFast: opts.failFast,
    inheritStdio: !opts.json && !opts.dryRun,
    onProgress: (rec) => {
      if (opts.json) return;
      if (rec.status === 'skipped-installed') {
        console.log(`  [ok]      ${rec.id.padEnd(8)} (${rec.category.padEnd(7)}) already installed at ${rec.installedPath}`);
      } else if (rec.status === 'would-install') {
        console.log(`  [plan]    ${rec.id.padEnd(8)} (${rec.category.padEnd(7)}) -> ${rec.command}`);
      } else if (rec.status === 'installed') {
        console.log(`  [added]   ${rec.id.padEnd(8)} (${rec.category.padEnd(7)}) installed via ${rec.manager}`);
      } else if (rec.status === 'manual-required') {
        console.log(`  [manual]  ${rec.id.padEnd(8)} (${rec.category.padEnd(7)}) ${rec.note}`);
      } else {
        console.log(`  [failed]  ${rec.id.padEnd(8)} (${rec.category.padEnd(7)}) ${rec.command} -> ${rec.error || `exit ${rec.exitCode}`}`);
      }
    },
  });

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const s = report.summary;
    console.log('');
    console.log(
      `Summary: total=${s.total} installed=${s.alreadyInstalled + s.installed} `
      + (opts.dryRun ? `wouldInstall=${s.wouldInstall} ` : `newlyInstalled=${s.installed} failed=${s.failed} `)
      + `manualRequired=${s.manualRequired}`
    );
  }

  if (!opts.dryRun && report.summary.failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  TOOL_CATALOG,
  TOOL_INSTALL_RECIPES,
  PACKAGE_MANAGER_BINARIES,
  VALID_CATEGORIES,
  SCRUBBED_ENV_KEYS,
  ALLOWED_WIN_PATHEXT,
  getHomeDir,
  filterWindowsPathext,
  scrubChildEnv,
  findExecutable,
  detectPackageManagers,
  detectToolBinary,
  normalizePlatform,
  selectTargetTools,
  resolveInstallCommand,
  resolveWindowsSafeInvocation,
  buildInstallPlan,
  executeInstallPlan,
  parseCliArgs,
  printUsage,
  main,
};
