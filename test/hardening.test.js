'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const fsSafe = require('../lib/fs-safe');
const installer = require('../scripts/install-all');
const { syncCursorHarness, mergeCursorHooksJson } = require('../scripts/cursor-sync');
const hooksLib = require('../hooks/lib');

const ROOT = path.join(__dirname, '..');

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeIsolatedEnv(homeDir, crewDir, extra = {}) {
  const env = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    CREW_CONFIG_DIR: crewDir,
    PATH: '',
    ...extra,
  };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.CURSOR_CONFIG_DIR;
  delete env.CREW_SLOPTIMIZE_MODE;
  delete env.CREW_GRAPH_NAVIGATION_MODE;
  delete env.CREW_ANTIGRAVITY_MODE;
  return env;
}

function runPythonScript(script) {
  const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  let lastRes = null;
  for (const bin of candidates) {
    const res = spawnSync(bin, ['-c', script], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 15000,
    });
    if (res.error && res.error.code === 'ENOENT') {
      lastRes = res;
      continue;
    }
    return res;
  }
  throw new Error(`Python interpreter not found (${candidates.join(', ')}): ${lastRes && lastRes.error && lastRes.error.message}`);
}

function runGit(cwd, args, extraEnv = null) {
  const res = spawnSync('git', ['-C', cwd, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
    encoding: 'utf8',
    timeout: 10000,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      ...(extraEnv || {}),
    },
  });
  assert.strictEqual(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return String(res.stdout || '').trim();
}

