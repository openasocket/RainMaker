'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MAX_PROMPT_BYTES = 24 * 1024;
const MAX_DESC_BYTES = 140;
const MAX_AGENTS_MD_LINES = 110;
const MAX_ENGINE_STDOUT_BYTES = 8192;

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

function listFilesRecursive(dirAbs) {
  const out = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function makeCleanEnv(makeTmp, extra = {}) {
  const home = makeTmp('rm-cb-home-');
  const xdg = path.join(home, 'xdg');
  const crewDir = path.join(home, 'crew');
  const stateDir = path.join(home, 'state');
  const crewSessionDir = path.join(home, 'crew-sessions');
  for (const d of [xdg, crewDir, stateDir, crewSessionDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: xdg,
    CREW_CONFIG_DIR: crewDir,
    RAINMAKER_STATE_DIR: stateDir,
    CREW_SESSION_STATE_DIR: crewSessionDir,
    PATH: '',
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith('CREW_') || key.startsWith('RAINMAKER_')) {
      if (
        key !== 'CREW_CONFIG_DIR' &&
        key !== 'CREW_SESSION_STATE_DIR' &&
        key !== 'RAINMAKER_STATE_DIR'
      ) {
        delete env[key];
      }
    }
  }
  delete env.ST_DISABLED;
  delete env.SLOP_SERVER_URL;
  return { home, xdg, crewDir, stateDir, crewSessionDir, env: { ...env, ...extra } };
}

function assertHeadlessChromeFlagsSafe(text, label) {
  const headlessNeedle = '--' + 'headless';
  const cdpNeedle = '--' + 'remote-debugging-port';
  if (text.includes(headlessNeedle) || text.includes(cdpNeedle)) {
    assert.ok(
      text.includes('--use-mock-keychain'),
      `${label} uses headless Chrome/CDP without --use-mock-keychain`
    );
    assert.ok(
      text.includes('--password-store=basic'),
      `${label} uses headless Chrome/CDP without --password-store=basic`
    );
  }
}

test('1. skills/*/SKILL.md enforce <=140B single-line description, disable-model-invocation, openai.yaml, <=24KiB, and zero inline datasets', () => {
  const skillsRoot = path.join(ROOT, 'skills');
  const dirs = fs.readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  assert.ok(dirs.length >= 6, `expected >= 6 skill directories, found ${dirs.length}`);

  const datasetBlockLangs = new Set(['csv', 'tsv', 'json', 'jsonl', 'ndjson']);
  const payloadMarkers = ['input_cost_per_token', 'output_cost_per_token', 'NAICS_2022'];

  for (const name of dirs) {
    const skillPath = path.join(skillsRoot, name, 'SKILL.md');
    const yamlPath = path.join(skillsRoot, name, 'agents', 'openai.yaml');

    assert.strictEqual(fs.existsSync(skillPath), true, `missing ${skillPath}`);
    assert.strictEqual(fs.lstatSync(skillPath).isSymbolicLink(), false, `${skillPath} must not be a symlink`);
    assert.strictEqual(fs.existsSync(yamlPath), true, `missing ${yamlPath}`);
    assert.strictEqual(fs.lstatSync(yamlPath).isSymbolicLink(), false, `${yamlPath} must not be a symlink`);

    const content = fs.readFileSync(skillPath, 'utf8');
    const byteSize = Buffer.byteLength(content, 'utf8');
    assert.ok(
      byteSize <= MAX_PROMPT_BYTES,
      `skills/${name}/SKILL.md exceeds ${MAX_PROMPT_BYTES} bytes (${byteSize})`
    );

    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fmMatch, `skills/${name}/SKILL.md missing YAML frontmatter`);
    const fm = fmMatch[1];
    const fmLines = fm.split(/\r?\n/);

    const descIdx = fmLines.findIndex((l) => /^description:\s*/.test(l));
    assert.ok(descIdx !== -1, `skills/${name}/SKILL.md missing description in frontmatter`);

    const rawDesc = fmLines[descIdx].replace(/^description:\s*/, '').trim();
    assert.strictEqual(/^[|>][+-]?$/.test(rawDesc), false, `skills/${name}/SKILL.md description must be single-line`);
    if (descIdx + 1 < fmLines.length) {
      assert.strictEqual(/^\s+\S/.test(fmLines[descIdx + 1]), false, `skills/${name}/SKILL.md description must not wrap onto indented lines`);
    }

    const desc = (rawDesc.startsWith('"') && rawDesc.endsWith('"')) || (rawDesc.startsWith("'") && rawDesc.endsWith("'"))
      ? rawDesc.slice(1, -1)
      : rawDesc;
    const descBytes = Buffer.byteLength(desc, 'utf8');
    assert.ok(desc.length > 0, `skills/${name}/SKILL.md description must be non-empty`);
    assert.ok(descBytes <= MAX_DESC_BYTES, `skills/${name}/SKILL.md description exceeds ${MAX_DESC_BYTES} bytes (${descBytes})`);

    assert.match(fm, /^disable-model-invocation:\s*true$/m, `skills/${name}/SKILL.md must set disable-model-invocation: true`);

    const yamlText = fs.readFileSync(yamlPath, 'utf8');
    assert.match(
      yamlText,
      /allow_implicit_invocation:\s*false/,
      `skills/${name}/agents/openai.yaml must set allow_implicit_invocation: false`
    );

    for (const m of content.matchAll(/```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g)) {
      const lang = (m[1] || '').toLowerCase();
      const body = m[2] || '';
      assert.strictEqual(
        datasetBlockLangs.has(lang),
        false,
        `skills/${name}/SKILL.md must not inline ${lang} dataset blocks`
      );
      assert.ok(
        Buffer.byteLength(body, 'utf8') <= 2048,
        `skills/${name}/SKILL.md fenced block exceeds 2048 bytes`
      );
    }

    let csvRun = 0;
    let jsonlRun = 0;
    for (const line of content.split(/\r?\n/)) {
      if (/^[^\s#>*`-][^,\n]*(?:,[^,\n]*){3,}$/.test(line)) {
        csvRun += 1;
        assert.ok(csvRun < 5, `skills/${name}/SKILL.md contains inline CSV dataset blob`);
      } else {
        csvRun = 0;
      }
      if (/^\s*\{.*\}\s*$/.test(line)) {
        jsonlRun += 1;
        assert.ok(jsonlRun < 4, `skills/${name}/SKILL.md contains inline JSONL dataset blob`);
      } else {
        jsonlRun = 0;
      }
    }

    for (const marker of payloadMarkers) {
      assert.strictEqual(content.includes(marker), false, `skills/${name}/SKILL.md contains inline dataset marker ${marker}`);
    }
  }
});

