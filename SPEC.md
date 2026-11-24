# RainMaker — Maestro Engineering Specification (`SPEC.md`)

## 1. Goal & Scope

Build **`RainMaker`** (`openasocket/RainMaker`), a 100% standalone, zero-dependency, 8-harness AI agent plugin framework starring **`Value Val`** (**Value-Based Valentino** $\leftrightarrow$ **Value-Based Valentina**).

`RainMaker` mirrors the exact multi-harness portability architecture of `NeckBeard` (`Claude Code`, `OpenAI Codex`, `GitHub Copilot CLI`, `Grok CLI`, `Antigravity CLI`, `Gemini CLI`, `Pi / Oh My Pi`, `OpenCode / Kilo Code`) while owning **Product Management, Market/Competitive Analysis, Scope Cutline Enforcement, and Multi-Agent Backlog Gatekeeping**.

---

## 2. Target Repository Layout

```text
RainMaker/
├── AGENTS.md                        # <= 110 line core RainMaker ruleset (matches skills/rainmaker/SKILL.md body)
├── README.md                        # Product documentation, badge, 3 branches, 3 gates, memory, Spark & install guide
├── SPEC.md                          # This Maestro build specification
├── CREW_PROTOCOL.md                 # 13-Persona Crew Universe v2 wire protocol, Spark & 3-tier memory specification
├── crew-persona.json                # §4.5 self-describing persona manifest for dynamic Crew registry discovery
├── package.json                     # Zero-dependency Node package ("name": "rainmaker")
├── plugin.json                      # Root plugin manifest
├── gemini-extension.json            # Gemini CLI manifest
├── .crew/
│   ├── universe-links.json          # Machine-readable Crew Universe topology & canon contract links
│   └── sparks.example.yaml          # Starter Crew Spark (✦) recipes
├── .claude-plugin/
│   ├── plugin.json                  # Claude Code plugin manifest (skills, agents, hooks)
│   └── marketplace.json             # Claude Code marketplace descriptor
├── .codex-plugin/
│   └── plugin.json                  # OpenAI Codex plugin manifest
├── .github/
│   ├── copilot-instructions.md      # GitHub Copilot instructions
│   └── plugin/plugin.json           # GitHub Copilot CLI plugin manifest
├── .grok-plugin/
│   └── marketplace.json             # Grok CLI plugin manifest
├── .opencode/
│   └── plugins/rainmaker.mjs        # OpenCode & Kilo Code adapter (all 6 skills + subcommands)
├── pi-extension/
│   └── index.js                     # Pi & Oh My Pi TUI status bar & /rainmaker (/val) commands
├── agents/
│   └── rainmaker.md                 # Native subagent definition (@rainmaker / Value Val) for Claude Agent Teams & subagents
├── skills/
│   ├── plugin.json
│   ├── rainmaker/SKILL.md           # Core Value Ladder & 3 Gates (Focused, High-Impact, Measured)
│   ├── rainmaker-market/SKILL.md    # Branch 1: Market, user pain, competitive gap & positioning analysis
│   ├── rainmaker-triage/SKILL.md    # Branch 2: Drains .rainmaker-inbox.jsonl, scores ValueScore, sets Cutline
│   ├── rainmaker-spec/SKILL.md      # Emits [RAINMAKER-TASK] specs for Crew peers
│   ├── rainmaker-roi/SKILL.md       # Branch 3: Quantifies $ spend & Agent Hours vs. verified Value Delivered
│   └── rainmaker-memory/SKILL.md    # Unified $CREW_CONFIG_DIR 3-Tier Memory inspector & controls
├── hooks/
│   ├── claude-hooks.json            # SessionStart, SubagentStart, UserPromptSubmit, PreToolUse
│   ├── ensemble.js                  # 13-Persona Crew Universe roster, dynamic registry discovery & leader election
│   ├── lib.js                       # Level, persona (valentino|valentina), writeAtomic, crewConfigDir, rules loader
│   ├── ledger.js                    # .rainmaker.json & inbox, ValueScore, deliverBacklogItem, envelopes & telemetry sync
│   ├── memory.js                    # Unified $CREW_CONFIG_DIR 3-Tier Memory, enclave walls, GRPO & anti-poisoning
│   ├── guard.js                     # PreToolUse guard: secrets, VIBES, .crew.json, sibling stores & anti-poisoning
│   ├── prompt.js                    # UserPromptSubmit: /rainmaker, /val, spec, deliver, memory, triage, roi, crew, share
│   ├── session-start.js             # Injects RainMaker rules + ledger + inbox + peer summary + memory digest
│   └── subagent-start.js            # Injects compact RainMaker cutline, outcome & memory digest into child subagents
├── templates/
│   └── sparks.rainmaker.yaml        # Opt-in Crew Spark (✦) automation template for .crew/sparks.yaml
├── scripts/
│   └── install-all.js               # Hermetic 1-command installer/updater (shell: false, --no-pull, --json, pruning)
└── test/
    ├── hooks.test.js                # Guard, ledger, delivery, envelopes, telemetry, adapters, ensemble & installer tests
    ├── memory.test.js               # Unified $CREW_CONFIG_DIR 3-tier memory, enclave, GRPO & anti-poisoning tests
    └── portable.test.js             # Parity, manifest, layout, zero local paths & Crew Spark branding tests
```

---

## 3. Core Functional Requirements for Maestro Implementation