test('Class 1: symlink containment in copyTreeNoFollow, install-all, cursor-sync, and bounded O_NOFOLLOW reads', () => {
  withTempDir('rm-hardening-c1-', (tmp) => {
    const decoyFile = path.join(tmp, 'decoy.txt');
    fs.writeFileSync(decoyFile, 'ORIGINAL_DECOY\n', 'utf8');

    // 1a. copyTreeNoFollow refuses nested destination symlink inside existing subdirectory
    const srcTree = path.join(tmp, 'src-tree');
    const destTree = path.join(tmp, 'dest-tree');
    fs.mkdirSync(path.join(srcTree, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(srcTree, 'sub', 'payload.txt'), 'OVERWRITE\n', 'utf8');
    fs.mkdirSync(path.join(destTree, 'sub'), { recursive: true });
    fs.symlinkSync(decoyFile, path.join(destTree, 'sub', 'payload.txt'), 'file');

    assert.throws(
      () => fsSafe.copyTreeNoFollow(srcTree, destTree, 'test tree', tmp),
      /Refusing symlinked nested entry/
    );
    assert.strictEqual(fs.readFileSync(decoyFile, 'utf8'), 'ORIGINAL_DECOY\n');

    // 1b. install-all copyTreeFiltered refuses nested destination symlink inside Claude cache
    const claudeHome = path.join(tmp, 'claude-home');
    const claudeCrew = path.join(tmp, 'claude-crew');
    const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const claudeSkillDir = path.join(
      claudeHome,
      '.claude',
      'plugins',
      'cache',
      'rainmaker',
      'rainmaker',
      pkgVersion,
      'skills',
      'rainmaker'
    );
    fs.mkdirSync(claudeSkillDir, { recursive: true });
    fs.symlinkSync(decoyFile, path.join(claudeSkillDir, 'SKILL.md'), 'file');

    assert.throws(
      () => installer.syncAllHarnesses({
        noPull: true,
        harnesses: ['claude'],
        env: makeIsolatedEnv(claudeHome, claudeCrew),
      }),
      /Refusing symlinked nested entry/
    );
    assert.strictEqual(fs.readFileSync(decoyFile, 'utf8'), 'ORIGINAL_DECOY\n');

    // 1c. cursor-sync refuses nested destination symlink inside Cursor plugin & standalone skill subdirs
    const cursorHome = path.join(tmp, 'cursor-home');
    const cursorPluginSkill = path.join(cursorHome, '.cursor', 'plugins', 'rainmaker', 'skills', 'rainmaker');
    fs.mkdirSync(cursorPluginSkill, { recursive: true });
    fs.symlinkSync(decoyFile, path.join(cursorPluginSkill, 'SKILL.md'), 'file');

    assert.throws(
      () => syncCursorHarness({
        rootDir: ROOT,
        pluginId: 'rainmaker',
        version: pkgVersion,
        home: cursorHome,
        env: makeIsolatedEnv(cursorHome, path.join(tmp, 'cursor-crew')),
      }),
      /Refusing symlinked nested entry/
    );
    assert.strictEqual(fs.readFileSync(decoyFile, 'utf8'), 'ORIGINAL_DECOY\n');

    const cursorHome2 = path.join(tmp, 'cursor-home-2');
    const cursorStandaloneSkill = path.join(cursorHome2, '.cursor', 'skills', 'rainmaker');
    fs.mkdirSync(cursorStandaloneSkill, { recursive: true });
    fs.symlinkSync(decoyFile, path.join(cursorStandaloneSkill, 'SKILL.md'), 'file');

    assert.throws(
      () => syncCursorHarness({
        rootDir: ROOT,
        pluginId: 'rainmaker',
        version: pkgVersion,
        home: cursorHome2,
        env: makeIsolatedEnv(cursorHome2, path.join(tmp, 'cursor-crew-2')),
      }),
      /Refusing symlinked nested entry/
    );
    assert.strictEqual(fs.readFileSync(decoyFile, 'utf8'), 'ORIGINAL_DECOY\n');

    // 1d. readRegularFileBounded & readPlainJsonObjectBounded validation
    const regularJson = path.join(tmp, 'ok.json');
    fs.writeFileSync(regularJson, '{"ok":true}\n', 'utf8');
    assert.strictEqual(fsSafe.readRegularFileBounded(regularJson, 128), '{"ok":true}\n');
    assert.deepStrictEqual(fsSafe.readPlainJsonObjectBounded(regularJson, 128), { ok: true });

    const symJson = path.join(tmp, 'sym.json');
    fs.symlinkSync(regularJson, symJson, 'file');
    assert.throws(() => fsSafe.readRegularFileBounded(symJson, 128), /Refusing symlinked/);
    assert.throws(() => fsSafe.readPlainJsonObjectBounded(symJson, 128), /Refusing symlinked/);

    const subDir = path.join(tmp, 'not-a-file');
    fs.mkdirSync(subDir);
    assert.throws(() => fsSafe.readRegularFileBounded(subDir, 128), /Refusing non-regular/);
    assert.throws(() => fsSafe.readPlainJsonObjectBounded(subDir, 128), /Refusing non-regular/);

    const bigFile = path.join(tmp, 'big.json');
    fs.writeFileSync(bigFile, '{"pad":"' + 'x'.repeat(200) + '"}\n', 'utf8');
    assert.throws(() => fsSafe.readRegularFileBounded(bigFile, 64), /exceeds 64 bytes/);
    assert.throws(() => fsSafe.readPlainJsonObjectBounded(bigFile, 64), /exceeds 64 bytes/);

    for (const nonObj of ['[]', 'null', '"str"', '42']) {
      const f = path.join(tmp, `nonobj-${Buffer.from(nonObj).toString('hex')}.json`);
      fs.writeFileSync(f, nonObj, 'utf8');
      assert.throws(() => fsSafe.readPlainJsonObjectBounded(f, 128), /root must be a plain JSON object/);
    }
  });
});

test('Class 2: multiline [plugins].enabled TOML parsing, comment/string immunity, and fail-closed rejection', () => {
  const richToml = [
    '# [plugins]',
    '# enabled = ["fake-comment"]',
    'banner = """',
    '[plugins]',
    'enabled = ["fake-multiline-string"]',
    '"""',
    'inline_note = "[plugins]"',
    '',
    '[ui]',
    'theme = "dark"',
    '',
    '[plugins]',
    'timeout = 30',
    'enabled = [',
    '  "alpha",',
    '  # comment inside array',
    "  'beta',",
    '  "alpha",',
    ']',
    'enabled = ["gamma", "beta"]',
    '',
    '[other]',
    'enabled = ["keep-me"]',
    '',
  ].join('\n');

  const merged = installer.mergeGrokEnabledPluginsToml(richToml, 'rainmaker');
  assert.ok(merged.includes('# [plugins]\n# enabled = ["fake-comment"]'));
  assert.ok(merged.includes('enabled = ["fake-multiline-string"]'));
  assert.ok(merged.includes('inline_note = "[plugins]"'));
  assert.ok(merged.includes('[ui]\ntheme = "dark"'));
  assert.ok(merged.includes('timeout = 30'));
  assert.ok(merged.includes('[other]\nenabled = ["keep-me"]'));
  assert.ok(merged.includes('enabled = ["alpha", "beta", "gamma", "rainmaker"]'));
  assert.strictEqual(
    (merged.match(/^enabled = \[/gm) || []).length,
    3,
    'expected preserved multiline-string line, single collapsed [plugins] enabled line, and [other] enabled line'
  );
  const pluginsSection = merged.slice(merged.lastIndexOf('\n[plugins]\n'), merged.indexOf('\n[other]\n'));
  assert.strictEqual(
    (pluginsSection.match(/^enabled\s*=/gm) || []).length,
    1,
    'expected duplicate [plugins].enabled spans to collapse into a single line'
  );

  for (const malformed of [
    '[plugins]\nenabled = [\n  "alpha"\n',
    '[plugins]\nenabled = "foo"\n',
    '[plugins]\nenabled = ["foo\n]\n',
    "[plugins]\nenabled = ['foo\n]\n",
    '[plugins]\nenabled = ["foo"] trailing\n',
  ]) {
    assert.throws(
      () => installer.mergeGrokEnabledPluginsToml(malformed, 'rainmaker'),
      /Invalid \[plugins\]\.enabled in Grok config\.toml/
    );
  }

  // syncGrok fails closed without overwriting malformed Grok config.toml
  withTempDir('rm-hardening-c2-', (tmp) => {
    const home = path.join(tmp, 'home');
    const crewDir = path.join(tmp, 'crew');
    const grokDir = path.join(home, '.grok');
    fs.mkdirSync(grokDir, { recursive: true });
    const badToml = '[plugins]\nenabled = [\n  "alpha"\n';
    const grokConfig = path.join(grokDir, 'config.toml');
    fs.writeFileSync(grokConfig, badToml, 'utf8');

    const report = installer.syncAllHarnesses({
      noPull: true,
      harnesses: ['grok'],
      env: makeIsolatedEnv(home, crewDir),
    });
    const grokRes = report.results.find((r) => r.id === 'grok');
    assert.strictEqual(grokRes.status, 'error');
    assert.match(grokRes.error, /Invalid \[plugins\]\.enabled/);
    assert.strictEqual(fs.readFileSync(grokConfig, 'utf8'), badToml);
  });
});

test('Class 3: all assets/*.svg parse as safe XML and scripts/build-assets.py helpers pass Python checks', () => {
  const assetsDir = path.join(ROOT, 'assets');
  const svgFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.svg')).sort();
  assert.ok(svgFiles.length >= 4, 'expected SVG assets in assets/');

  for (const name of svgFiles) {
    const svgText = fs.readFileSync(path.join(assetsDir, name), 'utf8');
    assert.strictEqual(/<script\b/i.test(svgText), false, `${name} must not contain <script>`);
    const commentMatches = svgText.match(/<!--([\s\S]*?)-->/g) || [];
    for (const c of commentMatches) {
      const inner = c.slice(4, -3);
      assert.strictEqual(inner.includes('--'), false, `${name} XML comment must not contain --`);
    }
  }

  const pyRes = runPythonScript(`
import importlib.util
import io
import os
import subprocess
import sys
import xml.etree.ElementTree as ET
from contextlib import redirect_stderr
from pathlib import Path

assets_dir = Path(${JSON.stringify(assetsDir)})
svg_files = sorted(assets_dir.glob("*.svg"))
assert len(svg_files) >= 4
for svg_path in svg_files:
    text = svg_path.read_text(encoding="utf-8")
    root = ET.fromstring(text)
    assert root.tag.endswith("svg"), f"Unexpected root tag in {svg_path.name}: {root.tag}"

spec = importlib.util.spec_from_file_location("build_assets", ${JSON.stringify(path.join(ROOT, 'scripts', 'build-assets.py'))})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

src = Path(${JSON.stringify(path.join(ROOT, 'scripts', 'build-assets.py'))}).read_text(encoding="utf-8")
assert "except Exception: pass" not in src
assert "except: pass" not in src

assert mod.escape_xml_text('A & B <tag> "q"') == 'A &amp; B &lt;tag&gt; "q"'
assert mod.escape_xml_attr('A & B <x> "dq" \\'sq\\'') == 'A &amp; B &lt;x&gt; &quot;dq&quot; &apos;sq&apos;'
assert mod.format_xml_comment("safe comment") == "<!-- safe comment -->"

for bad_comment in ["bad--comment", "trailing-"]:
    try:
        mod.format_xml_comment(bad_comment)
        raise AssertionError(f"Expected ValueError for {bad_comment!r}")
    except ValueError:
        pass

class DummyPng:
    def save(self, buf, format="PNG"):
        buf.write(b"\\x89PNG\\r\\n\\x1a\\n")

svg_out = mod.wrap_svg_with_png(DummyPng(), 120, 40, 'Title & <1>', 'Aria "q" \\'s\\' & <2>')
parsed = ET.fromstring(svg_out)
assert parsed.attrib["aria-label"] == 'Aria "q" \\'s\\' & <2>'
assert parsed.find("{http://www.w3.org/2000/svg}title").text == "Title & <1>"

for bold in (False, True):
    candidates = mod.get_mono_font_candidates(bold=bold)
    assert any(c.startswith("/System/Library/Fonts/") for c in candidates), "missing macOS font candidate"
    assert any(c.startswith("/usr/share/fonts/") for c in candidates), "missing Linux font candidate"
    assert any(c.startswith("C:\\\\Windows\\\\Fonts\\\\") for c in candidates), "missing Windows font candidate"

orig_platform = sys.platform
orig_exists = os.path.exists
orig_run = subprocess.run
try:
    sys.platform = "darwin"
    os.path.exists = lambda p: p == "/usr/bin/iconutil" or orig_exists(p)

    def raise_cpe(*args, **kwargs):
        raise subprocess.CalledProcessError(1, ["iconutil"])

    subprocess.run = raise_cpe
    buf = io.StringIO()
    with redirect_stderr(buf):
        ok = mod.run_iconutil(Path("/tmp/fake.iconset"), Path("/tmp/fake.icns"))
    assert ok is False
    assert "Warning: iconutil failed" in buf.getvalue()

    def raise_oserror(*args, **kwargs):
        raise OSError("boom")

    subprocess.run = raise_oserror
    buf2 = io.StringIO()
    with redirect_stderr(buf2):
        ok2 = mod.run_iconutil(Path("/tmp/fake.iconset"), Path("/tmp/fake.icns"))
    assert ok2 is False
    assert "Warning: iconutil failed" in buf2.getvalue()
finally:
    sys.platform = orig_platform
    os.path.exists = orig_exists
    subprocess.run = orig_run
print("PYTHON_OK")
`);

  assert.strictEqual(pyRes.status, 0, `Python checks failed:\nstdout: ${pyRes.stdout}\nstderr: ${pyRes.stderr}`);
  assert.ok(pyRes.stdout.includes('PYTHON_OK'));
});

test('Class 4: Windows .cmd shim quoting, PATHEXT .ps1 exclusion, and Cursor adapterPath validation', () => {
  withTempDir('rm-hardening-c4-', (tmp) => {
    const shimDir = path.join(tmp, 'shims');
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(path.join(shimDir, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const goodEntry = path.join(shimDir, 'node_modules', 'pkg', 'cli.js');
    fs.writeFileSync(goodEntry, 'console.log("ok");\n', 'utf8');
    const outsideEntry = path.join(outsideDir, 'escape.js');
    fs.writeFileSync(outsideEntry, 'console.log("escape");\n', 'utf8');
    const escapedLink = path.join(shimDir, 'escaped-link.js');
    fs.symlinkSync(outsideEntry, escapedLink, 'file');

    const goodCmd = path.join(shimDir, 'good.cmd');
    fs.writeFileSync(goodCmd, '@echo off\r\n"%~dp0node_modules\\pkg\\cli.js" %*\r\n', 'utf8');
    assert.strictEqual(installer.resolveSafeWindowsShim(goodCmd), fs.realpathSync(goodEntry).includes(shimDir) ? goodEntry : fs.realpathSync(goodEntry));
    assert.strictEqual(fs.realpathSync(installer.resolveSafeWindowsShim(goodCmd)), fs.realpathSync(goodEntry));

    const badPayloads = [
      ['quote-in-single', "'%~dp0sub\"bad.js'\r\n"],
      ['single-in-double', '"%~dp0sub\'bad.js"\r\n'],
      ['cr-break', '"%~dp0sub\rbad.js"\r\n'],
      ['lf-break', '"%~dp0sub\nbad.js"\r\n'],
      ['nul-byte', '"%~dp0sub\0bad.js"\r\n'],
      ['percent-var', '"%~dp0%TEMP%\\bad.js"\r\n'],
      ['trailing-backslash', '"%~dp0sub\\\\"\r\n'],
      ['parens', '"%~dp0dir (x86)\\cli.js"\r\n'],
      ['traversal', '"%~dp0..\\outside\\escape.js"\r\n'],
      ['symlink-escape', '"%~dp0escaped-link.js"\r\n'],
    ];

    for (const [label, body] of badPayloads) {
      const cmdPath = path.join(shimDir, `bad-${label}.cmd`);
      fs.writeFileSync(cmdPath, `@echo off\r\n${body}`, 'utf8');
      assert.strictEqual(
        installer.resolveSafeWindowsShim(cmdPath),
        null,
        `expected resolveSafeWindowsShim to reject ${label}`
      );
    }

    // PATHEXT=.PS1;.CMD ignores .ps1 in both install-all and hooks/lib
    const binDir = path.join(tmp, 'winbin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'tool.ps1'), 'Write-Host hi\n', 'utf8');

    const origPlatformDesc = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      assert.strictEqual(
        installer.findBinaryOnPath('tool', { HOME: tmp, USERPROFILE: tmp, PATH: binDir, PATHEXT: '.PS1' }),
        null
      );
      assert.strictEqual(
        hooksLib.findExecutableOnPath('tool', { PATH: binDir, PATHEXT: '.PS1' }),
        null
      );

      fs.writeFileSync(path.join(binDir, 'tool.cmd'), '@echo off\r\n', 'utf8');
      assert.strictEqual(
        installer.findBinaryOnPath('tool', { HOME: tmp, USERPROFILE: tmp, PATH: binDir, PATHEXT: '.PS1;.CMD' }),
        path.join(binDir, 'tool.cmd')
      );
      assert.strictEqual(
        hooksLib.findExecutableOnPath('tool', { PATH: binDir, PATHEXT: '.PS1;.CMD' }),
        path.join(binDir, 'tool.cmd')
      );
    } finally {
      Object.defineProperty(process, 'platform', origPlatformDesc);
    }

    // mergeCursorHooksJson rejects unsafe adapterPath characters
    for (const badDir of [
      '/tmp/bad"dir',
      '/tmp/bad\rdir',
      '/tmp/bad\ndir',
      '/tmp/bad\0dir',
      '/tmp/bad%dir',
      '/tmp/bad$dir',
    ]) {
      assert.throws(
        () => mergeCursorHooksJson({}, 'rainmaker', badDir),
        /Unsafe Cursor adapter path/
      );
    }
  });
});

test('Class 5: fresh-install activation and per-harness corrupt/non-object JSON isolation', () => {
  // 5a. Fresh empty .claude/, .codex/, .grok/ directories activate rainmaker cleanly
  withTempDir('rm-hardening-c5-fresh-', (tmp) => {
    const home = path.join(tmp, 'home');
    const crewDir = path.join(tmp, 'crew');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.mkdirSync(path.join(home, '.grok'), { recursive: true });

    const report = installer.syncAllHarnesses({
      noPull: true,
      harnesses: ['claude', 'codex', 'grok'],
      env: makeIsolatedEnv(home, crewDir),
    });

    const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));
    assert.strictEqual(byId.claude.detected, true);
    assert.notStrictEqual(byId.claude.status, 'error');
    assert.strictEqual(byId.codex.detected, true);
    assert.notStrictEqual(byId.codex.status, 'error');
    assert.strictEqual(byId.grok.detected, true);
    assert.notStrictEqual(byId.grok.status, 'error');

    const claudeSettings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
    assert.strictEqual(claudeSettings.enabledPlugins['rainmaker@rainmaker'], true);
    const claudeInstalled = JSON.parse(
      fs.readFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')
    );
    assert.ok(Array.isArray(claudeInstalled.plugins['rainmaker@rainmaker']));

    const codexToml = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    assert.ok(codexToml.includes('[marketplaces.rainmaker]'));
    assert.ok(codexToml.includes('[plugins."rainmaker@rainmaker"]\nenabled = true'));

    const grokToml = fs.readFileSync(path.join(home, '.grok', 'config.toml'), 'utf8');
    assert.ok(grokToml.includes('[plugins]\nenabled = ["rainmaker"]'));
    const grokReg = JSON.parse(fs.readFileSync(path.join(home, '.grok', 'installed-plugins', 'registry.json'), 'utf8'));
    assert.ok(grokReg.repos['rainmaker-local'].plugins.rainmaker);
  });

  // 5b. Corrupt JSON and non-object JSON isolate failure to affected harness without clobbering corrupt files
  for (const badJson of ['{bad', '[]', 'null']) {
    withTempDir('rm-hardening-c5-iso-', (tmp) => {
      const home = path.join(tmp, 'home');
      const crewDir = path.join(tmp, 'crew');
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
      fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
      fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
      fs.mkdirSync(path.join(home, '.grok'), { recursive: true });

      const claudeSettingsPath = path.join(home, '.claude', 'settings.json');
      const cursorHooksPath = path.join(home, '.cursor', 'hooks.json');
      fs.writeFileSync(claudeSettingsPath, badJson, 'utf8');
      fs.writeFileSync(cursorHooksPath, badJson, 'utf8');

      const report = installer.syncAllHarnesses({
        noPull: true,
        harnesses: ['claude', 'cursor', 'codex', 'grok'],
        env: makeIsolatedEnv(home, crewDir),
      });

      const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));
      assert.strictEqual(byId.claude.status, 'error');
      assert.strictEqual(byId.cursor.status, 'error');
      assert.strictEqual(fs.readFileSync(claudeSettingsPath, 'utf8'), badJson);
      assert.strictEqual(fs.readFileSync(cursorHooksPath, 'utf8'), badJson);

      assert.strictEqual(byId.codex.detected, true);
      assert.notStrictEqual(byId.codex.status, 'error');
      assert.strictEqual(byId.grok.detected, true);
      assert.notStrictEqual(byId.grok.status, 'error');

      assert.strictEqual(fs.existsSync(path.join(home, '.codex', 'config.toml')), true);
      assert.strictEqual(fs.existsSync(path.join(home, '.grok', 'config.toml')), true);
      assert.strictEqual(fs.existsSync(path.join(crewDir, 'registry', 'personas', 'rainmaker.json')), true);
    });
  }
});