test('2. agents/, rules/, and AGENTS.md stay <= 24 KiB and AGENTS.md <= 110 lines', () => {
  const agentsFiles = listFilesRecursive(path.join(ROOT, 'agents'));
  const rulesFiles = listFilesRecursive(path.join(ROOT, 'rules'));
  assert.ok(agentsFiles.length >= 1, 'expected at least 1 file in agents/');
  assert.ok(rulesFiles.length >= 1, 'expected at least 1 file in rules/');

  const targets = [path.join(ROOT, 'AGENTS.md'), ...agentsFiles, ...rulesFiles];
  for (const abs of targets) {
    assert.strictEqual(fs.existsSync(abs), true, `missing ${abs}`);
    assert.strictEqual(fs.lstatSync(abs).isSymbolicLink(), false, `${abs} must not be a symlink`);
    const content = fs.readFileSync(abs, 'utf8');
    const bytes = Buffer.byteLength(content, 'utf8');
    const rel = path.relative(ROOT, abs);
    assert.ok(bytes <= MAX_PROMPT_BYTES, `${rel} exceeds ${MAX_PROMPT_BYTES} bytes (${bytes})`);
    if (rel === 'AGENTS.md') {
      const lineCount = content.split(/\r?\n/).length;
      assert.ok(lineCount <= MAX_AGENTS_MD_LINES, `AGENTS.md exceeds ${MAX_AGENTS_MD_LINES} lines (${lineCount})`);
    }
  }
});

