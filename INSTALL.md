# Installing RainMaker

## Prerequisites

- **Node.js `>= 18`** (zero external npm runtime dependencies)
- Optional: **Git** (used only when `--pull` is explicitly passed or when recording the latest commit SHA for plugin metadata)

## Quick Install & Sync

Run the cross-platform auto-discovery installer from a local clone (since `package.json` sets `"private": true`, `npx rainmaker-sync` works from a local clone or after `npm link`):

```bash
node scripts/install-all.js
# or
npm run sync
# or from a local clone / after npm link
npx rainmaker-sync
```

Preview detected harnesses and planned actions without writing files:

```bash
node scripts/install-all.js --dry-run
```

The installer writes atomic, regular file copies (`0o600` config/registry writes via `writeAtomicNoFollow` and `copyTreeNoFollow`) with **zero symlinks**—existing or ancestor symlinks fail closed—and executes external harness CLIs with unconditional `shell: false`.

## CLI Options (`scripts/install-all.js`)

| Option | Description |
|---|---|
| `--dry-run` | Plan actions without writing files or modifying configs |
| `--harness <id[,id...]>` | Sync only selected harness(es); repeatable or CSV (alias: `--harnesses`) |
| `--pull` | Opt-in git pull: fast-forwards a clean `main` branch from `origin` before syncing |
| `--no-pull` | Explicitly skip git pull before syncing (pull is opt-in and skipped by default) |
| `--no-hooks` | Sync plugin files without enabling eager hooks (also `CREW_MANAGED_INSTALL=1`) |
| `--antigravity-mode=<skills\|agents>` | Set Antigravity delegation mode (default: `skills`; aliases: `skills\|skill\|1x\|off\|disabled\|false\|0` vs. `agents\|agent\|custom\|4x\|on\|enabled\|true\|1`) |
| `--antigravity-skills` | Shortcut for `--antigravity-mode=skills` (`1x` quota default) |
| `--antigravity-agents` | Shortcut for `--antigravity-mode=agents` (`4x` custom agents rollback) |
| `--sloptimize[=auto\|enabled\|disabled]` | Configure SlopTimize (`st`) tooling policy (default: `auto`; `--no-sloptimize` sets `disabled`) |
| `--graph-nav[=auto\|enabled\|disabled]` | Configure `crew-graph` navigation policy (default: `auto`; `--no-graph-nav` sets `disabled`) |
| `--json` | Emit a machine-readable JSON sync report |
| `-h, --help` | Show CLI usage and option help |

Tooling preferences are persisted under `$XDG_CONFIG_HOME/rainmaker/config.json` (default `~/.config/rainmaker/config.json`).

## Supported Harnesses & Crew Registry

| Target ID | Harness / Registry | Install / Sync Location & Behavior |
|---|---|---|
| `claude` | Claude Code | Updates marketplace & plugin (`claude plugin ...`), syncs `$CLAUDE_CONFIG_DIR/plugins/marketplaces/rainmaker/` and `$CLAUDE_CONFIG_DIR/plugins/cache/rainmaker/rainmaker/<version>/` (or discovers `~/.claude` + all valid `~/.claude-*` profiles when `CLAUDE_CONFIG_DIR` is unset), prunes older caches, updates `known_marketplaces.json`, `installed_plugins.json`, and `settings.json`, and links `@~/.claude/CLAUDE.md` on secondary profiles without duplicating managed blocks |
| `codex` | OpenAI Codex | Migrates legacy `features.multi_agent` config via `scripts/codex-config.js`, updates Codex plugin (`codex plugin ...`), syncs `$CODEX_HOME/plugins/cache/rainmaker/rainmaker/<version>/` (default `~/.codex/...`), prunes old caches, and updates `config.toml` |
| `copilot` | GitHub Copilot CLI | Adds marketplace and installs/updates `rainmaker@rainmaker` via `copilot plugin` CLI (CLI-only) |
| `grok` | Grok CLI | Installs via `grok plugin install ... --trust`, merges `[plugins].enabled` in `~/.grok/config.toml`, syncs `~/.grok/installed-plugins/` and `registry.json` |
| `antigravity` | Antigravity CLI | Runs `agy plugin install`; when `~/.gemini/config/plugins` (or `rainmaker/`) exists, syncs `~/.gemini/config/plugins/rainmaker/`, applies `1x` skills-first mode (or `4x` agents mode), and updates `~/.gemini/GEMINI.md` |
| `gemini` | Gemini CLI | When `~/.gemini` exists, copies the full extension bundle (`SYNC_ITEMS`, including `gemini-extension.json`, `AGENTS.md`, and `skills/`) into `~/.gemini/extensions/rainmaker/` |
| `pi` | Pi / Oh My Pi | Registers `pi-extension/index.js` via `pi install` / `omp install` against the local package |
| `opencode` | OpenCode / Kilo Code | Copies `.opencode/plugins/rainmaker.mjs` into `~/.config/opencode/plugins/rainmaker.mjs` |
| `cursor` | Cursor | Syncs plugin bundle to `$CURSOR_CONFIG_DIR/plugins/rainmaker/` (default `~/.cursor`, overridden by `$CURSOR_CONFIG_DIR`), skills to `skills/`, agents to `agents/`, rules to `rules/`, and idempotently merges hooks into `hooks.json` |
| — | **Crew Registry** | Registers persona descriptor at `$CREW_CONFIG_DIR/registry/personas/rainmaker.json` (stripping `installerTargets` from the drop-in copy) and appends an install event to `$CREW_CONFIG_DIR/registry/presence.jsonl` (default `~/.config/crew/registry/`) |

## Plugin-Scoped Skills & Antigravity `1x` Mode