test('Class 6: zero Math.random() in runtime JS and writeAtomicNoFollow cleans up .tmp and refuses symlinks', () => {
  const dirsToScan = [path.join(ROOT, 'lib'), path.join(ROOT, 'scripts'), path.join(ROOT, 'hooks')];
  for (const dir of dirsToScan) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      const content = fs.readFileSync(path.join(dir, entry.name), 'utf8');
      assert.strictEqual(
        content.includes('Math.random('),
        false,
        `${path.relative(ROOT, path.join(dir, entry.name))} must not call Math.random()`
      );
    }
  }

  withTempDir('rm-hardening-c6-', (tmp) => {
    const workDir = path.join(tmp, 'work');
    fs.mkdirSync(workDir, { recursive: true });

    // Destination is an existing directory -> rename fails -> .tmp must be cleaned up
    const dirTarget = path.join(workDir, 'dest-is-dir');
    fs.mkdirSync(dirTarget);
    assert.throws(() => fsSafe.writeAtomicNoFollow(dirTarget, 'hello\n'));
    const leftoversAfterDir = fs.readdirSync(workDir).filter((n) => n.endsWith('.tmp'));
    assert.deepStrictEqual(leftoversAfterDir, [], 'no .tmp file should remain after rename failure');

    // Destination is a symlink -> refused and target untouched, no .tmp left behind
    const decoy = path.join(tmp, 'decoy.txt');
    fs.writeFileSync(decoy, 'KEEP\n', 'utf8');
    const symDest = path.join(workDir, 'sym-dest.txt');
    fs.symlinkSync(decoy, symDest, 'file');
    assert.throws(() => fsSafe.writeAtomicNoFollow(symDest, 'CLOBBER\n'), /Refusing symlinked/);
    assert.strictEqual(fs.readFileSync(decoy, 'utf8'), 'KEEP\n');
    assert.deepStrictEqual(fs.readdirSync(workDir).filter((n) => n.endsWith('.tmp')), []);

    // Ancestor directory is a symlink -> refused
    const symParent = path.join(tmp, 'sym-parent');
    fs.symlinkSync(workDir, symParent, 'dir');
    assert.throws(
      () => fsSafe.writeAtomicNoFollow(path.join(symParent, 'child.txt'), 'nope\n'),
      /Refusing symlinked/
    );
  });
});

