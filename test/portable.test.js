'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PITCH = 'The smallest scope that delivers measurable user and business value, cuts 80% of speculative ceremony, and holds engineering spend accountable to verified outcomes.';

function p(rel) {
  return path.join(ROOT, rel);
}

function readText(rel) {
  return fs.readFileSync(p(rel), 'utf8');
}

function readJson(rel) {
  return JSON.parse(readText(rel));
}

test('hook file split and host adapter manifests', () => {
  assert.strictEqual(fs.existsSync(p('hooks/hooks.json')), false);
  assert.strictEqual(fs.existsSync(p('hooks/claude-hooks.json')), true);

  const claudePlugin = readJson('.claude-plugin/plugin.json');
  const codexPlugin = readJson('.codex-plugin/plugin.json');
  assert.ok(Array.isArray(claudePlugin.hooks) && claudePlugin.hooks.some((h) => h.includes('hooks/claude-hooks.json')));
  assert.strictEqual('hooks' in codexPlugin, false, '.codex-plugin/plugin.json must not have dead hooks key');

  assert.strictEqual(fs.existsSync(p('skills/plugin.json')), false, 'stray skills/plugin.json must be deleted');
  for (const manifest of ['plugin.json', '.github/plugin/plugin.json']) {
    assert.strictEqual('hooks' in readJson(manifest), false, `${manifest} must not have a hooks key`);
  }

  const pkgVersion = readJson('package.json').version;
  const rootPlugin = readJson('plugin.json');
  assert.strictEqual(rootPlugin.version, pkgVersion);
  assert.strictEqual(rootPlugin.skills, './skills');
  assert.strictEqual(rootPlugin.agents, './agents');

  for (const versionedManifest of [
    'crew-persona.json',
    'gemini-extension.json',
    '.claude-plugin/plugin.json',
    '.codex-plugin/plugin.json',
    '.cursor-plugin/plugin.json',
    '.github/plugin/plugin.json',
  ]) {
    assert.strictEqual(readJson(versionedManifest).version, pkgVersion, `${versionedManifest} version must match package.json`);
  }
  assert.strictEqual(
    readJson('.cursor-plugin/marketplace.json').metadata.version,
    pkgVersion,
    '.cursor-plugin/marketplace.json metadata.version must match package.json'
  );
  const readmeText = readText('README.md');
  assert.ok(readmeText.includes(`version-v${pkgVersion}%20%C2%B7%20AGPL--3.0`), 'README.md version badge URL must match package.json');
  assert.ok(readmeText.includes(`alt="v${pkgVersion} · AGPL-3.0"`), 'README.md version badge alt text must match package.json');
  assert.ok(
    readText('scripts/install-all.js').includes(`return '${pkgVersion}';`),
    'scripts/install-all.js fallback version must match package.json'
  );

  const grokMarketplace = readJson('.grok-plugin/marketplace.json');
  assert.strictEqual(grokMarketplace.plugins[0].source, './');

  const geminiExt = readJson('gemini-extension.json');
  assert.strictEqual(geminiExt.contextFileName, 'AGENTS.md');
});