test('3. hooks/tooling.js exists and standby hooks emit 0 bytes when unconfigured or disabled', () => {
  const toolingPath = path.join(ROOT, 'hooks', 'tooling.js');
  assert.strictEqual(fs.existsSync(toolingPath), true, 'hooks/tooling.js must exist');
  assert.strictEqual(fs.lstatSync(toolingPath).isSymbolicLink(), false, 'hooks/tooling.js must not be a symlink');

  const tooling = require('../hooks/tooling');
  assert.strictEqual(typeof tooling.formatToolingContext, 'function');
  assert.strictEqual(typeof tooling.resolveToolingRuntime, 'function');

  const hookPayloads = [
    ['session-start.js', { session_id: 'cb-standby-1', source: 'startup' }],
    ['prompt.js', { session_id: 'cb-standby-1', prompt: 'list files in src/' }],
    ['subagent-start.js', { session_id: 'cb-standby-1', agent_type: 'Explore' }],
    ['guard.js', { session_id: 'cb-standby-1', tool_name: 'Write', tool_input: { file_path: 'a.txt', content: 'hello' } }],
  ];

  withTempDirs((makeTmp) => {
    const ws = makeTmp('rm-cb-ws-');
    const clean = makeCleanEnv(makeTmp);

    assert.strictEqual(Buffer.byteLength(tooling.formatToolingContext(ws, clean.env), 'utf8'), 0);

    for (const [script, payload] of hookPayloads) {
      const res = spawnSync(process.execPath, [path.join(ROOT, 'hooks', script)], {
        cwd: ws,
        env: clean.env,
        input: JSON.stringify({ ...payload, cwd: ws }),
        encoding: 'utf8',
        shell: false,
        timeout: 8000,
      });
      assert.strictEqual(res.status, 0, `${script} (unconfigured) failed: ${res.stderr}`);
      assert.strictEqual(Buffer.byteLength(res.stdout || '', 'utf8'), 0, `${script} (unconfigured) must emit 0 bytes`);
    }

    const disabledEnv = makeCleanEnv(makeTmp, {
      CREW_SOLO_PERSONA: 'rainmaker',
      RAINMAKER_LEVEL: 'off',
      RAINMAKER_SUBAGENTS: '0',
      RAINMAKER_GUARD: '0',
      ST_DISABLED: '1',
      CREW_SLOPTIMIZE_MODE: 'disabled',
      CREW_GRAPH_NAVIGATION_MODE: 'disabled',
    });

    const rt = tooling.resolveToolingRuntime(ws, disabledEnv.env);
    assert.strictEqual(rt.sloptimize.active, false);
    assert.strictEqual(rt.sloptimize.disabled, true);
    assert.strictEqual(rt.graphNavigation.active, false);
    assert.strictEqual(rt.graphNavigation.disabled, true);

    for (const [script, payload] of hookPayloads) {
      const res = spawnSync(process.execPath, [path.join(ROOT, 'hooks', script)], {
        cwd: ws,
        env: disabledEnv.env,
        input: JSON.stringify({ ...payload, session_id: 'cb-disabled-1', cwd: ws }),
        encoding: 'utf8',
        shell: false,
        timeout: 8000,
      });
      assert.strictEqual(res.status, 0, `${script} (disabled) failed: ${res.stderr}`);
      assert.strictEqual(Buffer.byteLength(res.stdout || '', 'utf8'), 0, `${script} (disabled) must emit 0 bytes`);
    }
  });
});