- **Plugin-scoped skills (no duplicate standalone mirroring):** On **Claude Code**, **Codex**, **Grok CLI**, and **Antigravity CLI**, skills live inside each harness's plugin bundle rather than being duplicated into standalone global skill directories. On **Cursor**, the installer syncs the plugin bundle and also mirrors skill directories into `~/.cursor/skills/` (or `$CURSOR_CONFIG_DIR/skills/`) so Cursor discovers them directly.
- **Antigravity `1x` skills-first mode (default):** To avoid Antigravity CLI's `4x` custom-agent quota billing multiplier, the default `--antigravity-mode=skills` (`--antigravity-skills`) moves `agents/` to `agents.disabled/` inside `~/.gemini/config/plugins/rainmaker/`, strips dangling `"agents"` entries from installed `plugin.json` and `.cursor-plugin/plugin.json`, and writes the fenced `1x` skills-first rule block into `~/.gemini/GEMINI.md`. Mode aliases accepted by `--antigravity-mode` / `CREW_ANTIGRAVITY_MODE`: `skills|skill|1x|off|disabled|false|0` vs. `agents|agent|custom|4x|on|enabled|true|1`. Pass `--antigravity-mode=agents` (or `--antigravity-agents`, or set `CREW_ANTIGRAVITY_MODE=agents`) at any time to restore `agents/` cleanly.

## Environment Variables

| Variable | Scope | Effect |
|---|---|---|
| `CLAUDE_CONFIG_DIR` | Installer & hooks | Targets a single Claude profile root instead of auto-discovering `~/.claude` + `~/.claude-*` siblings; hooks check `CLAUDE_CONFIG_DIR` first with safe read-only fallback to `~/.claude` |
| `CREW_CLAUDE_NO_IMPORT` | Installer (`scripts/install-all.js`) | When `1`, opts secondary Claude profiles (`CLAUDE_CONFIG_DIR != ~/.claude`) out of `@~/.claude/CLAUDE.md` auto-linking |
| `CREW_MANAGED_INSTALL` | Installer (`scripts/install-all.js`) | When `1`, behaves like `--no-hooks` (caches plugins without enabling eager per-persona hooks) |
| `CODEX_HOME` | Installer & hooks | Overrides default `~/.codex` root for plugin cache, `config.toml`, and peer detection |
| `CURSOR_CONFIG_DIR` | Installer & hooks | Overrides default `~/.cursor` root for plugin, skills, agents, rules, `hooks.json`, and peer detection |
| `CREW_CONFIG_DIR` | Installer & hooks | Overrides default `~/.config/crew` root for Crew Registry, session state, and 3-tier memory |
| `XDG_CONFIG_HOME` | Installer & hooks | Overrides default `~/.config` base for `rainmaker/config.json`, `rainmaker/telemetry/`, and OpenCode peer detection |
| `CREW_ANTIGRAVITY_MODE` | Installer (`scripts/antigravity-mode.js`) | Sets default Antigravity mode (`skills` / `1x` vs. `agents` / `4x`) when `--antigravity-mode` is not passed |
| `CREW_SLOPTIMIZE_MODE` | Installer & hooks | Overrides SlopTimize (`st`) tooling policy (`auto`, `enabled`, `disabled`) |
| `CREW_GRAPH_NAVIGATION_MODE` | Installer & hooks | Overrides `crew-graph` navigation policy (`auto`, `enabled`, `disabled`) |
| `ST_DISABLED` | Installer & hooks | When `1`, forces SlopTimize (`st`) off with zero `st` prefixing |
| `COPILOT_HOME` | Hooks (`hooks/ensemble.js`) | Overrides default `~/.copilot` root for Crew peer detection (Copilot installation itself is `copilot` CLI-only) |

## On-Demand Engines & Optional Local CLI Tools (`scripts/install-tools.js`)

- **On-demand engines (`engine/`):** `SYNC_ITEMS` and `package.json` `"files"` include `engine/` (`engine/roi-calc.js`, `engine/datasets.js`, `engine/connectors.js`), and `crew-persona.json` advertises them under `"tooling"`. Standby hooks emit `0` bytes; engines load strictly on demand and cap default `--json` stdout at `<= 8 KiB`.
- **Optional local CLI tools (`crew-graph`, `jq`, `duckdb`, `gh`):** Strictly user-invoked via `npm run rainmaker:check-tools` (`node scripts/install-tools.js --check`) and `npm run rainmaker:install-tools` (`node scripts/install-tools.js`, supporting `--dry-run`, `--tools`, `--category graph|data|backlog|all`, `--json`). `crew-graph` installs solo from SHA-256-verified `openasocket/crew-graph` GitHub Release binaries (with `cargo install --git https://github.com/openasocket/crew-graph.git --locked crew-graph` fallback), and automatically defers graph ownership when `$CREW_CONFIG_DIR/graph-owner.json` sets `"owner": "crew-flashmob"`. Executes with `shell: false` and a scrubbed child environment (never auto-installed during agent turns).
- **Offline datasets & read-only connectors:** Benchmark datasets (`litellm-model-pricing`, `us-census-naics-bls`, `saas-pricing-benchmarks`, `sec-edgar-snapshots`) live outside the repo under `$CREW_CONFIG_DIR/datasets/` (`--enclave`-safe); read-only `INV-16` external connector templates live in `templates/mcp-connectors.rainmaker.json`.

## Optional Crew Spark Automation

To enable scheduled delta-only `.rainmaker-inbox.jsonl` triage and weekly ROI digests, copy `templates/sparks.rainmaker.yaml` into `.crew/sparks.yaml` and manage it with `crew spark`.