test('Class 7: maybePullRepo opt-in guards on real git repos and POSIX X_OK executable check', () => {
  withTempDir('rm-hardening-c7-', (tmp) => {
    // 7a. Default (pull omitted) and --no-pull skip immediately
    const defaultRes = installer.maybePullRepo(ROOT, {});
    assert.strictEqual(defaultRes.attempted, false);
    assert.strictEqual(defaultRes.skipped, true);
    assert.strictEqual(defaultRes.reason, 'pull-disabled-by-default');

    const noPullRes = installer.maybePullRepo(ROOT, { pull: true, noPull: true });
    assert.strictEqual(noPullRes.attempted, false);
    assert.strictEqual(noPullRes.skipped, true);
    assert.strictEqual(noPullRes.reason, '--no-pull');

    // 7b. Real temp git repo on non-main branch
    const repoNonMain = path.join(tmp, 'repo-feature');
    fs.mkdirSync(repoNonMain);
    runGit(repoNonMain, ['init']);
    runGit(repoNonMain, ['config', 'user.email', 'test@example.com']);
    runGit(repoNonMain, ['config', 'user.name', 'Test User']);
    runGit(repoNonMain, ['checkout', '-b', 'feature/test']);
    fs.writeFileSync(path.join(repoNonMain, 'README.md'), 'hi\n', 'utf8');
    runGit(repoNonMain, ['add', 'README.md']);
    runGit(repoNonMain, ['commit', '-m', 'init']);

    // 7b-gpg. Ephemeral test commits must bypass global commit.gpgsign=true without hanging
    const fakeGlobalGitConfig = path.join(tmp, 'fake-global.gitconfig');
    fs.writeFileSync(
      fakeGlobalGitConfig,
      '[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = /nonexistent/gpg-must-not-be-invoked\n',
      'utf8'
    );
    runGit(
      repoNonMain,
      ['commit', '--allow-empty', '-m', 'unsigned-even-with-global-gpgsign'],
      { GIT_CONFIG_GLOBAL: fakeGlobalGitConfig }
    );

    const nonMainRes = installer.maybePullRepo(repoNonMain, { pull: true, env: process.env });
    assert.strictEqual(nonMainRes.attempted, false);
    assert.strictEqual(nonMainRes.reason, 'non-main-branch');

    // 7c. Real temp git repo on main without origin remote
    const repoNoOrigin = path.join(tmp, 'repo-no-origin');
    fs.mkdirSync(repoNoOrigin);
    runGit(repoNoOrigin, ['init']);
    runGit(repoNoOrigin, ['config', 'user.email', 'test@example.com']);
    runGit(repoNoOrigin, ['config', 'user.name', 'Test User']);
    runGit(repoNoOrigin, ['checkout', '-b', 'main']);
    fs.writeFileSync(path.join(repoNoOrigin, 'README.md'), 'hi\n', 'utf8');
    runGit(repoNoOrigin, ['add', 'README.md']);
    runGit(repoNoOrigin, ['commit', '-m', 'init']);

    const noOriginRes = installer.maybePullRepo(repoNoOrigin, { pull: true, env: process.env });
    assert.strictEqual(noOriginRes.attempted, false);
    assert.strictEqual(noOriginRes.reason, 'no-origin-remote');

    // 7d. Real temp git repo on main with origin remote and dirty worktree
    runGit(repoNoOrigin, ['remote', 'add', 'origin', path.join(tmp, 'bare-origin.git')]);
    fs.writeFileSync(path.join(repoNoOrigin, 'dirty.txt'), 'uncommitted\n', 'utf8');

    const dirtyRes = installer.maybePullRepo(repoNoOrigin, { pull: true, env: process.env });
    assert.strictEqual(dirtyRes.attempted, false);
    assert.strictEqual(dirtyRes.reason, 'dirty-worktree');

    // 7e. POSIX X_OK check (non-executable 0o644 skipped; executable 0o755 found)
    if (process.platform !== 'win32') {
      const binDir = path.join(tmp, 'posix-bin');
      fs.mkdirSync(binDir);
      const nonExec = path.join(binDir, 'mytool');
      fs.writeFileSync(nonExec, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
      fs.chmodSync(nonExec, 0o644);

      assert.strictEqual(
        installer.findBinaryOnPath('mytool', { HOME: tmp, PATH: binDir }),
        null,
        'non-executable 0o644 file must be skipped'
      );
      assert.strictEqual(
        hooksLib.findExecutableOnPath('mytool', { PATH: binDir }),
        null,
        'hooks/lib findExecutableOnPath must skip 0o644 file'
      );

      fs.chmodSync(nonExec, 0o755);
      assert.strictEqual(installer.findBinaryOnPath('mytool', { HOME: tmp, PATH: binDir }), nonExec);
      assert.strictEqual(hooksLib.findExecutableOnPath('mytool', { PATH: binDir }), nonExec);
    } else {
      const binDir = path.join(tmp, 'win-bin');
      fs.mkdirSync(binDir);
      const exePath = path.join(binDir, 'mytool.exe');
      fs.writeFileSync(exePath, '', 'utf8');
      assert.strictEqual(
        installer.findBinaryOnPath('mytool', { HOME: tmp, USERPROFILE: tmp, PATH: binDir }),
        exePath
      );
    }
  });
});

test('Class 8: crew-persona.json, INSTALL.md, CI workflow permissions, and npm pack allowlist/exclusions', () => {
  const persona = JSON.parse(fs.readFileSync(path.join(ROOT, 'crew-persona.json'), 'utf8'));
  assert.strictEqual(persona.installerTargets.harnesses.length, 9);
  assert.ok(persona.installerTargets.harnesses.includes('cursor'));

  const installPath = path.join(ROOT, 'INSTALL.md');
  assert.strictEqual(fs.existsSync(installPath), true, 'INSTALL.md must exist');
  const installDoc = fs.readFileSync(installPath, 'utf8');
  for (const requiredToken of [
    'claude',
    'codex',
    'copilot',
    'grok',
    'antigravity',
    'gemini',
    'pi',
    'opencode',
    'cursor',
    'Crew Registry',
    '--pull',
    '--no-pull',
    'Plugin-Scoped Skills',
    'Antigravity',
    '1x',
  ]) {
    assert.ok(installDoc.includes(requiredToken), `INSTALL.md missing "${requiredToken}"`);
  }

  const ciPath = path.join(ROOT, '.github', 'workflows', 'ci.yml');
  assert.strictEqual(fs.existsSync(ciPath), true, '.github/workflows/ci.yml must exist');
  const ciDoc = fs.readFileSync(ciPath, 'utf8');
  assert.match(ciDoc, /^permissions:\s*\n\s+contents:\s*read\b/m);
  assert.ok(ciDoc.includes('npm test'));
  assert.ok(ciDoc.includes('npm pack --dry-run'));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, 'package.json must declare a "files" allowlist');

  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packOut = execFileSync(npmBin, ['pack', '--dry-run', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000,
    shell: process.platform === 'win32',
  });
  const packData = JSON.parse(packOut);
  const packedPaths = new Set((packData[0] && packData[0].files || []).map((f) => f.path));

  for (const mustInclude of [
    'lib/fs-safe.js',
    'hooks/lib.js',
    'hooks/activation.js',
    'scripts/install-all.js',
    'scripts/cursor-sync.js',
    'scripts/antigravity-mode.js',
    'assets/badge.svg',
    'assets/seal.svg',
    'INSTALL.md',
  ]) {
    assert.ok(packedPaths.has(mustInclude), `npm pack must include ${mustInclude}`);
  }

  for (const packed of packedPaths) {
    assert.strictEqual(packed.startsWith('assets/') && packed.endsWith('.png'), false, `must exclude PNG: ${packed}`);
    assert.strictEqual(packed.endsWith('.icns'), false, `must exclude .icns: ${packed}`);
    assert.strictEqual(packed.startsWith('test/'), false, `must exclude test/: ${packed}`);
    assert.notStrictEqual(packed, '.rainmaker.json', 'must exclude .rainmaker.json');
    assert.notStrictEqual(packed, 'CLAUDE.md', 'must exclude CLAUDE.md');
    assert.strictEqual(packed.startsWith('.maestro/'), false, `must exclude .maestro/: ${packed}`);
    assert.strictEqual(packed.startsWith('.crew/flashmob/'), false, `must exclude .crew/flashmob/: ${packed}`);
  }
});