test('4. crew-persona.json tooling metadata uses strictly relative repo-contained paths that exist on disk', () => {
  const persona = JSON.parse(fs.readFileSync(path.join(ROOT, 'crew-persona.json'), 'utf8'));
  assert.ok(persona && typeof persona.tooling === 'object' && persona.tooling !== null && !Array.isArray(persona.tooling));

  const rootReal = fs.realpathSync(ROOT);
  const pathKeys = ['engine', 'datasetsEngine', 'connectorsEngine', 'toolInstaller'];
  for (const key of pathKeys) {
    assert.strictEqual(typeof persona.tooling[key], 'string', `crew-persona.json tooling.${key} must be a string`);
  }

  for (const [key, value] of Object.entries(persona.tooling)) {
    if (typeof value === 'string') {
      assert.ok(value.length > 0, `tooling.${key} must be non-empty`);
      assert.strictEqual(/[\0\r\n\\]/.test(value), false, `tooling.${key} contains illegal control/backslash characters`);
      assert.strictEqual(path.isAbsolute(value), false, `tooling.${key} must be relative: ${value}`);
      assert.strictEqual(value.startsWith('/') || /^[A-Za-z]:/.test(value), false, `tooling.${key} must not be rooted: ${value}`);
      assert.strictEqual(value.split('/').includes('..'), false, `tooling.${key} must not traverse with ..: ${value}`);

      const abs = path.resolve(ROOT, value);
      assert.ok(abs.startsWith(ROOT + path.sep), `tooling.${key} escapes repo root: ${value}`);
      assert.strictEqual(fs.existsSync(abs), true, `tooling.${key} target does not exist: ${value}`);
      const st = fs.lstatSync(abs);
      assert.strictEqual(st.isSymbolicLink(), false, `tooling.${key} target must not be a symlink: ${value}`);
      assert.strictEqual(st.isFile(), true, `tooling.${key} target must be a regular file: ${value}`);
      assert.ok(fs.realpathSync(abs).startsWith(rootReal + path.sep), `tooling.${key} realpath escapes repo root`);
    }
  }

  for (const listKey of ['datasets', 'foundryBuiltins']) {
    const arr = persona.tooling[listKey];
    assert.ok(Array.isArray(arr) && arr.length > 0, `tooling.${listKey} must be a non-empty array`);
    for (const item of arr) {
      assert.strictEqual(typeof item, 'string');
      assert.match(item, /^[a-z0-9][a-z0-9_-]*$/i, `tooling.${listKey} entry must be a safe identifier: ${item}`);
    }
  }
});