test('target repository layout matches SPEC.md', () => {
  for (const required of [
    'AGENTS.md',
    'README.md',
    'SPEC.md',
    'CREW_PROTOCOL.md',
    'INSTALL.md',
    'crew-persona.json',
    '.crew/universe-links.json',
    '.crew/sparks.example.yaml',
    'package.json',
    'plugin.json',
    'gemini-extension.json',
    '.claude-plugin/plugin.json',
    '.claude-plugin/marketplace.json',
    '.codex-plugin/plugin.json',
    '.github/copilot-instructions.md',
    '.github/plugin/plugin.json',
    '.grok-plugin/marketplace.json',
    '.opencode/plugins/rainmaker.mjs',
    'pi-extension/index.js',
    'agents/rainmaker.md',
    'skills/rainmaker/SKILL.md',
    'skills/rainmaker/agents/openai.yaml',
    'skills/rainmaker-market/SKILL.md',
    'skills/rainmaker-market/agents/openai.yaml',
    'skills/rainmaker-triage/SKILL.md',
    'skills/rainmaker-triage/agents/openai.yaml',
    'skills/rainmaker-spec/SKILL.md',
    'skills/rainmaker-spec/agents/openai.yaml',
    'skills/rainmaker-roi/SKILL.md',
    'skills/rainmaker-roi/agents/openai.yaml',
    'skills/rainmaker-memory/SKILL.md',
    'skills/rainmaker-memory/agents/openai.yaml',
    'hooks/claude-hooks.json',
    'hooks/ensemble.js',
    'hooks/lib.js',
    'hooks/ledger.js',
    'hooks/memory.js',
    'hooks/guard.js',
    'hooks/prompt.js',
    'hooks/session-start.js',
    'hooks/subagent-start.js',
    'templates/sparks.rainmaker.yaml',
    'scripts/install-all.js',
    'test/memory.test.js',
    'favicon.ico',
    'assets/favicon.ico',
    'assets/hero.png',
    'assets/hero-dark.png',
    'assets/logo.png',
    'assets/logo-dark.png',
    'assets/valentina.png',
    'assets/valentina-dark.png',
    'assets/valentino.png',
    'assets/valentino-dark.png',
    'assets/badge.svg',
    'assets/badge.png',
    'assets/badge-dark.svg',
    'assets/badge-dark.png',
    'assets/badge-valentino.svg',
    'assets/badge-valentino.png',
    'assets/badge-valentino-dark.svg',
    'assets/badge-valentino-dark.png',
    'assets/badge-valentina.svg',
    'assets/badge-valentina.png',
    'assets/badge-valentina-dark.svg',
    'assets/badge-valentina-dark.png',
    'assets/seal.svg',
    'assets/seal.png',
    'assets/seal-dark.svg',
    'assets/seal-dark.png',
    'assets/seal-light.svg',
    'assets/seal-light.png',
    'assets/seal-valentino.svg',
    'assets/seal-valentino.png',
    'assets/seal-valentino-dark.svg',
    'assets/seal-valentino-dark.png',
    'assets/seal-valentino-light.svg',
    'assets/seal-valentino-light.png',
    'assets/seal-valentina.svg',
    'assets/seal-valentina.png',
    'assets/seal-valentina-dark.svg',
    'assets/seal-valentina-dark.png',
    'assets/seal-valentina-light.svg',
    'assets/seal-valentina-light.png',
    'assets/icons/apple-touch-icon.png',
    'assets/icons/favicon-16x16.png',
    'assets/icons/favicon-32x32.png',
    'assets/icons/favicon-48x48.png',
    'assets/icons/icon-192.png',
    'assets/icons/icon-512.png',
    'assets/icons/icon-1024.png',
    'assets/icons/rainmaker.icns',
    'assets/icons/valentino-icon-512.png',
    'assets/icons/valentino-favicon.ico',
    'assets/icons/valentina-icon-512.png',
    'assets/icons/valentina-favicon.ico',
  ]) {
    assert.strictEqual(fs.existsSync(p(required)), true, `${required} must exist`);
  }
});

