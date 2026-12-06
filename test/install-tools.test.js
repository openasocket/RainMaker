'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const installer = require('../scripts/install-tools');

const ROOT = path.join(__dirname, '..');
const INSTALL_CLI = path.join(ROOT, 'scripts', 'install-tools.js');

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

function makeTrapBinDir(makeTmp, markerFile) {
  const binDir = makeTmp('rm-it-trap-bin-');
  const scriptPath = path.join(binDir, 'trap-impl.js');
  fs.writeFileSync(
    scriptPath,
    `const fs = require('fs');
fs.appendFileSync(${JSON.stringify(markerFile)}, process.argv.slice(1).join(' ') + '\\n', 'utf8');
process.exit(99);
`,
    'utf8'
  );

  const isWin = process.platform === 'win32';
  for (const name of ['brew', 'apt-get', 'dnf', 'pacman', 'sudo', 'winget', 'scoop', 'choco']) {
    const target = path.join(binDir, isWin ? `${name}.cmd` : name);
    if (isWin) {
      fs.writeFileSync(target, `@echo off\r\n"${process.execPath}" "${scriptPath}" ${name} %*\r\n`, 'utf8');
    } else {
      fs.writeFileSync(target, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "${name}" "$@"\n`, { mode: 0o755 });
      fs.chmodSync(target, 0o755);
    }
  }
  return binDir;
}

function runInstallerCli(args, { cwd = ROOT, env = process.env } = {}) {
  return spawnSync(process.execPath, [INSTALL_CLI, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
}

test('1. --check --json, --list --json, and --dry-run --json never execute mutating commands and exit 0', () => {
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-it-ws-');
    const home = makeTmp('rm-it-home-');
    const markerFile = path.join(ws, 'mutating-called.log');
    const trapBin = makeTrapBinDir(makeTmp, markerFile);

    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PATH: `${trapBin}${path.delimiter}${process.env.PATH || ''}`,
    };

    const checkRes = runInstallerCli(['--check', '--json'], { cwd: ws, env });
    assert.strictEqual(checkRes.status, 0, checkRes.stderr);
    const checkOut = JSON.parse(checkRes.stdout);
    assert.strictEqual(checkOut.checkOnly, true);
    assert.strictEqual(checkOut.dryRun, true);
    assert.strictEqual(checkOut.summary.total, 3);
    assert.strictEqual(checkOut.results.length, 3);
    assert.deepStrictEqual(checkOut.results.map((r) => r.id), ['jq', 'duckdb', 'gh']);
    assert.strictEqual(fs.existsSync(markerFile), false, '--check must never execute package managers');

    const listRes = runInstallerCli(['--list', '--json'], { cwd: ws, env });
    assert.strictEqual(listRes.status, 0, listRes.stderr);
    const listOut = JSON.parse(listRes.stdout);
    assert.strictEqual(listOut.checkOnly, true);
    assert.strictEqual(listOut.dryRun, true);
    assert.strictEqual(listOut.results.length, 3);
    assert.strictEqual(fs.existsSync(markerFile), false, '--list must never execute package managers');

    for (const args of [
      ['--dry-run', '--json'],
      ['--dry-run', '--tools', 'jq,duckdb,gh', '--json'],
    ]) {
      const res = runInstallerCli(args, { cwd: ws, env });
      assert.strictEqual(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.strictEqual(out.dryRun, true);
      assert.strictEqual(out.summary.total, 3);
      assert.strictEqual(fs.existsSync(markerFile), false, `${args.join(' ')} must never execute package managers`);
    }

    const dataRes = runInstallerCli(['--dry-run', '--category', 'data', '--json'], { cwd: ws, env });
    assert.strictEqual(dataRes.status, 0, dataRes.stderr);
    assert.deepStrictEqual(JSON.parse(dataRes.stdout).results.map((r) => r.id), ['jq', 'duckdb']);

    const backlogRes = runInstallerCli(['--dry-run', '--category', 'backlog', '--json'], { cwd: ws, env });
    assert.strictEqual(backlogRes.status, 0, backlogRes.stderr);
    assert.deepStrictEqual(JSON.parse(backlogRes.stdout).results.map((r) => r.id), ['gh']);
    assert.strictEqual(fs.existsSync(markerFile), false);

    // Programmatic dryRun never calls spawnFn
    const plan = installer.buildInstallPlan({
      platform: 'darwin',
      managers: { brew: '/opt/homebrew/bin/brew' },
      skipDetectInstalled: true,
    });
    let spawnCount = 0;
    const dryReport = installer.executeInstallPlan(plan, {
      dryRun: true,
      checkOnly: false,
      spawnFn: () => {
        spawnCount += 1;
        return { status: 0 };
      },
    });
    assert.strictEqual(spawnCount, 0);
    assert.strictEqual(dryReport.summary.wouldInstall, 3);
    assert.ok(dryReport.results.every((r) => r.status === 'would-install' && r.ok === true));

    // Programmatic execution uses shell: false, strict argv array, scrubbed env, and handles installed/failed/failFast
    const calls = [];
    const taintedEnv = {
      PATH: '/usr/bin',
      HOME: home,
      NODE_OPTIONS: '--require /evil.js',
      LD_PRELOAD: '/evil.so',
      DYLD_INSERT_LIBRARIES: '/evil.dylib',
      BASH_ENV: '/evil.sh',
      GIT_SSH_COMMAND: 'evil-ssh',
    };
    const execReport = installer.executeInstallPlan(plan, {
      dryRun: false,
      failFast: true,
      env: taintedEnv,
      spawnFn: (bin, args, opts) => {
        calls.push({ bin, args, opts });
        if (calls.length === 1) return { status: 0, stdout: 'ok', stderr: '' };
        return { status: 1, stdout: '', stderr: 'simulated install error' };
      },
    });
    assert.strictEqual(calls.length, 2, 'failFast stops after first failure');
    assert.strictEqual(calls[0].bin, '/opt/homebrew/bin/brew');
    assert.deepStrictEqual(calls[0].args, ['install', 'jq']);
    assert.strictEqual(calls[0].opts.shell, false);
    for (const k of ['NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'BASH_ENV', 'GIT_SSH_COMMAND']) {
      assert.strictEqual(Object.prototype.hasOwnProperty.call(calls[0].opts.env, k), false, `${k} must be scrubbed`);
    }
    assert.strictEqual(calls[0].opts.env.HOME, home);
    assert.strictEqual(execReport.summary.installed, 1);
    assert.strictEqual(execReport.summary.failed, 1);

    // Mixed already-installed and manual-required items
    const mixedPlan = {
      platform: 'linux',
      managers: [],
      totalSelected: 2,
      alreadyInstalled: 1,
      toInstall: 0,
      manualRequired: 1,
      items: [
        { id: 'jq', category: 'data', installed: true, installedPath: '/usr/bin/jq', action: 'already-installed', binary: null, args: [] },
        { id: 'gh', category: 'backlog', installed: false, installedPath: null, action: 'manual-required', binary: null, args: [], note: 'manual' },
      ],
    };
    const mixedReport = installer.executeInstallPlan(mixedPlan, { dryRun: false, spawnFn: () => { throw new Error('must not spawn'); } });
    assert.strictEqual(mixedReport.results[0].status, 'skipped-installed');
    assert.strictEqual(mixedReport.results[0].ok, true);
    assert.strictEqual(mixedReport.results[1].status, 'manual-required');
    assert.strictEqual(mixedReport.results[1].ok, false);
  });
});

test('2. Static source and helper invariants confirm shell: false, zero curl|sh, and scrubbed child env', () => {
  const src = fs.readFileSync(INSTALL_CLI, 'utf8');

  assert.match(src, /shell\s*:\s*false\b/, 'spawnFn call must explicitly specify shell: false');
  assert.strictEqual(/\bshell\s*:\s*true\b/.test(src), false, 'shell: true is strictly forbidden');
  assert.strictEqual(/\b(?:execSync|execFileSync|exec)\s*\(/.test(src), false, 'exec/execSync/execFileSync forbidden');
  assert.strictEqual(/\b(?:curl|wget)\b[^\n]*\|\s*(?:ba|z|da|k)?sh\b/i.test(src), false, 'curl|sh and wget|sh forbidden');

  // Verify every recipe across all tools and platforms uses a declared package manager and shell-free argv
  const forbiddenShellMeta = /[|;&`$<>]|\$\(/;
  for (const toolId of ['jq', 'duckdb', 'gh']) {
    const recipe = installer.TOOL_INSTALL_RECIPES[toolId];
    assert.ok(recipe, `missing recipe for ${toolId}`);
    for (const plat of ['darwin', 'linux', 'win32']) {
      const strategies = recipe[plat];
      assert.ok(Array.isArray(strategies) && strategies.length > 0, `missing ${plat} strategies for ${toolId}`);
      for (const strat of strategies) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(installer.PACKAGE_MANAGER_BINARIES, strat.manager),
          `unexpected manager ${strat.manager} in ${toolId}.${plat}`
        );
        assert.ok(Array.isArray(strat.args) && strat.args.length > 0);
        for (const arg of strat.args) {
          assert.strictEqual(typeof arg, 'string');
          assert.strictEqual(forbiddenShellMeta.test(arg), false, `shell metachar in ${toolId}.${plat} arg: ${arg}`);
        }
      }
    }
  }

  // Verify scrubChildEnv drops all 10 forbidden variables regardless of case and leaves input untouched
  const dirty = {
    PATH: '/usr/bin',
    HOME: '/tmp/home',
    RAINMAKER_KEEP: 'yes',
    NODE_OPTIONS: '--require /evil.js',
    node_options: '--require /evil-lower.js',
    LD_PRELOAD: '/evil.so',
    ld_preload: '/evil-lower.so',
    LD_LIBRARY_PATH: '/evil/lib',
    DYLD_INSERT_LIBRARIES: '/evil.dylib',
    dyld_insert_libraries: '/evil-lower.dylib',
    DYLD_LIBRARY_PATH: '/evil/dyld',
    BASH_ENV: '/evil.sh',
    bash_env: '/evil-lower.sh',
    ENV: '/evil-env.sh',
    PROMPT_COMMAND: 'evil',
    GIT_SSH_COMMAND: 'evil-ssh',
    git_ssh_command: 'evil-ssh-lower',
    GIT_EXEC_PATH: '/evil/git',
  };
  const snapshot = { ...dirty };
  const cleaned = installer.scrubChildEnv(dirty);
  assert.deepStrictEqual(dirty, snapshot, 'scrubChildEnv must not mutate input');
  assert.strictEqual(cleaned.PATH, '/usr/bin');
  assert.strictEqual(cleaned.HOME, '/tmp/home');
  assert.strictEqual(cleaned.RAINMAKER_KEEP, 'yes');

  for (const key of Object.keys(dirty)) {
    if (['PATH', 'HOME', 'RAINMAKER_KEEP'].includes(key)) continue;
    assert.strictEqual(Object.prototype.hasOwnProperty.call(cleaned, key), false, `${key} must be removed by scrubChildEnv`);
  }
});