test('5. engine --json stdout stays <= 8192 bytes and scripts/install-tools.js avoids shell:true, curl|sh, and unsanitized env', () => {
  withTempDirs((makeTmp) => {
    const clean = makeCleanEnv(makeTmp, { PATH: process.env.PATH || '' });
    const engineCalls = [
      ['engine/roi-calc.js', '--roi', '--json'],
      ['engine/roi-calc.js', '--check-diff', '--json'],
      ['engine/roi-calc.js', '--audit-delivery', '--json'],
      ['engine/roi-calc.js', '--triage-inbox', '--json'],
      ['engine/roi-calc.js', '--audit-tiers', '--json'],
      ['engine/datasets.js', '--list', '--json'],
      ['engine/datasets.js', '--status', '--json'],
      ['engine/connectors.js', '--list', '--json'],
    ];

    for (const [scriptRel, ...args] of engineCalls) {
      const res = spawnSync(process.execPath, [path.join(ROOT, scriptRel), ...args], {
        cwd: ROOT,
        env: clean.env,
        encoding: 'utf8',
        shell: false,
        timeout: 15000,
      });
      assert.strictEqual(res.status, 0, `${scriptRel} ${args.join(' ')} failed (${res.status}): ${res.stderr}`);
      const bytes = Buffer.byteLength(res.stdout || '', 'utf8');
      assert.ok(bytes > 0, `${scriptRel} ${args.join(' ')} produced empty stdout`);
      assert.ok(bytes <= MAX_ENGINE_STDOUT_BYTES, `${scriptRel} ${args.join(' ')} stdout ${bytes} > ${MAX_ENGINE_STDOUT_BYTES}`);
      assert.doesNotThrow(() => JSON.parse(res.stdout), `${scriptRel} ${args.join(' ')} emitted invalid JSON`);
    }
  });

  const installerPath = path.join(ROOT, 'scripts', 'install-tools.js');
  const installerSrc = fs.readFileSync(installerPath, 'utf8');
  assert.match(installerSrc, /\bshell\s*:\s*false\b/);
  assert.strictEqual(/\bshell\s*:\s*true\b/.test(installerSrc), false, 'scripts/install-tools.js must never use shell: true');
  assert.strictEqual(/\b(?:exec|execSync|execFileSync)\s*\(/.test(installerSrc), false, 'scripts/install-tools.js must not invoke exec*');
  assert.strictEqual(
    /\b(?:curl|wget)\b[^\n]*\|\s*(?:ba|z|da|k)?sh\b/i.test(installerSrc),
    false,
    'scripts/install-tools.js must never pipe downloads to a shell'
  );

  const installer = require('../scripts/install-tools');
  const dirtyEnv = {
    PATH: '/usr/bin',
    HOME: '/tmp/home',
    NODE_OPTIONS: '--require /tmp/evil.js',
    node_options: '--require /tmp/evil2.js',
    LD_PRELOAD: '/tmp/evil.so',
    LD_LIBRARY_PATH: '/tmp/lib',
    DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    DYLD_LIBRARY_PATH: '/tmp/dyld',
    BASH_ENV: '/tmp/bash.sh',
    ENV: '/tmp/env.sh',
    PROMPT_COMMAND: 'evil',
    GIT_SSH_COMMAND: 'evil-ssh',
    GIT_EXEC_PATH: '/tmp/git',
  };
  const snapshot = { ...dirtyEnv };
  const scrubbed = installer.scrubChildEnv(dirtyEnv);
  assert.deepStrictEqual(dirtyEnv, snapshot, 'scrubChildEnv must not mutate caller env');
  for (const bad of Object.keys(dirtyEnv)) {
    if (bad === 'PATH' || bad === 'HOME') continue;
    assert.strictEqual(Object.prototype.hasOwnProperty.call(scrubbed, bad), false, `${bad} must be scrubbed`);
  }

  let capturedOpts = null;
  installer.executeInstallPlan(
    {
      platform: 'darwin',
      managers: ['brew'],
      items: [{ id: 'jq', category: 'data', installed: false, action: 'install', manager: 'brew', binary: '/opt/homebrew/bin/brew', args: ['install', 'jq'] }],
    },
    {
      dryRun: false,
      env: dirtyEnv,
      spawnFn: (_bin, _args, opts) => {
        capturedOpts = opts;
        return { status: 0, stdout: 'ok', stderr: '' };
      },
    }
  );
  assert.ok(capturedOpts, 'executeInstallPlan should invoke spawnFn for pending install');
  assert.strictEqual(capturedOpts.shell, false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(capturedOpts.env, 'NODE_OPTIONS'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(capturedOpts.env, 'LD_PRELOAD'), false);
});

test('6. headless Chrome/CDP flags require mock-keychain + password-store=basic, and tracked files have zero hardcoded local home paths', () => {
  const headlessToken = '--' + 'headless';
  const cdpToken = '--' + 'remote-debugging-port=9222';
  assert.doesNotThrow(() =>
    assertHeadlessChromeFlagsSafe(`${headlessToken} --use-mock-keychain --password-store=basic`, 'valid-sample')
  );
  assert.throws(() => assertHeadlessChromeFlagsSafe(`${headlessToken} --no-sandbox`, 'missing-both'));
  assert.throws(() => assertHeadlessChromeFlagsSafe(`${cdpToken} --use-mock-keychain`, 'missing-pw-store'));

  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);

  const codeExtRe = /\.(?:js|mjs|cjs|ts|py|sh)$/i;
  for (const rel of tracked) {
    if (!codeExtRe.test(rel) || rel === 'test/context-budget.test.js') continue;
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    assertHeadlessChromeFlagsSafe(fs.readFileSync(abs, 'utf8'), rel);
  }

  const binaryExtRe = /\.(?:png|jpg|jpeg|gif|webp|ico|icns|woff2?|ttf|pdf)$/i;
  const posixHomeRe = new RegExp('/' + '(?:Users|home)/' + '(?!\\.\\.\\.)');
  const winHomeRe = new RegExp('[A-Za-z]:\\\\' + 'Users\\\\' + '(?!\\.\\.\\.)');
  const winHomeDoubleRe = new RegExp('[A-Za-z]:\\\\\\\\' + 'Users\\\\\\\\' + '(?!\\.\\.\\.)');
  const workspaceMarker = 'dev-' + 'shit';

  const allFiles = Array.from(new Set([...tracked, 'test/context-budget.test.js']));
  for (const rel of allFiles) {
    if (binaryExtRe.test(rel)) continue;
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    assert.strictEqual(posixHomeRe.test(text), false, `${rel} must not contain hardcoded local home path`);
    assert.strictEqual(winHomeRe.test(text), false, `${rel} must not contain hardcoded Windows Users path`);
    assert.strictEqual(winHomeDoubleRe.test(text), false, `${rel} must not contain escaped Windows Users path`);
    assert.strictEqual(text.includes(workspaceMarker), false, `${rel} must not contain local workspace path`);
  }
});

test('7. skills/rainmaker/SKILL.md and AGENTS.md enforce <=480B standalone Micro-Spark hook with gate, triggers, format, and toggle', () => {
  const MAX_MICROSPARK_BYTES = 480;
  const MAX_RAINMAKER_SKILL_BYTES = 4096;
  const expectedWhenClause = 'When: feature ideation, pricing/packaging, MVP cutline, prioritization (W1/W2).';
  const expectedHowClause =
    'How: 1 zero-tool check (unit of value; what disappears directly?) -> 1-3 `SPARK_HYPOTHESIS | id=SPK-## | breaks=A#|none | target= | hypothesis= | check=` on gap/test/cut.';
  const requiredTokens = [
    // (a) Gate & zero-bloat skip conditions
    'CREW_MICROSPARK!=off/0/false',
    'CREW_MICROSPARK_STANDALONE!=0/false',
    '$CREW_CONFIG_DIR/microspark.json',
    '0t skip off/trivial/absent',
    // (b) RainMaker standalone triggers (WHEN to use)
    expectedWhenClause,
    'feature ideation',
    'pricing/packaging',
    'MVP cutline',
    'prioritization',
    // (c) SPARK_HYPOTHESIS | format & toggle command (HOW to use)
    'crew-flashmob microspark persona-contract|toggle --persona rainmaker',
    '1 zero-tool check',
    expectedHowClause,
    'SPARK_HYPOTHESIS |',
    'id=SPK-##',
    'breaks=A#|none',
    'target=',
    'hypothesis=',
    'check=',
    // (d) Wave 1 & 2 eligibility
    '(W1/W2)',
  ];

  const sparkLines = {};
  const fileContents = {};

  for (const rel of ['skills/rainmaker/SKILL.md', 'AGENTS.md']) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    fileContents[rel] = content;
    const lines = content.split(/\r?\n/);

    const execIdx = lines.indexOf('## Execution Discipline');
    const graphIdx = lines.findIndex((l) => l.startsWith('- **Graph Nav:**'));
    const sparkIndices = lines.reduce((acc, l, idx) => (l.startsWith('- **Micro-Spark:**') ? [...acc, idx] : acc), []);
    const levelsIdx = lines.indexOf('## Levels, Commits & Releases');

    assert.notStrictEqual(execIdx, -1, `${rel} missing ## Execution Discipline section`);
    assert.notStrictEqual(graphIdx, -1, `${rel} missing Graph Nav bullet`);
    assert.notStrictEqual(levelsIdx, -1, `${rel} missing ## Levels, Commits & Releases section`);
    assert.strictEqual(sparkIndices.length, 1, `${rel} must contain exactly one - **Micro-Spark:** hook`);

    const sparkIdx = sparkIndices[0];
    assert.ok(sparkIdx > execIdx && sparkIdx < levelsIdx, `${rel} Micro-Spark hook must sit inside ## Execution Discipline`);
    assert.strictEqual(sparkIdx, graphIdx + 1, `${rel} Micro-Spark bullet must immediately follow Graph Nav`);

    const sparkLine = lines[sparkIdx];
    sparkLines[rel] = sparkLine;
    const sparkBytes = Buffer.byteLength(`${sparkLine}\n`, 'utf8');
    assert.ok(sparkBytes <= MAX_MICROSPARK_BYTES, `${rel} Micro-Spark hook exceeds ${MAX_MICROSPARK_BYTES} bytes (${sparkBytes})`);

    for (const token of requiredTokens) {
      assert.ok(sparkLine.includes(token), `${rel} Micro-Spark hook missing required token: ${token}`);
    }
    assert.strictEqual(/\bW3\b/.test(sparkLine), false, `${rel} Micro-Spark hook must restrict eligibility to W1/W2 (no W3)`);
  }

  assert.strictEqual(
    sparkLines['skills/rainmaker/SKILL.md'],
    sparkLines['AGENTS.md'],
    'Micro-Spark hook in skills/rainmaker/SKILL.md and AGENTS.md must be byte-for-byte identical'
  );

  // (e) SKILL.md / AGENTS.md byte & line budgets + frontmatter + openai.yaml guardrails
  const skillContent = fileContents['skills/rainmaker/SKILL.md'];
  const skillBytes = Buffer.byteLength(skillContent, 'utf8');
  assert.ok(skillBytes <= MAX_PROMPT_BYTES, `skills/rainmaker/SKILL.md exceeds ${MAX_PROMPT_BYTES} bytes (${skillBytes})`);
  assert.ok(skillBytes <= MAX_RAINMAKER_SKILL_BYTES, `skills/rainmaker/SKILL.md exceeds ${MAX_RAINMAKER_SKILL_BYTES}B solo budget (${skillBytes})`);

  const agentsContent = fileContents['AGENTS.md'];
  const agentsBytes = Buffer.byteLength(agentsContent, 'utf8');
  assert.ok(agentsBytes <= MAX_PROMPT_BYTES, `AGENTS.md exceeds ${MAX_PROMPT_BYTES} bytes (${agentsBytes})`);
  const agentsLines = agentsContent.split(/\r?\n/).length;
  assert.ok(agentsLines <= MAX_AGENTS_MD_LINES, `AGENTS.md exceeds ${MAX_AGENTS_MD_LINES} lines (${agentsLines})`);

  const fmMatch = skillContent.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(fmMatch, 'skills/rainmaker/SKILL.md missing frontmatter');
  assert.match(fmMatch[1], /^disable-model-invocation:\s*true$/m);
  const descMatch = fmMatch[1].match(/^description:\s*"(.*)"$/m);
  assert.ok(descMatch, 'skills/rainmaker/SKILL.md missing quoted description');
  assert.ok(
    Buffer.byteLength(descMatch[1], 'utf8') <= MAX_DESC_BYTES,
    `skills/rainmaker/SKILL.md description exceeds ${MAX_DESC_BYTES} bytes`
  );

  const openaiYaml = fs.readFileSync(path.join(ROOT, 'skills', 'rainmaker', 'agents', 'openai.yaml'), 'utf8');
  assert.match(openaiYaml, /^\s*allow_implicit_invocation:\s*false\b/m);
});