test('core ruleset parity, line limits, required sentences, and forbidden terms', () => {
  const skillRaw = readText('skills/rainmaker/SKILL.md');
  const skillBody = skillRaw.replace(/^---[\s\S]*?---\s*/, '');
  const agents = readText('AGENTS.md');

  assert.ok(skillBody.trimEnd().split('\n').length <= 110, 'skill body after frontmatter must be <= 110 lines');
  assert.ok(agents.trimEnd().split('\n').length <= 110, 'AGENTS.md must be <= 110 lines');
  assert.strictEqual(skillBody.trim(), agents.trim(), 'skills/rainmaker/SKILL.md body after frontmatter and AGENTS.md must be identical');

  const verbatim = [
    'You are **Value Val** (**Value-Based Valentino** or **Value-Based Valentina**)',
    'End every reply with the value targeted, the scope cut, and the acceptance proof.',
    'A task that fixes an active trust-boundary breach or data-loss bug (`Safe` gate failure) bypasses ROI debate and is promoted immediately to `P0 Must Fix`.',
    'You are the **sole writer and gatekeeper** of `.rainmaker.json`.',
    'DECISIONS.md',
    'INV-LLM-07',
    'Grounded Candor (Anti-Sycophancy)',
    'No filler praise',
    'Evidence-only praise',
    'Gates before agreement',
  ];

  for (const line of verbatim) {
    assert.ok(skillRaw.includes(line), `skills/rainmaker/SKILL.md missing: ${line}`);
    assert.ok(agents.includes(line), `AGENTS.md missing: ${line}`);
  }

  for (const skillName of [
    'rainmaker',
    'rainmaker-market',
    'rainmaker-triage',
    'rainmaker-spec',
    'rainmaker-roi',
    'rainmaker-memory',
  ]) {
    const skText = readText(`skills/${skillName}/SKILL.md`);
    const m = skText.match(/^description:\s*"(.*)"/m);
    assert.ok(m, `skills/${skillName}/SKILL.md missing quoted description`);
    assert.ok(Buffer.byteLength(m[1], 'utf8') <= 140, `skills/${skillName}/SKILL.md description must be <= 140 UTF-8 bytes`);
    const openaiYaml = readText(`skills/${skillName}/agents/openai.yaml`);
    assert.match(
      openaiYaml,
      /^\s*allow_implicit_invocation:\s*false\b/m,
      `skills/${skillName}/agents/openai.yaml must set allow_implicit_invocation: false`
    );
  }

  const commitReleaseNeedles = [
    'Crew: RainMaker <https://thecrewis.here/rainmaker>',
    'CREW_GIT_TRAILERS=0',
    '"gitTrailers": false',
    'bulleted body',
    '--notes',
    '--generate-notes',
    "What's Changed",
    'Full Changelog',
  ];
  for (const policyFile of [
    'AGENTS.md',
    'skills/rainmaker/SKILL.md',
    'agents/rainmaker.md',
    'rules/rainmaker.mdc',
    '.github/copilot-instructions.md',
    'CREW_PROTOCOL.md',
  ]) {
    const policyText = readText(policyFile);
    for (const needle of commitReleaseNeedles) {
      assert.ok(policyText.includes(needle), `${policyFile} missing commit/release policy requirement: ${needle}`);
    }
  }

  const specDoc = readText('skills/rainmaker-spec/SKILL.md');
  for (const needle of ['DECISIONS.md', 'INV-LLM-07', '0 VV', 'PropellerHead', '20 min', '3` review rounds']) {
    assert.ok(specDoc.includes(needle), `skills/rainmaker-spec/SKILL.md missing: ${needle}`);
  }
  const roiDoc = readText('skills/rainmaker-roi/SKILL.md');
  for (const needle of ['DECISIONS.md', 'INV-LLM-07', '0 VV', 'PropellerHead', 'Local Control Plane', 'leadSpec', 'opsChecksAndTriage', 'VV/$']) {
    assert.ok(roiDoc.includes(needle), `skills/rainmaker-roi/SKILL.md missing: ${needle}`);
  }

  const forbidden = [
    'CLAUDE_PLUGIN_ROOT',
    'hookSpecificOutput',
  ];

  for (const file of [
    'skills/rainmaker/SKILL.md',
    'AGENTS.md',
    'skills/rainmaker-market/SKILL.md',
    'skills/rainmaker-triage/SKILL.md',
    'skills/rainmaker-spec/SKILL.md',
    'skills/rainmaker-roi/SKILL.md',
    'skills/rainmaker-memory/SKILL.md',
  ]) {
    const content = readText(file);
    for (const term of forbidden) {
      assert.ok(!content.includes(term), `${file} must not contain "${term}"`);
    }
  }
});