test('3. Cross-platform recipe resolution, --no-sudo, Windows safe invocation, and fail-closed exit code 2', () => {
  // Darwin
  const macJq = installer.resolveInstallCommand('jq', {
    platform: 'darwin',
    managers: { brew: '/opt/homebrew/bin/brew' },
  });
  assert.strictEqual(macJq.manager, 'brew');
  assert.strictEqual(macJq.binary, '/opt/homebrew/bin/brew');
  assert.deepStrictEqual(macJq.args, ['install', 'jq']);

  const macMissing = installer.resolveInstallCommand('duckdb', {
    platform: 'darwin',
    managers: {},
  });
  assert.strictEqual(macMissing.manager, null);
  assert.strictEqual(macMissing.binary, null);
  assert.deepStrictEqual(macMissing.suggestedManagers, ['brew']);
  assert.ok(macMissing.homepage.includes('duckdb.org'));

  // Linux with sudo, root, and --no-sudo
  const linuxAptSudo = installer.resolveInstallCommand('jq', {
    platform: 'linux',
    managers: { apt: '/usr/bin/apt-get', sudo: '/usr/bin/sudo' },
    isRoot: false,
    noSudo: false,
  });
  assert.strictEqual(linuxAptSudo.manager, 'apt');
  assert.strictEqual(linuxAptSudo.binary, '/usr/bin/sudo');
  assert.deepStrictEqual(linuxAptSudo.args, ['/usr/bin/apt-get', 'install', '-y', 'jq']);

  const linuxPacmanGh = installer.resolveInstallCommand('gh', {
    platform: 'linux',
    managers: { pacman: '/usr/bin/pacman', sudo: '/usr/bin/sudo' },
    isRoot: false,
    noSudo: false,
  });
  assert.strictEqual(linuxPacmanGh.manager, 'pacman');
  assert.deepStrictEqual(linuxPacmanGh.args, ['/usr/bin/pacman', '-S', '--noconfirm', 'github-cli']);

  const linuxRootDirect = installer.resolveInstallCommand('dnf', {
    platform: 'linux',
    managers: {},
  });
  assert.strictEqual(linuxRootDirect, null);

  const linuxAsRoot = installer.resolveInstallCommand('jq', {
    platform: 'linux',
    managers: { dnf: '/usr/bin/dnf', sudo: '/usr/bin/sudo' },
    isRoot: true,
    noSudo: false,
  });
  assert.strictEqual(linuxAsRoot.manager, 'dnf');
  assert.strictEqual(linuxAsRoot.binary, '/usr/bin/dnf');
  assert.deepStrictEqual(linuxAsRoot.args, ['install', '-y', 'jq']);

  const linuxbrewBin = path.posix.join('/', 'home', 'linuxbrew', '.linuxbrew', 'bin', 'brew');
  const linuxNoSudoWithBrew = installer.resolveInstallCommand('jq', {
    platform: 'linux',
    managers: {
      apt: '/usr/bin/apt-get',
      dnf: '/usr/bin/dnf',
      pacman: '/usr/bin/pacman',
      sudo: '/usr/bin/sudo',
      brew: linuxbrewBin,
    },
    isRoot: false,
    noSudo: true,
  });
  assert.strictEqual(linuxNoSudoWithBrew.manager, 'brew');
  assert.strictEqual(linuxNoSudoWithBrew.binary, linuxbrewBin);
  assert.deepStrictEqual(linuxNoSudoWithBrew.args, ['install', 'jq']);

  const linuxNoSudoOnlyRootMgrs = installer.resolveInstallCommand('gh', {
    platform: 'linux',
    managers: {
      apt: '/usr/bin/apt-get',
      dnf: '/usr/bin/dnf',
      pacman: '/usr/bin/pacman',
      sudo: '/usr/bin/sudo',
    },
    isRoot: false,
    noSudo: true,
  });
  assert.strictEqual(linuxNoSudoOnlyRootMgrs.manager, null);
  assert.strictEqual(linuxNoSudoOnlyRootMgrs.binary, null);

  // CLI --dry-run --platform linux --no-sudo --json never plans sudo
  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-it-nosudo-');
    const home = makeTmp('rm-it-nosudo-home-');
    const markerFile = path.join(ws, 'nosudo-trap.log');
    const trapBin = makeTrapBinDir(makeTmp, markerFile);

    const cliNoSudo = runInstallerCli(
      ['--dry-run', '--platform', 'linux', '--no-sudo', '--json'],
      { cwd: ws, env: { ...process.env, HOME: home, USERPROFILE: home, PATH: trapBin } }
    );
    assert.strictEqual(cliNoSudo.status, 0, cliNoSudo.stderr);
    const noSudoOut = JSON.parse(cliNoSudo.stdout);
    assert.strictEqual(noSudoOut.platform, 'linux');
    for (const item of noSudoOut.results) {
      if (item.command) {
        assert.strictEqual(item.command.startsWith('sudo '), false, `--no-sudo must not emit sudo command: ${item.command}`);
      }
    }
    assert.strictEqual(fs.existsSync(markerFile), false);
  });

  // Win32 recipe preference: winget -> scoop -> choco
  const winWinget = installer.resolveInstallCommand('duckdb', {
    platform: 'win32',
    managers: { winget: 'C:\\Windows\\System32\\winget.exe', scoop: 'C:\\scoop\\scoop.cmd', choco: 'C:\\choco\\choco.exe' },
  });
  assert.strictEqual(winWinget.manager, 'winget');
  assert.ok(winWinget.args.includes('DuckDB.cli'));

  const winScoop = installer.resolveInstallCommand('jq', {
    platform: 'win32',
    managers: { scoop: 'C:\\scoop\\scoop.cmd', choco: 'C:\\choco\\choco.exe' },
  });
  assert.strictEqual(winScoop.manager, 'scoop');
  assert.deepStrictEqual(winScoop.args, ['install', 'jq']);

  const winChoco = installer.resolveInstallCommand('gh', {
    platform: 'win32',
    managers: { choco: 'C:\\choco\\choco.exe' },
  });
  assert.strictEqual(winChoco.manager, 'choco');
  assert.deepStrictEqual(winChoco.args, ['install', 'gh', '-y']);

  // Windows safe invocation (.cmd -> sibling .ps1 via powershell/pwsh) & PATHEXT filtering
  withTempDirs((makeTmp) => {
    const winDir = makeTmp('rm-it-win-');
    const cmdShim = path.join(winDir, 'scoop.cmd');
    const ps1Shim = path.join(winDir, 'scoop.ps1');
    const psExe = path.join(winDir, 'pwsh');
    fs.writeFileSync(cmdShim, '@echo off\r\n', 'utf8');
    fs.writeFileSync(ps1Shim, 'Write-Output "ok"\n', 'utf8');
    fs.writeFileSync(psExe, '', 'utf8');

    const inv = installer.resolveWindowsSafeInvocation(cmdShim, ['install', 'jq'], { PATH: winDir, PATHEXT: '.EXE;.CMD' }, { platform: 'win32' });
    assert.ok(inv.binary.toLowerCase().includes('pwsh') || inv.binary.toLowerCase().includes('powershell'));
    assert.deepStrictEqual(inv.args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Shim, 'install', 'jq']);

    const psExeDotExe = path.join(winDir, 'pwsh.exe');
    fs.writeFileSync(psExeDotExe, '', 'utf8');
    const scrubbedWinEnv = installer.scrubChildEnv({ Path: winDir, PathExt: '.EXE;.CMD', NODE_OPTIONS: '--evil' });
    const invMixedCase = installer.resolveWindowsSafeInvocation(cmdShim, ['install', 'jq'], scrubbedWinEnv, { platform: 'win32' });
    assert.strictEqual(invMixedCase.binary, psExeDotExe);
    assert.deepStrictEqual(invMixedCase.args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Shim, 'install', 'jq']);

    const exeInv = installer.resolveWindowsSafeInvocation('C:\\bin\\winget.exe', ['install'], {}, { platform: 'win32' });
    assert.strictEqual(exeInv.binary, 'C:\\bin\\winget.exe');
    assert.deepStrictEqual(exeInv.args, ['install']);

    const posixInv = installer.resolveWindowsSafeInvocation(cmdShim, ['install'], {}, { platform: 'darwin' });
    assert.strictEqual(posixInv.binary, cmdShim);
  });

  assert.deepStrictEqual(
    installer.filterWindowsPathext('.VBS;.EXE;.JS;.cmd;.WSF;.BAT;.com'),
    ['.exe', '.cmd', '.bat', '.com']
  );

  // normalizePlatform aliases + unsupported failure
  assert.strictEqual(installer.normalizePlatform('macos'), 'darwin');
  assert.strictEqual(installer.normalizePlatform('windows'), 'win32');
  assert.strictEqual(installer.normalizePlatform('linux'), 'linux');
  assert.throws(
    () => installer.normalizePlatform('freebsd'),
    (err) => err && err.exitCode === 2
  );

  // Fail-closed exit code 2 on unknown tools, unknown categories, unknown platforms, and invalid flags
  for (const badArgs of [
    ['--tools', 'unknown-tool'],
    ['--tools', 'jq,bogus'],
    ['--category', 'nonexistent'],
    ['--platform', 'freebsd'],
    ['--unknown-flag'],
    ['--tools'],
    ['--category='],
  ]) {
    const res = runInstallerCli(badArgs);
    assert.strictEqual(res.status, 2, `expected exit code 2 for ${badArgs.join(' ')}, got ${res.status}`);
    assert.ok(res.stderr.includes('[rainmaker-install-tools]'), `expected error stderr for ${badArgs.join(' ')}`);
  }
});
