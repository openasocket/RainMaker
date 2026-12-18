'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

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
  for (const name of ['brew', 'cargo', 'apt-get', 'dnf', 'pacman', 'sudo', 'winget', 'scoop', 'choco']) {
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
    const crewDir = path.join(home, 'crew');
    const xdgDir = path.join(home, 'xdg');
    fs.mkdirSync(crewDir, { recursive: true });
    fs.mkdirSync(xdgDir, { recursive: true });
    const markerFile = path.join(ws, 'mutating-called.log');
    const trapBin = makeTrapBinDir(makeTmp, markerFile);

    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CREW_CONFIG_DIR: crewDir,
      XDG_CONFIG_HOME: xdgDir,
      PATH: `${trapBin}${path.delimiter}${process.env.PATH || ''}`,
    };

    const checkRes = runInstallerCli(['--check', '--json'], { cwd: ws, env });
    assert.strictEqual(checkRes.status, 0, checkRes.stderr);
    assert.ok(Buffer.byteLength(checkRes.stdout, 'utf8') <= 8192, '--check --json stdout must stay <= 8192 bytes');
    const checkOut = JSON.parse(checkRes.stdout);
    assert.strictEqual(checkOut.checkOnly, true);
    assert.strictEqual(checkOut.dryRun, true);
    assert.strictEqual(checkOut.summary.total, 4);
    assert.strictEqual(checkOut.results.length, 4);
    assert.deepStrictEqual(checkOut.results.map((r) => r.id), ['crew-graph', 'jq', 'duckdb', 'gh']);
    assert.strictEqual(fs.existsSync(markerFile), false, '--check must never execute package managers');

    const listRes = runInstallerCli(['--list', '--json'], { cwd: ws, env });
    assert.strictEqual(listRes.status, 0, listRes.stderr);
    const listOut = JSON.parse(listRes.stdout);
    assert.strictEqual(listOut.checkOnly, true);
    assert.strictEqual(listOut.dryRun, true);
    assert.strictEqual(listOut.results.length, 4);
    assert.strictEqual(fs.existsSync(markerFile), false, '--list must never execute package managers');

    for (const args of [
      ['--dry-run', '--json'],
      ['--dry-run', '--tools', 'crew-graph,jq,duckdb,gh', '--json'],
    ]) {
      const res = runInstallerCli(args, { cwd: ws, env });
      assert.strictEqual(res.status, 0, res.stderr);
      const out = JSON.parse(res.stdout);
      assert.strictEqual(out.dryRun, true);
      assert.strictEqual(out.summary.total, 4);
      assert.strictEqual(fs.existsSync(markerFile), false, `${args.join(' ')} must never execute package managers`);
    }

    const graphRes = runInstallerCli(['--dry-run', '--category', 'graph', '--json'], { cwd: ws, env });
    assert.strictEqual(graphRes.status, 0, graphRes.stderr);
    assert.deepStrictEqual(JSON.parse(graphRes.stdout).results.map((r) => r.id), ['crew-graph']);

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
      tools: ['jq', 'duckdb', 'gh'],
      managers: { brew: '/opt/homebrew/bin/brew' },
      skipDetectInstalled: true,
      env: { HOME: home, USERPROFILE: home, CREW_CONFIG_DIR: crewDir, XDG_CONFIG_HOME: xdgDir },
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
  assert.strictEqual(src.toLowerCase().includes('openasocket/' + 'rustygraphify'), false, 'private rustygraphify URL forbidden');

  // Verify every recipe across all tools and platforms uses a declared package manager and shell-free argv
  const forbiddenShellMeta = /[|;&`$<>]|\$\(/;
  for (const toolId of ['crew-graph', 'jq', 'duckdb', 'gh']) {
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
      {
        cwd: ws,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          CREW_CONFIG_DIR: path.join(home, 'crew'),
          XDG_CONFIG_HOME: path.join(home, 'xdg'),
          PATH: trapBin,
        },
      }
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

function buildTarGzFixture(entryName, payloadBuf, typeFlag = '0') {
  const header = Buffer.alloc(512, 0);
  header.write(entryName, 0, Math.min(100, Buffer.byteLength(entryName)), 'utf8');
  header.write('0000755\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  const sizeOct = payloadBuf.length.toString(8).padStart(11, '0') + '\0';
  header.write(sizeOct, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(typeFlag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');

  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i];
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');

  const padLen = (512 - (payloadBuf.length % 512)) % 512;
  const tarBuf = Buffer.concat([
    header,
    payloadBuf,
    Buffer.alloc(padLen, 0),
    Buffer.alloc(1024, 0),
  ]);
  return zlib.gzipSync(tarBuf);
}

function buildZipFixture(entryName, payloadBuf, { deflate = false, unixMode = 0o100755 } = {}) {
  const nameBuf = Buffer.from(entryName, 'utf8');
  const compBuf = deflate ? zlib.deflateRawSync(payloadBuf) : payloadBuf;
  const method = deflate ? 8 : 0;

  const lfh = Buffer.alloc(30 + nameBuf.length, 0);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(compBuf.length, 18);
  lfh.writeUInt32LE(payloadBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(lfh, 30);

  const cdOffset = lfh.length + compBuf.length;
  const cdh = Buffer.alloc(46 + nameBuf.length, 0);
  cdh.writeUInt32LE(0x02014b4d, 0);
  cdh.writeUInt16LE(0x031e, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(method, 10);
  cdh.writeUInt32LE(compBuf.length, 20);
  cdh.writeUInt32LE(payloadBuf.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt32LE((unixMode << 16) >>> 0, 38);
  cdh.writeUInt32LE(0, 42);
  nameBuf.copy(cdh, 46);

  const eocd = Buffer.alloc(22, 0);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([lfh, compBuf, cdh, eocd]);
}

test('4. Solo crew-graph SHA-256 release install, cargo fallback, and CrewFlashMob ownership deferral', () => {
  // 1. Release asset mapping & URL allowlist
  const macArm = installer.getCrewGraphReleaseAsset('darwin', 'arm64');
  assert.strictEqual(macArm.asset, 'crew-graph-aarch64-apple-darwin.tar.gz');
  assert.strictEqual(macArm.binaryName, 'crew-graph');
  assert.strictEqual(
    macArm.assetUrl,
    'https://github.com/openasocket/crew-graph/releases/latest/download/crew-graph-aarch64-apple-darwin.tar.gz'
  );
  assert.strictEqual(
    installer.getCrewGraphReleaseAsset('win32', 'x64').asset,
    'crew-graph-x86_64-pc-windows-msvc.zip'
  );
  assert.strictEqual(installer.getCrewGraphReleaseAsset('linux', 'arm64').format, 'tar.gz');

  assert.doesNotThrow(() => installer.validateReleaseUrl(macArm.assetUrl));
  assert.throws(() => installer.validateReleaseUrl('http://github.com/openasocket/crew-graph'), /non-HTTPS/);
  assert.throws(() => installer.validateReleaseUrl('https://user:pass@github.com/x'), /credentials/);
  assert.throws(() => installer.validateReleaseUrl('https://evil.example.com/crew-graph.tar.gz'), /untrusted release host/);

  // 2. Archive extraction + SHA-256 verification (tar.gz and zip)
  const fakeBin = Buffer.from('#!/bin/sh\necho crew-graph\n', 'utf8');
  const tarGz = buildTarGzFixture('crew-graph-aarch64-apple-darwin/crew-graph', fakeBin);
  const tarSha = crypto.createHash('sha256').update(tarGz).digest('hex');
  const checksums = `${tarSha}  ${macArm.asset}\n`;

  assert.strictEqual(installer.parseSha256Sums(checksums, macArm.asset), tarSha);
  assert.strictEqual(installer.verifyBufferSha256(tarGz, tarSha), tarSha);
  assert.throws(() => installer.verifyBufferSha256(Buffer.from('tampered'), tarSha), /SHA-256 mismatch/);
  assert.deepStrictEqual(installer.extractBinaryFromTarGz(tarGz, 'crew-graph'), fakeBin);

  const symTar = buildTarGzFixture('crew-graph', fakeBin, '2');
  assert.throws(() => installer.extractBinaryFromTarGz(symTar, 'crew-graph'), /non-regular tar entry/);
  const travTar = buildTarGzFixture('../crew-graph', fakeBin, '0');
  assert.throws(() => installer.extractBinaryFromTarGz(travTar, 'crew-graph'), /path-traversal/);

  const winBin = Buffer.from('MZ-fake-crew-graph-exe', 'utf8');
  const zipDeflate = buildZipFixture('crew-graph.exe', winBin, { deflate: true });
  assert.deepStrictEqual(installer.extractBinaryFromZip(zipDeflate, 'crew-graph.exe'), winBin);
  const symZip = buildZipFixture('crew-graph.exe', winBin, { unixMode: 0o120777 });
  assert.throws(() => installer.extractBinaryFromZip(symZip, 'crew-graph.exe'), /symlink zip entry/);

  withTempDirs((makeTmp) => {
    const home = makeTmp('rm-cg-home-');
    const crewDir = path.join(home, 'crew');
    const xdgDir = path.join(home, 'xdg');
    fs.mkdirSync(crewDir, { recursive: true });
    fs.mkdirSync(xdgDir, { recursive: true });
    const soloEnv = { HOME: home, USERPROFILE: home, CREW_CONFIG_DIR: crewDir, XDG_CONFIG_HOME: xdgDir, PATH: '' };

    // 3. Solo install from SHA-256-verified release into ~/.local/bin/crew-graph (mock fetchFn, zero network)
    const soloPlan = installer.buildInstallPlan({
      platform: 'darwin',
      arch: 'arm64',
      tools: ['crew-graph'],
      managers: {},
      env: soloEnv,
    });
    assert.strictEqual(soloPlan.graphOwner.ownedByFlashmob, false);
    assert.strictEqual(soloPlan.items[0].action, 'install');
    assert.strictEqual(soloPlan.items[0].manager, 'release');

    const soloReport = installer.executeInstallPlan(soloPlan, {
      env: soloEnv,
      arch: 'arm64',
      fetchFn: (url) => (url.endsWith('SHA256SUMS.txt') ? checksums : tarGz),
    });
    assert.strictEqual(soloReport.summary.installed, 1);
    assert.strictEqual(soloReport.results[0].status, 'installed');
    assert.strictEqual(soloReport.results[0].sha256, tarSha);
    const expectedBinPath = path.join(home, '.local', 'bin', 'crew-graph');
    assert.strictEqual(soloReport.results[0].installedPath, expectedBinPath);
    assert.deepStrictEqual(fs.readFileSync(expectedBinPath), fakeBin);

    // 4. Subsequent --check detects installed binary in ~/.local/bin even with empty PATH
    const recheckPlan = installer.buildInstallPlan({
      platform: 'darwin',
      arch: 'arm64',
      tools: ['crew-graph'],
      managers: {},
      env: soloEnv,
    });
    assert.strictEqual(recheckPlan.items[0].installed, true);
    assert.strictEqual(recheckPlan.items[0].installedPath, expectedBinPath);
    assert.strictEqual(recheckPlan.items[0].action, 'already-installed');

    // 5. Fallback to cargo install when release download fails
    const freshHome = makeTmp('rm-cg-fb-home-');
    const freshCrew = path.join(freshHome, 'crew');
    fs.mkdirSync(freshCrew, { recursive: true });
    const fbEnv = { HOME: freshHome, USERPROFILE: freshHome, CREW_CONFIG_DIR: freshCrew, PATH: '' };
    const fbPlan = installer.buildInstallPlan({
      platform: 'darwin',
      arch: 'arm64',
      tools: ['crew-graph'],
      managers: { cargo: '/usr/local/bin/cargo' },
      env: fbEnv,
    });
    const cargoCalls = [];
    const fbReport = installer.executeInstallPlan(fbPlan, {
      env: fbEnv,
      arch: 'arm64',
      fetchFn: () => {
        throw new Error('simulated offline');
      },
      spawnFn: (bin, args, opts) => {
        cargoCalls.push({ bin, args, opts });
        return { status: 0, stdout: 'installed via cargo', stderr: '' };
      },
    });
    assert.strictEqual(fbReport.summary.installed, 1);
    assert.strictEqual(fbReport.results[0].manager, 'cargo');
    assert.strictEqual(fbReport.results[0].fallbackFrom, 'release');
    assert.strictEqual(cargoCalls.length, 1);
    assert.strictEqual(cargoCalls[0].bin, '/usr/local/bin/cargo');
    assert.deepStrictEqual(cargoCalls[0].args, [
      'install',
      '--git',
      'https://github.com/openasocket/crew-graph.git',
      '--locked',
      'crew-graph',
    ]);
    assert.strictEqual(cargoCalls[0].opts.shell, false);

    // 6. Symlinked target binary refuses overwrite in installCrewGraphFromRelease
    const symDir = makeTmp('rm-cg-sym-');
    const decoyTarget = path.join(symDir, 'decoy');
    fs.writeFileSync(decoyTarget, 'decoy', 'utf8');
    fs.symlinkSync(decoyTarget, path.join(symDir, 'crew-graph'), 'file');
    const symInstall = installer.installCrewGraphFromRelease({
      platform: 'darwin',
      arch: 'arm64',
      env: fbEnv,
      installDir: symDir,
      fetchFn: (url) => (url.endsWith('SHA256SUMS.txt') ? checksums : tarGz),
    });
    assert.strictEqual(symInstall.ok, false);
    assert.match(symInstall.error, /Refusing symlinked/);

    // 7. CrewFlashMob ownership deferral via $CREW_CONFIG_DIR/graph-owner.json
    fs.writeFileSync(
      path.join(freshCrew, 'graph-owner.json'),
      JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob', binary: 'crew-graph' }),
      'utf8'
    );
    const ownedPlan = installer.buildInstallPlan({
      platform: 'darwin',
      arch: 'arm64',
      tools: ['crew-graph'],
      managers: { cargo: '/usr/local/bin/cargo' },
      env: fbEnv,
    });
    assert.strictEqual(ownedPlan.graphOwner.ownedByFlashmob, true);
    assert.strictEqual(ownedPlan.managedByFlashmob, 1);
    assert.strictEqual(ownedPlan.items[0].action, 'managed-by-flashmob');
    assert.strictEqual(ownedPlan.items[0].managedBy, 'crew-flashmob');

    const ownedReport = installer.executeInstallPlan(ownedPlan, {
      env: fbEnv,
      fetchFn: () => {
        throw new Error('must not download when managed by crew-flashmob');
      },
      spawnFn: () => {
        throw new Error('must not spawn when managed by crew-flashmob');
      },
    });
    assert.strictEqual(ownedReport.summary.managedByFlashmob, 1);
    assert.strictEqual(ownedReport.results[0].status, 'managed-by-flashmob');
    assert.strictEqual(ownedReport.results[0].ok, true);

    // 8. Symlinked $CREW_CONFIG_DIR/graph-owner.json fails closed (exit 2)
    const symOwnerCrew = makeTmp('rm-cg-sym-crew-');
    const decoyOwner = path.join(symDir, 'decoy-owner.json');
    fs.writeFileSync(decoyOwner, JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob' }), 'utf8');
    fs.symlinkSync(decoyOwner, path.join(symOwnerCrew, 'graph-owner.json'), 'file');
    const symOwnerRes = runInstallerCli(['--check', '--tools', 'crew-graph', '--json'], {
      env: { ...fbEnv, CREW_CONFIG_DIR: symOwnerCrew },
    });
    assert.strictEqual(symOwnerRes.status, 2);
    assert.match(symOwnerRes.stderr, /Refusing symlinked/);
  });
});

test('5. Offline crew-graph version check (MIN_CREW_GRAPH_VERSION=0.4.0), --upgrade, and --enclave hard-block', () => {
  assert.strictEqual(installer.MIN_CREW_GRAPH_VERSION, '0.4.0');
  assert.strictEqual(installer.parseCrewGraphVersion('crew-graph 0.4.0\n'), '0.4.0');
  assert.strictEqual(installer.parseCrewGraphVersion('crew-graph v0.3.12 (abc123)\n'), '0.3.12');
  assert.strictEqual(installer.parseCrewGraphVersion('no version here'), null);
  assert.strictEqual(installer.compareSemver('0.3.9', '0.4.0'), -1);
  assert.strictEqual(installer.compareSemver('0.4.0', '0.4.0'), 0);
  assert.strictEqual(installer.compareSemver('0.5.0', '0.4.0'), 1);

  assert.strictEqual(installer.isEnclaveBlocked({}, false), false);
  assert.strictEqual(installer.isEnclaveBlocked({}, true), true);
  assert.strictEqual(installer.isEnclaveBlocked({ CREW_ENCLAVE: '1' }, false), true);
  assert.strictEqual(installer.isEnclaveBlocked({ CREW_NO_NETWORK: 'true' }, false), true);

  const parsedFlags = installer.parseCliArgs(['--upgrade', '--enclave']);
  assert.strictEqual(parsedFlags.upgrade, true);
  assert.strictEqual(parsedFlags.enclave, true);

  withTempDirs((makeTmp) => {
    const home = makeTmp('rm-cg-ver-home-');
    const crewDir = path.join(home, 'crew');
    const binDir = path.join(home, '.local', 'bin');
    fs.mkdirSync(crewDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    const cgPath = path.join(binDir, process.platform === 'win32' ? 'crew-graph.exe' : 'crew-graph');
    fs.writeFileSync(cgPath, '#!/bin/sh\necho "crew-graph 0.3.2"\n', { mode: 0o755 });
    const baseEnv = { HOME: home, USERPROFILE: home, CREW_CONFIG_DIR: crewDir, PATH: '' };

    // Outdated version detected offline without network calls
    const outdatedPlan = installer.buildInstallPlan({
      platform: 'darwin',
      arch: 'arm64',
      tools: ['crew-graph'],
      managers: { cargo: '/usr/local/bin/cargo' },
      env: baseEnv,
      versionSpawnFn: (bin, args, opts) => {
        assert.deepStrictEqual(args, ['--version']);
        assert.strictEqual(opts.shell, false);
        return { status: 0, stdout: 'crew-graph 0.3.2\n', stderr: '' };
      },
    });
    assert.strictEqual(outdatedPlan.items[0].installedVersion, '0.3.2');
    assert.strictEqual(outdatedPlan.items[0].minVersion, '0.4.0');
    assert.strictEqual(outdatedPlan.items[0].outdated, true);
    assert.strictEqual(outdatedPlan.items[0].action, 'already-installed');

    // Current version >= 0.4.0 is not outdated
    const currentPlan = installer.buildInstallPlan({
      platform: 'darwin',
      arch: 'arm64',
      tools: ['crew-graph'],
      managers: {},
      env: baseEnv,
      versionSpawnFn: () => ({ status: 0, stdout: 'crew-graph 0.4.0\n', stderr: '' }),
    });
    assert.strictEqual(currentPlan.items[0].installedVersion, '0.4.0');
    assert.strictEqual(currentPlan.items[0].outdated, false);

    // --upgrade plans upgrade and injects --force into cargo fallback args
    const upgradePlan = installer.buildInstallPlan({
      platform: 'darwin',
      arch: 'arm64',
      tools: ['crew-graph'],
      managers: { cargo: '/usr/local/bin/cargo' },
      env: baseEnv,
      upgrade: true,
      versionSpawnFn: () => ({ status: 0, stdout: 'crew-graph 0.3.2\n', stderr: '' }),
    });
    assert.strictEqual(upgradePlan.toUpgrade, 1);
    assert.strictEqual(upgradePlan.items[0].action, 'upgrade');
    assert.ok(upgradePlan.items[0].fallback.args.includes('--force'));
    const dryUpgrade = installer.executeInstallPlan(upgradePlan, { dryRun: true, env: baseEnv });
    assert.strictEqual(dryUpgrade.summary.wouldUpgrade, 1);
    assert.strictEqual(dryUpgrade.results[0].status, 'would-upgrade');

    // ownedByFlashmob + outdated version surfaces crew-flashmob graph upgrade hint
    fs.writeFileSync(
      path.join(crewDir, 'graph-owner.json'),
      JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob', binary: 'crew-graph' }),
      'utf8'
    );
    const ownedOutdated = installer.buildInstallPlan({
      platform: 'darwin',
      arch: 'arm64',
      tools: ['crew-graph'],
      managers: { cargo: '/usr/local/bin/cargo' },
      env: baseEnv,
      upgrade: true,
      versionSpawnFn: () => ({ status: 0, stdout: 'crew-graph 0.3.2\n', stderr: '' }),
    });
    assert.strictEqual(ownedOutdated.items[0].action, 'managed-by-flashmob');
    assert.strictEqual(ownedOutdated.items[0].outdated, true);
    assert.match(ownedOutdated.items[0].note, /crew-flashmob graph upgrade/);
    fs.rmSync(path.join(crewDir, 'graph-owner.json'), { force: true });

    // --enclave and CREW_ENCLAVE=1 hard-block remote install/upgrade with zero fetchFn/spawnFn calls
    for (const [label, opts] of [
      ['--enclave', { enclave: true, env: baseEnv }],
      ['CREW_ENCLAVE=1', { enclave: false, env: { ...baseEnv, CREW_ENCLAVE: '1' } }],
    ]) {
      const encPlan = installer.buildInstallPlan({
        platform: 'darwin',
        arch: 'arm64',
        tools: ['crew-graph'],
        managers: { cargo: '/usr/local/bin/cargo' },
        upgrade: true,
        env: opts.env,
        enclave: opts.enclave,
        versionSpawnFn: () => ({ status: 0, stdout: 'crew-graph 0.3.2\n', stderr: '' }),
      });
      assert.strictEqual(encPlan.enclave, true, `${label} must set plan.enclave`);
      assert.strictEqual(encPlan.blockedEnclave, 1, `${label} must count blockedEnclave`);
      assert.strictEqual(encPlan.items[0].action, 'blocked-enclave', `${label} must block upgrade`);
      const encReport = installer.executeInstallPlan(encPlan, {
        env: opts.env,
        dryRun: false,
        fetchFn: () => {
          throw new Error(`${label} must never invoke fetchFn`);
        },
        spawnFn: () => {
          throw new Error(`${label} must never invoke spawnFn`);
        },
      });
      assert.strictEqual(encReport.summary.blockedEnclave, 1);
      assert.strictEqual(encReport.results[0].status, 'blocked-enclave');
      assert.strictEqual(encReport.results[0].ok, false);
    }
  });
});