test('shared description pitch across manifests, README, and zero local paths', () => {
  assert.strictEqual(readJson('package.json').description, PITCH);
  assert.strictEqual(readJson('.claude-plugin/plugin.json').description, PITCH);
  const claudeMarketplace = readJson('.claude-plugin/marketplace.json');
  assert.strictEqual(claudeMarketplace.description, PITCH);
  assert.strictEqual(claudeMarketplace.plugins[0].description, PITCH);
  assert.strictEqual(readJson('.codex-plugin/plugin.json').description, PITCH);
  assert.strictEqual(readJson('.github/plugin/plugin.json').description, PITCH);
  assert.strictEqual(readJson('plugin.json').description, PITCH);
  assert.strictEqual(readJson('gemini-extension.json').description, PITCH);
  assert.strictEqual(readJson('.grok-plugin/marketplace.json').plugins[0].description, PITCH);

  const readme = readText('README.md');
  for (const s of [
    PITCH,
    'claude plugin marketplace add openasocket/RainMaker',
    'claude plugin install rainmaker@rainmaker',
    'codex plugin marketplace add openasocket/RainMaker',
    'codex plugin add rainmaker@rainmaker',
    'copilot plugin marketplace add openasocket/RainMaker',
    'copilot plugin install rainmaker@rainmaker',
    'grok plugin install openasocket/RainMaker --trust',
    'agy plugin install https://github.com/openasocket/RainMaker',
    'gemini extensions install https://github.com/openasocket/RainMaker',
    'scripts/install-all.js',
  ]) {
    assert.ok(readme.includes(s), `README.md missing: ${s}`);
  }

  const localUserRe = new RegExp('/' + '(?:Users|home)/' + '(?!\\.\\.\\.)');
  for (const doc of [
    'AGENTS.md',
    'README.md',
    'SPEC.md',
    'CREW_PROTOCOL.md',
    'INSTALL.md',
    'agents/rainmaker.md',
    'skills/rainmaker/SKILL.md',
    'skills/rainmaker-market/SKILL.md',
    'skills/rainmaker-triage/SKILL.md',
    'skills/rainmaker-spec/SKILL.md',
    'skills/rainmaker-roi/SKILL.md',
    'skills/rainmaker-memory/SKILL.md',
    '.crew/universe-links.json',
    '.crew/sparks.example.yaml',
    'templates/sparks.rainmaker.yaml',
    'crew-persona.json',
    '.rainmaker.json',
    'package.json',
    'plugin.json',
    'gemini-extension.json',
    '.claude-plugin/plugin.json',
    '.claude-plugin/marketplace.json',
    '.codex-plugin/plugin.json',
    '.github/copilot-instructions.md',
    '.github/plugin/plugin.json',
    '.grok-plugin/marketplace.json',
  ]) {
    const text = readText(doc);
    assert.ok(!localUserRe.test(text), `${doc} must not contain local home directory paths`);
    assert.ok(!text.includes('dev-' + 'shit'), `${doc} must not contain local workspace paths`);
  }
});

test('.crew/universe-links.json schema and zero local paths, secrets, or static UUIDs', () => {
  const { SENSITIVE_TEXT } = require('../hooks/ledger');
  const { findSecret } = require('../hooks/guard');

  assert.strictEqual(fs.existsSync(p('.crew/universe-links.json')), true, '.crew/universe-links.json must exist');
  const raw = readText('.crew/universe-links.json');
  const links = JSON.parse(raw);

  assert.strictEqual(links.schemaVersion, 1);
  assert.strictEqual(links.projectSlug, 'rainmaker');
  assert.strictEqual(links.teamGroup, 'THE CREW');
  assert.strictEqual(links.role, 'build-product-pm');
  assert.strictEqual(links.canonicalAgentName, 'Rainmaker-Antigravity');
  assert.strictEqual(links.harness, 'antigravity');
  assert.deepStrictEqual(links.upstreamDeps, ['crew-app', 'headhoncho']);
  assert.deepStrictEqual(links.downstreamSubscribers, [
    'crew-app',
    'propellerhead',
    'neckbeard',
    'hipster',
    'edgelord',
    'infrasmith',
    'storyteller',
    'cloutchaser',
    'userchamp',
    'redline',
    'measureup',
    'dealmaker',
  ]);
  assert.deepStrictEqual(links.canonContracts, [
    'crew-wire-protocol-v2',
    '3-tier-memory-v1',
    'crew-spark-v1',
    'vv-attribution-model',
    'brand-typography-didot',
  ]);

  SENSITIVE_TEXT.lastIndex = 0;
  assert.strictEqual(SENSITIVE_TEXT.test(raw), false, '.crew/universe-links.json must not match SENSITIVE_TEXT (URLs, IPs, emails, local paths, tokens)');
  SENSITIVE_TEXT.lastIndex = 0;
  assert.strictEqual(findSecret(raw, 'paranoid'), null, '.crew/universe-links.json must not contain secrets');
  assert.strictEqual(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(raw), false, '.crew/universe-links.json must not contain static UUIDs');
});