### 3.1 Single-Owner Value Ledger (`.rainmaker.json`) & Shared Intake (`.rainmaker-inbox.jsonl`)
- **`hooks/ledger.js`:**
  - Manages `.rainmaker.json` (shared in Git by default; `/rainmaker share off` moves it to `~/.config/rainmaker/projects/<repo>-<hash>.json` and adds `.rainmaker.json` to `.git/info/exclude`).
  - Supports `"persona": "valentino" | "valentina"` (toggled via `/rainmaker persona valentino|valentina` or `/val persona valentina`).
  - Implements deterministic **`computeValueScore({ userImpact, urgency, ePatchHours, newBridges, isSafeGateFailure })`**:
    - If `isSafeGateFailure === true`, returns `Infinity` (`priority: "P0-MUST-FIX"`).
    - Otherwise returns `+((userImpact * urgency) / Math.max(0.25, ePatchHours + newBridges * 0.5)).toFixed(2)`.
  - Implements **`triageInbox(root)`**:
    - Reads `.rainmaker-inbox.jsonl` proposals deposited by `NeckBeard`, `PropellerHead`, `Hipster`, or `EdgeLord`.
    - Deduplicates by `(from, boundary, summary)` and ranks pending items by `ValueScore`.
  - Enforces strict censorship (`checkRainmakerJson`): strips and blocks any secrets, URLs (`http://`, `https://`), internal hostnames, IPv4/IPv6 addresses, emails, or absolute local paths (`/Users/...`, `/home/...`).

### 3.2 `PreToolUse` Gatekeeper Guard (`hooks/guard.js`)
- Blocks hardcoded secrets (same high-confidence patterns as NeckBeard).
- Blocks any `Write` or `Edit` to `.rainmaker.json` or `.rainmaker-inbox.jsonl` that contains secrets, URLs, hostnames, IPs, or local absolute paths.
- In `paranoid` mode (or when `RAINMAKER_GATEKEEPER=1` is set in multi-agent team runs), blocks worker subagents from marking an item `"status": "delivered"` in `.rainmaker.json` unless `acceptanceProof` is non-empty and verified.

### 3.3 Wire Protocol, 13-Persona Crew Interop, 3-Tier Memory & Hermetic Installer
- **13-Persona Crew Universe Interop (`hooks/ensemble.js`, `hooks/ledger.js`, `.crew/universe-links.json`, `crew-persona.json`):** Discovers built-in and dynamically registered peers across all 8 harnesses, elects deterministic `(pipelinePriority ASC, id ASC)` ensemble leaders (`HeadHoncho` before `RainMaker`), summarizes all 12 sibling peer stores (including EdgeLord `openFaults` / `openBreaches`), and protects every sibling store and `.crew.json` via the Single-Owner Store Rule in `hooks/guard.js`.
- **Canonical Wire Envelopes & Closed-Loop Delivery (`hooks/ledger.js`, `hooks/prompt.js`, `pi-extension/index.js`):** Emits `[RAINMAKER-TASK]`, `[CREW-PUSHBACK]`, and `[CREW-SYNC]` envelopes; closes deliveries via `deliverBacklogItem()` / `/rainmaker deliver <id> <acceptanceProof>` (censoring proof, resolving `.rainmaker-inbox.jsonl`, recording passive `vv_accepted` GRPO signals, and syncing sanitized Tier-3 ROI metrics to `${XDG_CONFIG_HOME}/rainmaker/telemetry/workspaces-meta.json`).
- **Unified `$CREW_CONFIG_DIR` 3-Tier Memory (`hooks/memory.js`, `skills/rainmaker-memory/SKILL.md`):** Stores commercial Tier-1 (`preferences.jsonl`, `insights.jsonl`, `learned-skills/<slug>.md`, `dead-ends.jsonl`), Tier-2 (`teams/<team-slug>/{canon-truth.json,causal-graph.jsonl}`), and Tier-3 (`grpo-signals.jsonl`) exclusively under `$CREW_CONFIG_DIR/memory/`, enforces Hard Compliance Compartment Walls under `$CREW_CONFIG_DIR/enclaves/<enclave-id>/` for `cmmc`/`finsec`/`hipaa`, blocks untrusted writes to `preferences`/`learned-skills` via the Anti-Memory-Poisoning Gate, caps Deviation-Driven injections at `<= 2500` tokens, and exposes `inspect`/`pin`/`edit`/`forget`/`reset`.
- **Opt-In Crew Spark (`✦`) Automation (`templates/sparks.rainmaker.yaml`, `.crew/sparks.example.yaml`):** Provides delta-only scheduled `.rainmaker-inbox.jsonl` triage and weekly Verified Value (`VV`) / ROI digests using `{{SPARK_*}}` tokens and `<untrusted_event_data>` framing.
- **Hermetic Multi-Harness Installer (`scripts/install-all.js`):** Enforces unconditional `shell: false`, resolves contained Windows `.cmd`/`.bat` Node `.js` shims safely without shell execution, supports `--dry-run`, `--no-pull`, and `--json`, validates Grok `pluginId` against `/^[a-z0-9-]+$/`, prunes superseded RainMaker cache versions without touching sibling Crew plugins, and atomically registers `crew-persona.json` presence.

---

## 4. Verification & Acceptance Criteria

1. `npm test` runs `node --test test/*.test.js` (`test/hooks.test.js`, `test/memory.test.js`, `test/portable.test.js`) with zero external dependencies and 100% pass rate (zero failures, zero skips).
2. `AGENTS.md` and `skills/rainmaker/SKILL.md` body after YAML frontmatter are identical (`<= 110` lines).
3. Zero local paths (`/Users/...`, `/home/...`), zero secrets, and zero retired two-word automation branding in any tracked file.
