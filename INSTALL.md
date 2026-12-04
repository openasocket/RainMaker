# Installing RainMaker

## Prerequisites

- **Node.js `>= 18`** (zero external npm runtime dependencies)
- Optional: **Git** (used only when `--pull` is explicitly passed or when recording the latest commit SHA for plugin metadata)

## Quick Install & Sync

Run the cross-platform auto-discovery installer from the repository root (or via `npx` / the `rainmaker-sync` binary):

```bash
node scripts/install-all.js
# or
npm run sync
# or via npm bin / npx
npx rainmaker-sync
```

Preview detected harnesses and planned actions without writing files:

```bash
node scripts/install-all.js --dry-run
```

## CLI Options (`scripts/install-all.js`)

| Option | Description |
|---|---|
| `--dry-run` | Plan actions without writing files or modifying configs |
| `--harness <id[,id...]>` | Sync only selected harness(es); repeatable or CSV (alias: `--harnesses`) |
| `--pull` | Opt-in git pull: fast-forwards a clean `main` branch from `origin` before syncing |
| `--no-pull` | Explicitly skip git pull before syncing (pull is opt-in by default) |
| `--antigravity-mode=<skills\|agents>` | Set Antigravity delegation mode (default: `skills`) |
| `--antigravity-skills` | Shortcut for `--antigravity-mode=skills` (`1x` quota default) |
| `--antigravity-agents` | Shortcut for `--antigravity-mode=agents` (`4x` custom agents rollback) |
| `--sloptimize[=auto\|enabled\|disabled]` | Configure SlopTimize (`st`) tooling policy (default: `auto`; `--no-sloptimize` sets `disabled`) |
| `--graph-nav[=auto\|enabled\|disabled]` | Configure RustyGraphify policy (default: `auto`; `--no-graph-nav` sets `disabled`) |
| `--json` | Emit a machine-readable JSON sync report |
| `-h, --help` | Show CLI usage and option help |

Tooling preferences are persisted under `$XDG_CONFIG_HOME/rainmaker/config.json` (default `~/.config/rainmaker/config.json`).

## Supported Harnesses & Crew Registry

| Target ID | Harness / Registry | Install / Sync Location & Behavior |
|---|---|---|
| `claude` | Claude Code | Updates marketplace & plugin (`claude plugin ...`), syncs `~/.claude/plugins/marketplaces/rainmaker/` and `~/.claude/plugins/cache/rainmaker/rainmaker/<version>/`, prunes older caches, updates `settings.json` |
| `codex` | OpenAI Codex | Migrates legacy config, updates Codex plugin (`codex plugin ...`), syncs `$CODEX_HOME/plugins/cache/rainmaker/rainmaker/<version>/` (default `~/.codex/...`), updates `config.toml` |
| `copilot` | GitHub Copilot CLI | Adds marketplace and installs/updates `rainmaker@rainmaker` via `copilot plugin` CLI |
| `grok` | Grok CLI | Installs via `grok plugin install ... --trust`, merges `[plugins].enabled` in `~/.grok/config.toml`, syncs `~/.grok/installed-plugins/` and `registry.json` |
| `antigravity` | Antigravity CLI | Runs `agy plugin install`, syncs `~/.gemini/config/plugins/rainmaker/`, applies `1x` skills-first mode (or `4x` agents mode), updates `~/.gemini/GEMINI.md` |
| `gemini` | Gemini CLI | Syncs extension bundle into `~/.gemini/extensions/rainmaker/` (`gemini-extension.json`, `AGENTS.md`, `skills/`) |
| `pi` | Pi / Oh My Pi | Registers `pi-extension/index.js` via `pi install` / `omp install` against the local package |
| `opencode` | OpenCode / Kilo Code | Copies `.opencode/plugins/rainmaker.mjs` into `~/.config/opencode/plugins/rainmaker.mjs` |
| `cursor` | Cursor | Syncs plugin bundle to `~/.cursor/plugins/rainmaker/` (`$CURSOR_CONFIG_DIR` overrides `~/.cursor`), skills to `~/.cursor/skills/`, agents to `~/.cursor/agents/`, rules to `~/.cursor/rules/`, and idempotently merges hooks into `~/.cursor/hooks.json` |
| — | **Crew Registry** | Registers persona descriptor at `$CREW_CONFIG_DIR/registry/personas/rainmaker.json` and appends an install event to `$CREW_CONFIG_DIR/registry/presence.jsonl` (default `~/.config/crew/registry/`) |

## Plugin-Scoped Skills & Antigravity `1x` Mode

- **Plugin-scoped skills (no duplicate standalone mirroring):** On **Claude Code**, **Codex**, **Grok CLI**, and **Antigravity CLI**, skills live inside each harness's plugin bundle rather than being duplicated into standalone global skill directories. On **Cursor**, the installer syncs the plugin bundle and also mirrors skill directories into `~/.cursor/skills/` so Cursor discovers them directly.
- **Antigravity `1x` skills-first mode (default):** To avoid Antigravity CLI's `4x` custom-agent quota billing multiplier, the default `--antigravity-mode=skills` (`--antigravity-skills`) moves `agents/` to `agents.disabled/` inside `~/.gemini/config/plugins/rainmaker/`, strips dangling `"agents"` entries from installed `plugin.json` and `.cursor-plugin/plugin.json`, and writes the fenced `1x` skills-first rule block into `~/.gemini/GEMINI.md`. Pass `--antigravity-mode=agents` (or `--antigravity-agents`, or set `CREW_ANTIGRAVITY_MODE=agents`) at any time to restore `agents/` cleanly.

## Optional Crew Spark Automation

To enable scheduled delta-only `.rainmaker-inbox.jsonl` triage and weekly ROI digests, copy `templates/sparks.rainmaker.yaml` into `.crew/sparks.yaml` and manage it with `crew spark`.