test('crew-persona.json matches §4.5 locked canon and .crew/sparks.example.yaml is clean', () => {
  const { findSensitiveIssue } = require('../hooks/ledger');
  const { findSecret } = require('../hooks/guard');
  const pkg = readJson('package.json');

  assert.strictEqual(fs.existsSync(p('crew-persona.json')), true, 'crew-persona.json must exist at repo root');
  const rawPersona = readText('crew-persona.json');
  const persona = JSON.parse(rawPersona);

  const actualSkills = fs
    .readdirSync(p('skills'), { withFileTypes: true })
    .filter((ent) => ent.isDirectory() && fs.existsSync(p(`skills/${ent.name}/SKILL.md`)))
    .map((ent) => ent.name)
    .sort();

  assert.strictEqual(persona.schemaVersion, 1);
  assert.strictEqual(persona.id, 'rainmaker');
  assert.strictEqual(persona.handle, 'RainMaker');
  assert.strictEqual(persona.version, pkg.version);
  assert.strictEqual(persona.kind, 'universal');
  assert.strictEqual(persona.squad, 'build');
  assert.strictEqual(persona.pipelinePriority, 20);
  assert.strictEqual(persona.storeFile, '.rainmaker.json');
  assert.strictEqual(persona.wireEnvelope, '[RAINMAKER-TASK]');
  assert.deepStrictEqual(persona.alterEgos, [
    { id: 'valentino', name: 'Value Valentino' },
    { id: 'valentina', name: 'Value Valentina' },
  ]);
  assert.strictEqual(persona.themePosture, 'dual-adaptive');
  assert.deepStrictEqual(persona.gates, ['Valuable', 'Cut-to-Bone', 'Measured']);
  assert.strictEqual(
    persona.pushbackDomain,
    'Speculative scope bloat, unmeasured features, missing ValueScore/cutline justification'
  );
  assert.deepStrictEqual([...persona.skills].sort(), actualSkills);
  assert.strictEqual(persona.memoryNamespace, 'memory/agents/rainmaker');
  assert.strictEqual(persona.enclaveAware, true);
  assert.strictEqual(persona.installerScript, 'scripts/install-all.js');
  assert.deepStrictEqual(persona.installerTargets, {
    schemaVersion: 1,
    flag: '--harness',
    format: 'csv',
    harnesses: ['claude', 'codex', 'copilot', 'grok', 'antigravity', 'gemini', 'pi', 'opencode', 'cursor'],
  });

  assert.strictEqual(findSensitiveIssue(rawPersona), null, 'crew-persona.json must contain zero sensitive data');
  assert.strictEqual(findSecret(rawPersona, 'paranoid'), null, 'crew-persona.json must contain zero secrets');
  assert.strictEqual(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(rawPersona), false);

  assert.strictEqual(fs.existsSync(p('.crew/sparks.example.yaml')), true, '.crew/sparks.example.yaml must exist');
  const sparksRaw = readText('.crew/sparks.example.yaml');
  assert.match(sparksRaw, /^schema_version:\s*1/m);
  assert.match(sparksRaw, /^engine:\s*crew-spark/m);
  assert.match(sparksRaw, /^persona:\s*rainmaker/m);
  assert.ok(sparksRaw.includes('{{SPARK_'), '.crew/sparks.example.yaml must use canonical {{SPARK_*}} tokens');
  assert.ok(sparksRaw.includes('INV-15'), '.crew/sparks.example.yaml must enforce INV-15 circuit breaker');
  const forbiddenBrandRe = new RegExp('Crew' + '\\s+' + 'Cue', 'i');
  assert.ok(!forbiddenBrandRe.test(sparksRaw), '.crew/sparks.example.yaml must never use retired automation branding');
  assert.strictEqual(findSensitiveIssue(sparksRaw), null, '.crew/sparks.example.yaml must contain zero sensitive data');
  assert.strictEqual(findSecret(sparksRaw, 'paranoid'), null, '.crew/sparks.example.yaml must contain zero secrets');
  assert.strictEqual(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(sparksRaw), false);

  assert.strictEqual(fs.existsSync(p('templates/sparks.rainmaker.yaml')), true, 'templates/sparks.rainmaker.yaml must exist');
  const tplRaw = readText('templates/sparks.rainmaker.yaml');
  assert.match(tplRaw, /^schema_version:\s*1/m);
  assert.match(tplRaw, /^engine:\s*crew-spark/m);
  assert.match(tplRaw, /^persona:\s*rainmaker/m);
  assert.ok(tplRaw.includes('{{SPARK_'), 'templates/sparks.rainmaker.yaml must use canonical {{SPARK_*}} variables');
  assert.ok(tplRaw.includes('<untrusted_event_data'), 'templates/sparks.rainmaker.yaml must include <untrusted_event_data> framing');
  assert.ok(tplRaw.includes('.maestro/cue.yaml'), 'templates/sparks.rainmaker.yaml must document optional .maestro/cue.yaml migration fallback');
  assert.ok(!forbiddenBrandRe.test(tplRaw), 'templates/sparks.rainmaker.yaml must never use retired automation branding');
  assert.strictEqual(findSensitiveIssue(tplRaw), null, 'templates/sparks.rainmaker.yaml must contain zero sensitive data');
  assert.strictEqual(findSecret(tplRaw, 'paranoid'), null, 'templates/sparks.rainmaker.yaml must contain zero secrets');
  assert.strictEqual(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(tplRaw), false);
});

