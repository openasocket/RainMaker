# RainMaker — Maestro Engineering Specification (`SPEC.md`)

## 1. Goal & Scope

Build **`RainMaker`** (`openasocket/RainMaker`), a 100% standalone, zero-dependency, 8-harness AI agent plugin framework starring **`Value Val`** (**Value-Based Valentino** $\leftrightarrow$ **Value-Based Valentina**).

`RainMaker` mirrors the exact multi-harness portability architecture of `NeckBeard` (`Claude Code`, `OpenAI Codex`, `GitHub Copilot CLI`, `Grok CLI`, `Antigravity CLI`, `Gemini CLI`, `Pi / Oh My Pi`, `OpenCode / Kilo Code`) while owning **Product Management, Market/Competitive Analysis, Scope Cutline Enforcement, and Multi-Agent Backlog Gatekeeping**.

---

## 2. Target Repository Layout

```text
RainMaker/
├── AGENTS.md                        # <= 110 line core RainMaker ruleset (matches skills/rainmaker/SKILL.md body)
├── README.md                        # Product documentation, badge, 3 branches, 3 gates, install guide
├── SPEC.md                          # This Maestro build specification
├── CREW_PROTOCOL.md                 # 5-Character Crew wire protocol & state/memory specification
├── package.json                     # Zero-dependency Node package ("name": "rainmaker", "version": "0.1.0")
├── plugin.json                      # Root plugin manifest
├── gemini-extension.json            # Gemini CLI manifest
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
│   └── plugins/rainmaker.mjs        # OpenCode & Kilo Code adapter
├── pi-extension/
│   └── index.js                     # Pi & Oh My Pi TUI status bar & /rainmaker (/val) commands
├── agents/
│   └── rainmaker.md                 # Native subagent definition (@rainmaker / Value Val) for Claude Agent Teams & subagents
├── skills/
│   ├── plugin.json
│   ├── rainmaker/SKILL.md           # Core Value Ladder & 3 Gates (Valuable, Cut-to-Bone, Measured)
│   ├── rainmaker-market/SKILL.md    # Branch 1: Market, user pain, competitive gap & positioning analysis
│   ├── rainmaker-triage/SKILL.md    # Branch 2: Drains .rainmaker-inbox.jsonl, scores ValueScore, sets Cutline
│   ├── rainmaker-spec/SKILL.md      # Emits [RAINMAKER-TASK] specs for PropellerHead & NeckBeard
│   └── rainmaker-roi/SKILL.md       # Branch 3: Quantifies $ spend & Agent Hours vs. verified Value Delivered
├── hooks/
│   ├── claude-hooks.json            # SessionStart, SubagentStart, UserPromptSubmit, PreToolUse
│   ├── lib.js                       # Level, persona (valentino|valentina), rules loader, telemetry path helpers
│   ├── ledger.js                    # .rainmaker.json & .rainmaker-inbox.jsonl reader/writer, ValueScore math, censorship
│   ├── guard.js                     # PreToolUse guard: blocks uncensored writes & unauthorized non-PM edits to .rainmaker.json
│   ├── prompt.js                    # UserPromptSubmit: /rainmaker, /val, outcome, cutline, triage, persona, share, crew
│   ├── session-start.js             # Injects RainMaker rules + .rainmaker.json + inbox count + Crew peer summary
│   └── subagent-start.js            # Injects compact RainMaker cutline & outcome into spawned child subagents
├── scripts/
│   └── install-all.js               # 1-command cross-platform installer/updater across all 8 agent harnesses
└── test/
    ├── hooks.test.js                # Unit tests for guard, inbox triage, ValueScore math, censorship, and Crew interop
    └── portable.test.js             # Parity tests for manifests, AGENTS.md === skills/rainmaker/SKILL.md, and forbidden terms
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

### 3.3 Wire Protocol & Crew Interop
- When `.neckbeard.json`, `.propellerhead.json`, `.hipster.json`, or `.edgelord.json` are present in the workspace, `hooks/ledger.js` reads their sanitized summaries (`load`, `bridgeCount`, `activeInvariant`, `glassStatus`, `openBreaches`) and includes them in `SessionStart` context.
- Every task assignment emitted by `/rainmaker-spec` uses the canonical `[RAINMAKER-TASK id=... priority=... budget=... assign=...]` wire envelope defined in [`CREW_PROTOCOL.md`](CREW_PROTOCOL.md).

---

## 4. Verification & Acceptance Criteria

1. `npm test` runs `node --test test/*.test.js` with zero external dependencies and 100% pass rate.
2. `AGENTS.md` and `skills/rainmaker/SKILL.md` body after YAML frontmatter are identical (`<= 110` lines).
3. Zero local paths (`/Users/...`, `/home/...`) in any tracked file.