test('zero retired automation branding anywhere in tracked files', () => {
  const forbiddenBrandRe = new RegExp('Crew' + '\\s+' + 'Cue', 'i');
  const binaryExtRe = /\.(?:png|jpg|jpeg|gif|webp|ico|icns|woff2?|ttf|pdf)$/i;
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);
  assert.ok(tracked.length > 20, 'git ls-files must return tracked repository files');

  const filesToScan = [...new Set([...tracked, 'INSTALL.md'])];
  for (const rel of filesToScan) {
    if (binaryExtRe.test(rel)) continue;
    const abs = p(rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    assert.strictEqual(
      forbiddenBrandRe.test(text),
      false,
      `${rel} must not contain retired two-word automation branding (use Crew Spark)`
    );
  }
});

test('Value Valentino is the default persona and default hero/logo/badge/seal/icon identity', () => {
  const { DEFAULT_PERSONA, PERSONAS } = require('../hooks/lib');
  assert.strictEqual(DEFAULT_PERSONA, 'valentino');
  assert.deepStrictEqual(PERSONAS, ['valentino', 'valentina']);
  assert.strictEqual(readJson('.rainmaker.json').persona, 'valentino');

  const bytesEqual = (a, b) => fs.readFileSync(p(a)).equals(fs.readFileSync(p(b)));

  assert.ok(bytesEqual('assets/logo.png', 'assets/valentino.png'), 'assets/logo.png must match assets/valentino.png');
  assert.ok(bytesEqual('assets/hero.png', 'assets/valentino.png'), 'assets/hero.png must match assets/valentino.png');
  assert.ok(bytesEqual('assets/logo-dark.png', 'assets/valentino-dark.png'), 'assets/logo-dark.png must match assets/valentino-dark.png');
  assert.ok(bytesEqual('assets/hero-dark.png', 'assets/valentino-dark.png'), 'assets/hero-dark.png must match assets/valentino-dark.png');

  assert.ok(bytesEqual('assets/badge.png', 'assets/badge-valentino.png'), 'assets/badge.png must match assets/badge-valentino.png');
  assert.ok(bytesEqual('assets/badge-dark.png', 'assets/badge-valentino-dark.png'), 'assets/badge-dark.png must match assets/badge-valentino-dark.png');
  assert.strictEqual(bytesEqual('assets/badge.png', 'assets/badge-valentina.png'), false, 'default badge.png must differ from alter-ego badge-valentina.png');

  assert.ok(bytesEqual('assets/seal.png', 'assets/seal-valentino.png'), 'assets/seal.png must match assets/seal-valentino.png');
  assert.ok(bytesEqual('assets/seal.png', 'assets/seal-dark.png'), 'assets/seal.png must match assets/seal-dark.png (dark-identity default)');
  assert.ok(bytesEqual('assets/seal-dark.png', 'assets/seal-valentino-dark.png'), 'assets/seal-dark.png must match assets/seal-valentino-dark.png');
  assert.ok(bytesEqual('assets/seal-light.png', 'assets/seal-valentino-light.png'), 'assets/seal-light.png must match assets/seal-valentino-light.png');
  assert.ok(bytesEqual('assets/seal-valentina.png', 'assets/seal-valentina-dark.png'), 'assets/seal-valentina.png must match assets/seal-valentina-dark.png (dark-identity default)');
  assert.strictEqual(bytesEqual('assets/seal-dark.png', 'assets/seal-light.png'), false, 'dark and light Valentino seals must differ');
  assert.strictEqual(bytesEqual('assets/seal-valentina-dark.png', 'assets/seal-valentina-light.png'), false, 'dark and light Valentina seals must differ');
  assert.strictEqual(bytesEqual('assets/seal.png', 'assets/seal-valentina.png'), false, 'default seal.png must differ from alter-ego seal-valentina.png');
  assert.strictEqual(bytesEqual('assets/seal-light.png', 'assets/seal-valentina-light.png'), false, 'seal-light.png must differ from alter-ego seal-valentina-light.png');

  assert.ok(bytesEqual('assets/seal.svg', 'assets/seal-dark.svg'), 'assets/seal.svg must match assets/seal-dark.svg (dark-identity default)');
  assert.ok(bytesEqual('assets/seal.svg', 'assets/seal-valentino.svg'), 'assets/seal.svg must match assets/seal-valentino.svg');
  assert.ok(bytesEqual('assets/seal-dark.svg', 'assets/seal-valentino-dark.svg'), 'assets/seal-dark.svg must match assets/seal-valentino-dark.svg');
  assert.ok(bytesEqual('assets/seal-light.svg', 'assets/seal-valentino-light.svg'), 'assets/seal-light.svg must match assets/seal-valentino-light.svg');
  assert.ok(bytesEqual('assets/seal-valentina.svg', 'assets/seal-valentina-dark.svg'), 'assets/seal-valentina.svg must match assets/seal-valentina-dark.svg');

  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const base of [
    'seal',
    'seal-dark',
    'seal-light',
    'seal-valentino',
    'seal-valentino-dark',
    'seal-valentino-light',
    'seal-valentina',
    'seal-valentina-dark',
    'seal-valentina-light',
  ]) {
    const pngBuf = fs.readFileSync(p(`assets/${base}.png`));
    assert.ok(pngBuf.length > 24 && pngBuf.subarray(0, 8).equals(PNG_SIG), `assets/${base}.png must be a valid PNG`);
    assert.strictEqual(pngBuf.readUInt32BE(16), 512, `assets/${base}.png width must be 512`);
    assert.strictEqual(pngBuf.readUInt32BE(20), 512, `assets/${base}.png height must be 512`);
    assert.strictEqual(pngBuf[25], 6, `assets/${base}.png must be RGBA (color type 6)`);

    const svgText = readText(`assets/${base}.svg`);
    assert.ok(svgText.includes('width="512" height="512"'), `assets/${base}.svg must have width="512" height="512"`);
    assert.ok(svgText.includes('viewBox="0 0 512 512"'), `assets/${base}.svg must have viewBox="0 0 512 512"`);
    assert.ok(
      svgText.includes(`href="data:image/png;base64,${pngBuf.toString('base64')}"`),
      `assets/${base}.svg must embed exact paired PNG for visual parity`
    );
  }

  assert.ok(bytesEqual('favicon.ico', 'assets/favicon.ico'), 'favicon.ico must match assets/favicon.ico');
  assert.ok(bytesEqual('favicon.ico', 'assets/icons/valentino-favicon.ico'), 'favicon.ico must match assets/icons/valentino-favicon.ico');
  assert.strictEqual(bytesEqual('favicon.ico', 'assets/icons/valentina-favicon.ico'), false, 'default favicon.ico must differ from alter-ego valentina-favicon.ico');
});

test('CrewFlashMob v0.8.8 fleet turn-cap alignment and zero soft tool-call caps', () => {
  const CREWFLASHMOB_HARD_MAX = 500;
  const CREWFLASHMOB_VERIFIER_FLOOR = 350;

  const listRelFiles = (dirRel, ext) => {
    const dirAbs = p(dirRel);
    if (!fs.existsSync(dirAbs)) return [];
    const out = [];
    for (const ent of fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.posix.join(dirRel, ent.name);
      if (ent.isDirectory()) {
        out.push(...listRelFiles(rel, ext));
      } else if (ent.isFile() && (!ext || ent.name.endsWith(ext))) {
        out.push(rel);
      }
    }
    return out;
  };

  const agentFiles = listRelFiles('agents', '.md');
  assert.ok(agentFiles.includes('agents/rainmaker.md'), 'agents/rainmaker.md must exist');

  for (const rel of agentFiles) {
    const raw = readText(rel);
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fmMatch, `${rel} must have YAML frontmatter`);
    const fm = fmMatch[1];
    const turnsMatch = fm.match(/^max_?turns:\s*(\d+)\s*$/im);
    assert.ok(turnsMatch, `${rel} frontmatter must declare an integer maxTurns/max_turns`);
    const maxTurns = Number.parseInt(turnsMatch[1], 10);
    assert.ok(Number.isInteger(maxTurns) && maxTurns > 0, `${rel} maxTurns must be a positive integer`);

    const isVerifier = /(?:auditor|verifier|reviewer|checker)\.md$/i.test(path.basename(rel));
    const requiredFloor = isVerifier ? CREWFLASHMOB_VERIFIER_FLOOR : CREWFLASHMOB_HARD_MAX;
    assert.ok(
      maxTurns >= requiredFloor,
      `${rel} maxTurns (${maxTurns}) must be >= CrewFlashMob floor (${requiredFloor})`
    );
  }

  const skillFiles = listRelFiles('skills', '.md').filter((rel) => path.basename(rel) === 'SKILL.md');
  const ruleFiles = listRelFiles('rules', '.mdc');
  const jsFiles = [
    ...listRelFiles('hooks', '.js'),
    ...listRelFiles('engine', '.js'),
    ...listRelFiles('scripts', '.js'),
  ];

  const turnCapScanFiles = [
    ...agentFiles,
    ...skillFiles,
    ...ruleFiles,
    'AGENTS.md',
    'README.md',
    'SPEC.md',
    ...jsFiles,
  ];
  const turnCapLiteralRe = /\bmax_?turns\s*[:=]\s*(\d+)\b/gi;
  for (const rel of turnCapScanFiles) {
    const text = readText(rel);
    for (const match of text.matchAll(turnCapLiteralRe)) {
      const value = Number.parseInt(match[1], 10);
      assert.ok(
        value >= CREWFLASHMOB_VERIFIER_FLOOR,
        `${rel} contains low turn cap "${match[0]}" (< ${CREWFLASHMOB_VERIFIER_FLOOR})`
      );
    }
  }

  const softToolCallRe1 = /\b(?:at most|no more than|maximum of|max|limited to|limit to|capped at|cap at)\s+\d+\s+tool[\s-]?calls?\b/i;
  const softToolCallRe2 = /\b\d+\s+tool[\s-]?calls?\s+(?:max|limit|cap)\b/i;
  for (const rel of [...agentFiles, ...skillFiles, ...ruleFiles, 'AGENTS.md']) {
    const text = readText(rel);
    assert.strictEqual(
      softToolCallRe1.test(text) || softToolCallRe2.test(text),
      false,
      `${rel} must not contain soft tool-call caps`
    );
  }
});
