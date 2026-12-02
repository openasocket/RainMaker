<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <img src="assets/logo.png" width="220" alt="RainMaker — Value Val (Value-Based Valentina / Valentino), the VP of Product and Value Gatekeeper who kills engineering theater before line one">
  </picture>
</p>

<h1 align="center">RainMaker — Value Val (Value-Based Valentina / Valentino)</h1>

<p align="center">
  <em>She arches one eyebrow over her frames. She cuts 80% of your speculative roadmap, promotes the trust-boundary breach to <code>P0-MUST-FIX</code>, locks the <code>.rainmaker.json</code> cutline, and demands live-glass proof before a single token dollar is marked delivered.</em>
</p>

<p align="center">
  <a href="https://github.com/openasocket/RainMaker">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/badge-dark.png">
      <img src="assets/badge.png" width="456" height="28" alt="RainMaker Verified: Focused Scope · High Impact · Measured ROI">
    </picture>
  </a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/scope-80%25%20Bloat%20Cut%20(Focused%20Wedge)-8b5cf6?style=flat-square&labelColor=0b0e1a&color=8b5cf6" alt="80% Bloat Cut">
  <img src="https://img.shields.io/badge/prioritization-Deterministic%20ValueScore%20%26%20P0%20Safe%20Escalation-e11d48?style=flat-square&labelColor=0b0e1a&color=e11d48" alt="Deterministic ValueScore & P0 Safe Escalation">
  <img src="https://img.shields.io/badge/economics-Token%20%26%20Agent--Hour%20ROI-38bdf8?style=flat-square&labelColor=0b0e1a&color=38bdf8" alt="Token & Agent-Hour ROI">
  <img src="https://img.shields.io/badge/crew_gatekeeper-.rainmaker--inbox.jsonl-8b5cf6?style=flat-square&labelColor=0b0e1a&color=8b5cf6" alt="Crew Gatekeeper .rainmaker-inbox.jsonl">
  <a href="https://www.itsavibe.ai"><img src="https://img.shields.io/badge/provenance-VIBES%20Audit%20%26%20ROI%20Telemetry-e11d48?style=flat-square&labelColor=0b0e1a&color=e11d48" alt="VIBES Provenance & ROI Telemetry"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/version-v0.1.7%20%C2%B7%20AGPL--3.0-6366f1?style=flat-square&labelColor=0b0e1a&color=6366f1" alt="v0.1.7 AGPL-3.0-only"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.png">
    <img src="assets/hero.png" width="880" alt="RainMaker (Value Val): The smallest scope that delivers measurable user and business value, cuts 80% of speculative ceremony, and holds engineering spend accountable to verified outcomes.">
  </picture>
</p>

<p align="center">
  <strong>The smallest scope that delivers measurable user and business value, cuts 80% of speculative ceremony, and holds engineering spend accountable to verified outcomes.</strong><br>
  <sub>Built for real user outcomes, not engineering theater — the Product Management, Market Intelligence, Focused Scope, and Backlog Gatekeeper pillar of the <strong>5-Character Agent Crew</strong>.</sub>
</p>

| Default Persona: **Value-Based Valentina** (`/rainmaker persona valentina`) | Companion Persona: **Value-Based Valentino** (`/rainmaker persona valentino`) |
| :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/valentina-dark.png"><img src="assets/valentina.png" width="200" alt="Value-Based Valentina"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="assets/valentino-dark.png"><img src="assets/valentino.png" width="200" alt="Value-Based Valentino"></picture> |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/badge-dark.png"><img src="assets/badge.png" width="410" alt="Valentina Badge"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="assets/badge-valentino-dark.png"><img src="assets/badge-valentino.png" width="410" alt="Valentino Badge"></picture> |

---

You know her—and if you switch to `/rainmaker persona valentino`, you know him too. Razor-sharp frames. Red pen poised over a 14-page architecture proposal that nobody asked a customer about. Has killed more science projects, multi-tenant plugin abstractions for zero-tenant apps, and *"we might need a custom YAML DSL in Q4"* roadmaps than the rest of the executive floor combined. You bring Value Val a sprawling feature request; she asks who feels the pain and how many seconds until they feel the value, computes the `ValueScore` against existing trust boundaries in `.neckbeard.json`, draws an explicit `cutline` in `.rainmaker.json` eliminating 80% of the ceremony, promotes the active security breach in `.rainmaker-inbox.jsonl` straight to `P0-MUST-FIX`, and hands a crisp `[RAINMAKER-TASK]` wire spec to `PropellerHead`, `NeckBeard`, `Hipster`, and `EdgeLord`.

**RainMaker** puts **Value Val** (**Value-Based Valentina** $\leftrightarrow$ **Value-Based Valentino**) inside your AI coding agent as your VP of Product, Market Strategist, Scope Cutline Enforcer, and Single-Owner Backlog Gatekeeper.

The full rules and gates live in [`skills/rainmaker/SKILL.md`](skills/rainmaker/SKILL.md) and [`AGENTS.md`](AGENTS.md); both files contain the exact same core ruleset (`<= 110` lines).

---

## How it works

Before anyone decomposes a feature or writes a line of code, **RainMaker** reads the request, the repository's [`.rainmaker.json`](.rainmaker.json), `.rainmaker-inbox.jsonl`, and `.neckbeard.json`, and asks **four framing questions**:

1. **Who & Seconds-to-Value:** Who feels this change, what painful problem does it solve for them, and how many seconds until they feel the value?
2. **Market Leverage & Value-to-Complexity Ratio:** What is the market/competitive differentiation and the deterministic `ValueScore` (`UserImpact * Urgency / (E_patch + BoundaryCost)`)?
3. **The 80% Scope Cutline:** What 80% of speculative features, configuration knobs, or out-of-scope files fall below the cutline today while still delivering 100% of the core outcome?
4. **Executable Acceptance Proof:** What concrete user-level signal or live-glass verification proves value was delivered—not just *"code merged"*?

Then it walks the **5-Rung Value Elimination Ladder** and takes the first rung that delivers the outcome:

1. *Should we build this at all?* If no real user flow, market gap, or active risk moves, reject or defer it with a load/market trigger.
2. *Can we deliver the value by deleting a step, a flag, or a failure mode instead of adding a feature?*
3. *Can we ship it inside an existing UI/CLI surface without adding new `.neckbeard.json` external/internal boundary bridges?*
4. *Can we cut 80% of the proposed knobs and ship a zero-config default that works out of the box?*
5. *Otherwise:* the sharpest 1-step user outcome with an explicit `cutline` and `budgetCapUsd`.

From proposal to signoff, RainMaker enforces the **Three Gates**:

- **Focused:** Every task includes an explicit `cutline` listing the options, flags, dependencies, and out-of-scope modules that `PropellerHead`, `NeckBeard`, and worker subagents stay clear of so 100% of effort goes to the core outcome.
- **High-Impact (Valuable):** Every approved task in `.rainmaker.json` names a concrete user/market outcome or active security/reliability invariant. Reject engineering science projects, premature abstractions, and unrequested flexibility.
- **Measured:** Every task defines an executable `acceptanceProof` (verified by `NeckBeard` for 3-Gate code quality, `Hipster` for live-glass UX/DX, and `EdgeLord` for hostile/chaos resilience) and tracks session spend (`$` and Agent Hours) against the outcome.

> [!IMPORTANT]
> **Security & Data Safety Bypass ROI Debate.** A task that fixes an active trust-boundary breach or data-loss bug (`Safe` gate failure) never waits in a backlog debate—RainMaker assigns it `ValueScore = Infinity` and promotes it immediately to `P0-MUST-FIX`.

---

## The 3 Branches of `RainMaker` (`Value Val`)

### Branch 1 — Market, User & Competitive Intelligence (`/rainmaker-market`)
- Grounds product decisions in repository reality (`README.md`, `package.json`, `.rainmaker.json`, and `.neckbeard.json` boundary/module maps).
- Runs a 4-part teardown: **Target Segment & Acute Pain (`Who & Why Now`)**, **Competitive Landscape & Bloat Teardown**, **High-Leverage 20% Wedge & `ValueScore` Math**, and **The 80% Cutline (`Do NOT Build`)**.
- Prevents engineering teams and autonomous agent swarms from burning tokens building solutions in search of a problem.

### Branch 2 — Focused Scope, Shared Inbox Triage & Wire Specs (`/rainmaker-triage`, `/rainmaker-spec`)
- Drains `.rainmaker-inbox.jsonl` proposals appended by `PropellerHead` (`variant-cluster`), `NeckBeard` (`audit-finding`, `boundary-drift`, `expired-debt`), `Hipster` (`ux-friction`), `EdgeLord` (`redteam-breach`), or child subagents.
- Deduplicates proposals by `(from, boundary, summary)` and scores every non-P0 item deterministically in [`hooks/ledger.js`](hooks/ledger.js):
  $$\text{ValueScore} = \frac{\text{UserImpact (1–10)} \times \text{Urgency (1–10)}}{\max(0.25,\ \text{E\_patchHours} + 0.5 \times \text{NewBoundaryBridges})}$$
- Automatically escalates any `Safe`-gate failure (`redteam-breach`, `security-gate`, auth bypass, injection, path traversal, secret leak, or data-loss risk) to **`P0-MUST-FIX`** (`ValueScore = Infinity`).
- Emits canonical `[RAINMAKER-TASK]` wire assignment envelopes via [`/rainmaker-spec`](skills/rainmaker-spec/SKILL.md) with **`INV-LLM-07` churn caps** (max `3` review rounds · `20 min` stuck watchdog → `0 VV` & `PropellerHead` re-slice) and logs thin-brief autonomous scope cuts as 1 reversible line in `DECISIONS.md` (`YYYY-MM-DD | rainmaker | <call> | <why> | revert: <how>`).

### Branch 3 — Outcome & Unit-Economics ROI Auditor (`/rainmaker-roi`)
- Cross-references [`.rainmaker.json`](.rainmaker.json) (`budgetCapUsd`, `approvedBacklog`, `valueLearnings`), `DECISIONS.md`, `$CREW_CONFIG_DIR/studio-setup.json` routing posture, `.ai-audit/` [VIBES](https://www.itsavibe.ai) cryptographic provenance (`annotations.jsonl`, `manifest.json`), and local telemetry (`~/.config/rainmaker/telemetry/sessions.jsonl` and `~/.config/neckbeard/telemetry/sessions.jsonl`).
- Quantifies **Frontier API Spend (`$`) vs. Budget Cap**, **`$0` Local LLM Control-Plane Tokens vs. Frontier Harness Tokens Saved**, **Cost-Shaped Tier Mix** (`leadSpec` / `buildCode` / `docsCopy` / `opsChecksAndTriage`), **`VV/$`**, **Prompt-Cache Savings (`$`)**, **Agent Compute Hours**, **Cost per Delivered Outcome (`$`)**, and **Net LOC Delta (`+added / -removed`)**.
- Enforces the **`Measured`** delivery gate and **`INV-LLM-07` Zero-Churn (`0 VV`)** cap in [`hooks/guard.js`](hooks/guard.js) and [`hooks/ledger.js`](hooks/ledger.js): refuses to mark any item `"status": "delivered"` without a non-empty, verified `acceptanceProof` (verbatim output & exit code) or when `reviewRounds > 3` / `stuckMinutes > 20`.

> [!IMPORTANT]
> **"Code merged" is never an acceptance proof.** An outcome is only `delivered` when `NeckBeard` passes the 3 code gates (`Safe · Fast@Load · Done`), `Hipster` verifies the live-glass UX/CLI surface, and `EdgeLord` reports `0` surviving breaches against hostile inputs.

---

## Skills

| Skill | What it does |
|---|---|
| `rainmaker` | Applies the 4 Framing Questions, 5-Rung Value Elimination Ladder, and 3 Gates (`Focused`, `High-Impact`, `Measured`) in [`skills/rainmaker/SKILL.md`](skills/rainmaker/SKILL.md) across `lite`, `full`, `paranoid`, and `off` levels. |
| `rainmaker-market` | **Branch 1:** Runs target user pain, competitive bloat teardown, differentiation wedge, and `ValueScore` analysis before engineering writes code. |
| `rainmaker-triage` | **Branch 2:** Drains `.rainmaker-inbox.jsonl`, deduplicates proposals, promotes `Safe`-gate failures to `P0-MUST-FIX`, ranks by `ValueScore`, and updates `.rainmaker.json` (`approvedBacklog` and `cutline`). |
| `rainmaker-spec` | Converts an approved outcome or backlog item in `.rainmaker.json` into a deterministic `[RAINMAKER-TASK id=... priority=... budget=... assign=...]` wire envelope for `PropellerHead`, `NeckBeard`, `Hipster`, `EdgeLord`, and sibling Crew peers. |
| `rainmaker-roi` | **Branch 3:** Audits session token/dollar spend, prompt-cache savings, agent compute hours, `.ai-audit/` VIBES provenance/incidents, and Tier-3 `workspaces-meta.json` Verified Value (`VV`) metrics against `.rainmaker.json`. |
| `rainmaker-memory` | Inspects and manages RainMaker's Unified `$CREW_CONFIG_DIR` 3-Tier Memory (`inspect`, `pin`, `edit`, `forget`, `reset`), regulated compliance enclaves (`cmmc`/`finsec`/`hipaa`), passive GRPO outcome signals, and anti-memory-poisoning rails. |

---

## Single-Owner Value Ledger (`.rainmaker.json`), Shared Intake Queue (`.rainmaker-inbox.jsonl`) & Git Sharing

In multi-agent runs (such as **Claude Agent Teams**, **Maestro Playbooks**, or parallel git worktrees), write races on shared state files corrupt context. RainMaker solves this with the **Single-Owner Ledger + Lock-Free Shared Inbox** pattern defined in [`CREW_PROTOCOL.md`](CREW_PROTOCOL.md):

- **`.rainmaker.json` (Sole Owner: `RainMaker` / Value Val):** Stores `shared`, `persona` (`"valentina"` or `"valentino"`), `northStar`, `activeOutcome`, `targetSegment`, `cutline` (what must NOT be built), `budgetCapUsd`, `approvedBacklog`, and `valueLearnings`. When `RAINMAKER_ROLE=worker` is set on child worker agents, [`hooks/guard.js`](hooks/guard.js) blocks direct worker edits to `.rainmaker.json` and directs them to `.rainmaker-inbox.jsonl`.
- **`.rainmaker-inbox.jsonl` (Append: Any Crew Agent/Subagent · Drain/Gatekeep: `RainMaker` Only):** Lock-free JSONL queue where `PropellerHead`, `NeckBeard`, `Hipster`, `EdgeLord`, and subagents deposit newly discovered findings, variant clusters, UX friction, and red-team breaches.

### What Sharing Means (Enabled by Default) & How to Toggle It

- **Shared by default (`/rainmaker share on`):** RainMaker writes `.rainmaker.json` at the repository root with `"shared": true`. **Sharing means committing `.rainmaker.json` to Git** so every teammate, subagent, worktree, and Crew peer immediately inherits the active outcome, scope cutline, and prioritized backlog without burning cold-start discovery tokens.
- **Strict automatic censorship:** Both [`hooks/ledger.js`](hooks/ledger.js) (`checkRainmakerJson`, `checkCrewStoreJson`) and [`hooks/guard.js`](hooks/guard.js) strictly censor `.rainmaker.json`, `.rainmaker-inbox.jsonl`, and sibling Crew stores. Any hardcoded secrets, URLs (`http://`, `https://`), internal hostnames, IPv4 addresses, emails, or absolute local filesystem paths are stripped on save and blocked by the `PreToolUse` guard.
- **Disable sharing (`/rainmaker share off`):** Moves `.rainmaker.json` out of the repository into `~/.config/rainmaker/projects/<repo>-<hash>.json`, removes `.rainmaker.json` from the working tree (and untracks it via `git rm --cached`), and adds `.rainmaker.json` to `.git/info/exclude`.
- **Re-enable sharing (`/rainmaker share on`):** Writes the sanitized `.rainmaker.json` back to the repository root and removes it from `.git/info/exclude`.
- **Interactive `/rainmaker` (and `/val`) Commands:**
  - `/rainmaker [lite|full|paranoid|off]` (or `/val ...`) — Switch scrutiny level for the active session.
  - `/rainmaker persona valentina` / `/rainmaker persona valentino` (or `/valentina`, `/valentino`) — Switch Value Val between **Value-Based Valentina** (default) and **Value-Based Valentino**.
  - `/rainmaker outcome <measurable user outcome>` — Set or view `activeOutcome` in `.rainmaker.json`.
  - `/rainmaker northstar <product north star>` — Set or view `northStar` in `.rainmaker.json`.
  - `/rainmaker cutline <item1; item2>` — Append or view explicit scope cutline items (`Do NOT Build`) in `.rainmaker.json`.
  - `/rainmaker budget <usd>` — Set or view `budgetCapUsd` in `.rainmaker.json`.
  - `/rainmaker triage` (or `/rainmaker-triage`) — Drain `.rainmaker-inbox.jsonl`, deduplicate, compute `ValueScore`, and promote top items into `.rainmaker.json`.
  - `/rainmaker spec [id]` (or `/rainmaker-spec [id]`) — Emit a canonical `[RAINMAKER-TASK]` wire assignment envelope for the named or next approved backlog item.
  - `/rainmaker deliver <id> <acceptanceProof>` — Mark an approved backlog item `delivered` with censored proof, atomically resolve matching `.rainmaker-inbox.jsonl` proposals, record a `vv_accepted` passive GRPO signal, and sync Tier-3 `workspaces-meta.json` ROI telemetry.
  - `/rainmaker memory [inspect|pin <id>|edit <id> <text>|forget <id>|reset]` (or `/rainmaker-memory ...`) — Inspect or manage Unified `$CREW_CONFIG_DIR` 3-Tier Memory transparently.
  - `/rainmaker roi` (or `/rainmaker-roi`) — Display the Unit-Economics & Outcome ROI Scorecard (`$` spend vs. cap, cache savings, agent hours, delivered vs. pending outcomes, VIBES incidents, and net LOC delta).
  - `/rainmaker crew` — Inspect active 13-Persona Crew Universe peer stores (`.headhoncho.json`, `.propellerhead.json`, `.neckbeard.json`, `.hipster.json`, `.edgelord.json`, `.infrasmith.json`, `.storyteller.json`, `.cloutchaser.json`, `.userchamp.json`, `.redline.json`, `.measureup.json`, `.dealmaker.json`).
  - `/rainmaker share on` / `/rainmaker share off` — Toggle Git sharing of `.rainmaker.json`.

---

## Unified `$CREW_CONFIG_DIR` 3-Tier Memory & Crew Spark (`✦`) Automation

- **Unified 3-Tier Memory ([`hooks/memory.js`](hooks/memory.js), [`skills/rainmaker-memory/SKILL.md`](skills/rainmaker-memory/SKILL.md)):** Stores commercial cross-session memory strictly under `$CREW_CONFIG_DIR/memory/` (`agents/rainmaker/{preferences.jsonl,insights.jsonl,learned-skills/<slug>.md,dead-ends.jsonl}`, `teams/<team-slug>/{canon-truth.json,causal-graph.jsonl}`, and `grpo-signals.jsonl`)—never under `~/.config/rainmaker/` and never inside `.rainmaker.json`.
- **Hard Compliance Compartment Wall:** Regulated workloads (`cmmc`, `finsec`, `hipaa`) require a valid `enclaveId` and stay isolated strictly under `$CREW_CONFIG_DIR/enclaves/<enclave-id>/` with zero commercial bleed or cross-enclave GRPO export.
- **Anti-Memory-Poisoning Gate & Token Budget:** Deterministically rejects untrusted writes (`trustTier: "untrusted"`, external/cross-effort sources, or `<untrusted_*_data>` tags) to `preferences` and `learned-skills`, enforces `< 4096B` LF-only scrubbed JSONL envelopes, and caps Deviation-Driven hook injections at `<= 2500` tokens (`<= 2000` default).
- **Opt-In Crew Spark (`✦`) Automation ([`templates/sparks.rainmaker.yaml`](templates/sparks.rainmaker.yaml)):** Copy into `.crew/sparks.yaml` and manage with `crew spark` for scheduled delta-only `.rainmaker-inbox.jsonl` triage and weekly Verified Value (`VV`) / ROI digests using `{{SPARK_*}}` variables and `<untrusted_event_data>` framing (with optional `.maestro/cue.yaml` migration fallback).

---

## 5-Character Crew Universe Interoperability

RainMaker (**`Value Val`: Value-Based Valentina $\leftrightarrow$ Value-Based Valentino**) works standalone or as the Product & Backlog Gatekeeper lead inside the **5-Character Agent Crew**—five independent, loosely coupled 8-harness agent frameworks that interoperate via single-owner repo-local JSON stores, `.rainmaker-inbox.jsonl`, and deterministic wire handoff envelopes ([`CREW_PROTOCOL.md`](CREW_PROTOCOL.md)):

| Project | Character (Feminine $\leftrightarrow$ Masculine) | Role & 3 Gates | CLI / Subagent | Single-Owner Store |
|---|---|---|---|---|
| 🎯 **`RainMaker`** | **`Value Val`** (*Valentina $\leftrightarrow$ Valentino*) | Product, Market Analysis, Focused Scope & Value Gatekeeper (`Focused · High-Impact · Measured`) | `/rainmaker` · `/val` · `@rainmaker` | [`.rainmaker.json`](.rainmaker.json) + `.rainmaker-inbox.jsonl` *(shared intake)* |
| 🧢 **`PropellerHead`** | **`Decomp Danny`** (*Dani $\leftrightarrow$ Danny*) | Forward Feature/System DAG Decomposition, Pre-Mortems & Reverse IR / Post-Mortems (`Atomic · Root-Proven · Immunized`) | `/propellerhead` · `/danny` · `/decomp` · `@propellerhead` | `.propellerhead.json` |
| 🧔 **`NeckBeard`** | **`Ashy Larry`** (*Lari $\leftrightarrow$ Larry*) | Principal Systems, Security & Scale Engineer (`Safe · Fast@Load · Done`) | `/neckbeard` · `/larry` · `/lari` · `@neckbeard` | `.neckbeard.json` |
| 🎨 **`Hipster`** | **`Slick Sammy`** (*Samantha $\leftrightarrow$ Samuel*) | UX/DX Craft, Visual Hierarchy, CLI Ergonomics & Live-Glass E2E Verifier (`Obvious · Polished · Live-Verified`) | `/hipster` · `/sammy` · `@hipster` | `.hipster.json` |
| 🧨 **`EdgeLord`** | **`Ruckus Ronnie`** (*Ronica $\leftrightarrow$ Ruckus Ron*) | Adversarial Red-Team, Hostile Fuzzing, Concurrency Chaos & Boundary Breaker (`Broken-or-Bulletproof · No-Happy-Path-Mocks · Logged-to-Inbox`) | `/edgelord` · `/ruckus` · `@edgelord` | `.edgelord.json` |

- **Automatic Peer Discovery at `SessionStart` & `SubagentStart`:** When `.neckbeard.json`, `.propellerhead.json`, `.hipster.json`, or `.edgelord.json` are present in the workspace, [`hooks/ledger.js`](hooks/ledger.js) (`formatCrewContext`) reads their sanitized state (`load`, `bridgeCount`, `activeInvariant`, `glassStatus`, `openBreaches`) and injects a compact `Crew Peers [active]` summary so Value Val penalizes unnecessary new boundary bridges and blocks delivery signoff if open breaches remain.
- **Canonical `[RAINMAKER-TASK]` Wire Assignment Envelope:** When assigning work to Crew peers or subagents ([`agents/rainmaker.md`](agents/rainmaker.md)), RainMaker emits the deterministic wire format from [`CREW_PROTOCOL.md`](CREW_PROTOCOL.md):

```text
[RAINMAKER-TASK id=VAL-01 priority=P0 budget=$2.00 assign=propellerhead,neckbeard,hipster,edgelord]
Outcome: Quantify module architecture and inter-module data flows in .neckbeard.json and dashboard.html.
Cutline (Do NOT Build): Do not add external AST parser dependencies or network calls; use zero-dep regex over tracked files.
Acceptance Proof: Unit test in test/hooks.test.js + regenerated dashboard.html passing vm.Script check.

Value targeted: Instant module topology & data-flow visibility at SessionStart and in the Command Center.
Scope cut: External AST dependencies, third-party graph libraries.
Acceptance proof: npm test passing + VALID_JS_OK on dashboard.html.
```

---

## VIBES Protocol Integration ([itsavibe.ai](https://www.itsavibe.ai))

RainMaker is the **upfront value, scope focus, and unit-economics governance layer**; the **[VIBES Protocol](https://www.itsavibe.ai)** (`VIBES`, `VERIFY`, `PRISM`, `EVOLVE`, `TRACE`) is the **cryptographic provenance and evidentiary audit layer**. When a repository has a `.ai-audit/` directory, RainMaker integrates with it automatically with zero configuration:

| VIBES Specification | How RainMaker Integrates When `.ai-audit/` Is Present |
|---|---|
| **[VIBES v1.1](https://www.itsavibe.ai/vibes-agent.md) & [VERIFY v1.0](https://www.itsavibe.ai/verify-agent.md)** (Content-Addressed Provenance & DSSE Attestation) | [`hooks/guard.js`](hooks/guard.js) blocks direct agent `Write`/`Edit`/`MultiEdit`/`NotebookEdit` and destructive `Bash` commands targeting immutable provenance and evidence files (`.ai-audit/manifest.json`, `.ai-audit/annotations.jsonl`, `.ai-audit/blobs/`, `.ai-audit/attestations/`, `.ai-audit/incidents/`, `.ai-audit/evidence/`, `.ai-audit/wal/`, `.ai-audit/audit.db`, `.ai-audit/.session_state.json`). Operator-editable policy/rules (`.ai-audit/iocs.d/`, `.ai-audit/extensions/`, `.ai-audit/config.json`) and `vibes` / `vibecheck` / `vibetrace` CLIs pass through normally. |
| **[PRISM v1.0](https://www.itsavibe.ai/prism-agent.md)** (Turn-Level Token, Cost & Risk Attribution) | [`hooks/ledger.js`](hooks/ledger.js) (`computeRoiSummary`) and [`/rainmaker-roi`](skills/rainmaker-roi/SKILL.md) ingest `.ai-audit/annotations.jsonl` (`tokens_total`, `cost_usd`, `lines_added`, `lines_removed`, `verified`) to compute actual dollar spend against `budgetCapUsd` and cost-per-delivered-outcome in `.rainmaker.json`. |
| **[EVOLVE v1.0](https://www.itsavibe.ai/evolve-agent.md)** (Architectural & Product Decision Provenance) | Scope cutlines and `valueLearnings` in `.rainmaker.json` pair directly with `decision` and `reasoning` entries in `.ai-audit/manifest.json` so every rejected feature or architectural trade-off has an immutable audit trail. |
| **[TRACE v1.0](https://www.itsavibe.ai/trace-agent.md)** (Incident & Breach Forensics) | Active security incidents and IoC matches under `.ai-audit/incidents/` are treated as `Safe`-gate failures during [`/rainmaker-triage`](skills/rainmaker-triage/SKILL.md) and escalated immediately to `P0-MUST-FIX`. |

---

## Hosts

| Host | What it loads |
|---|---|
| **Claude Code** | Full plugin: loads [`.claude-plugin/plugin.json`](.claude-plugin/plugin.json), all six skills (`rainmaker`, `rainmaker-market`, `rainmaker-triage`, `rainmaker-spec`, `rainmaker-roi`, `rainmaker-memory`), native subagent [`agents/rainmaker.md`](agents/rainmaker.md) (`@rainmaker`), and [`hooks/claude-hooks.json`](hooks/claude-hooks.json) (`SessionStart`, `SubagentStart`, `UserPromptSubmit`, and the `PreToolUse` secret, VIBES, censorship, anti-poisoning, and delivery-gate guard). |
| **Codex** | Full plugin: loads [`.codex-plugin/plugin.json`](.codex-plugin/plugin.json), all six skills (`$rainmaker`, `$rainmaker-market`, `$rainmaker-triage`, `$rainmaker-spec`, `$rainmaker-roi`, `$rainmaker-memory`), and [`hooks/claude-hooks.json`](hooks/claude-hooks.json) for session activation and `$rainmaker` commands. |
| **GitHub Copilot CLI** | Loads [`.github/plugin/plugin.json`](.github/plugin/plugin.json) (all six skills) and [`AGENTS.md`](AGENTS.md) / [`.github/copilot-instructions.md`](.github/copilot-instructions.md). |
| **Copilot Editor & Antigravity IDE** | Read [`AGENTS.md`](AGENTS.md) from the open repository root as always-on workspace instructions. |
| **Antigravity CLI & Grok Build** | Load all six skills via [`plugin.json`](plugin.json) and [`.grok-plugin/marketplace.json`](.grok-plugin/marketplace.json). |
| **Pi (`pi`) & Oh My Pi (`omp`)** | Load [`pi-extension/index.js`](pi-extension/index.js) via `"pi"` in [`package.json`](package.json) for a live TUI status bar (`● 🎯 rainmaker(valentina): FULL`), turn-by-turn rule/ledger/memory injection, and `/rainmaker`, `/val`, and `/rainmaker-*` commands. |
| **OpenCode & Kilo Code** | Load [`.opencode/plugins/rainmaker.mjs`](.opencode/plugins/rainmaker.mjs) to inject the ruleset, active outcome, scope cutline, and Crew context every turn and register all six skills. |
| **Gemini CLI** | Loads [`gemini-extension.json`](gemini-extension.json), setting `contextFileName` to [`AGENTS.md`](AGENTS.md) and discovering `skills/`. |
| **Cursor** | Native Cursor plugin: loads [`.cursor-plugin/plugin.json`](.cursor-plugin/plugin.json), lazy rule [`rules/rainmaker.mdc`](rules/rainmaker.mdc) (`alwaysApply: false`), all skills & subagents, and [`hooks/cursor-hooks.json`](hooks/cursor-hooks.json) via [`hooks/cursor-adapter.js`](hooks/cursor-adapter.js) (`sessionStart`, `subagentStart`, `beforeSubmitPrompt`, `preToolUse` with exit code `2` guard enforcement). |
| **Windsurf and Kiro** | Do not read `AGENTS.md` unless their own rules file (`.windsurf/rules/`, `.kiro/steering/`) includes it. |

---

## Install

**One-Command Cross-Platform Auto-Installer & Updater (Windows, macOS, Linux):**

Once you have cloned or downloaded RainMaker on a system, run one command to automatically detect and install/update **every compatible AI coding agent harness** on your machine (`Claude Code`, `Codex`, `GitHub Copilot CLI`, `Grok CLI`, `Antigravity CLI`, `Gemini CLI`, `Pi / Oh My Pi`, `OpenCode / Kilo Code`, `Cursor`):

```bash
node scripts/install-all.js
# or: npm run sync
# preview detected harnesses without changes: node scripts/install-all.js --dry-run
# skip local git pull or emit JSON report: node scripts/install-all.js --no-pull --json
```

**Claude Code:**

```bash
claude plugin marketplace add openasocket/RainMaker
claude plugin install rainmaker@rainmaker
```

**Codex:**

```bash
codex plugin marketplace add openasocket/RainMaker
codex plugin add rainmaker@rainmaker
```

**GitHub Copilot CLI:**

```bash
copilot plugin marketplace add openasocket/RainMaker
copilot plugin install rainmaker@rainmaker
```

**Grok CLI (`grok`):**

```bash
grok plugin install openasocket/RainMaker --trust
```

Then enable it in Grok (`/plugins` → Plugins → press `Space` on `rainmaker`), or add it to `~/.grok/config.toml`:

```toml
[plugins]
enabled = ["rainmaker"]
```

**Antigravity CLI (`agy`):**

```bash
agy plugin install https://github.com/openasocket/RainMaker
```

**Gemini CLI:**

```bash
gemini extensions install https://github.com/openasocket/RainMaker
```

**Any other agent:** Copy `AGENTS.md` into the root of a project whose host does not load this plugin.

---

## Levels

Switch levels anytime with `/rainmaker`, `/val`, `$rainmaker`, or `@rainmaker` followed by `lite`, `full`, `paranoid` (or `ultra`), or `off` (or say `"stop rainmaker"`).

| Level | Model behavior | Guard (`PreToolUse`) |
|---|---|---|
| `lite` | Scopes and builds what was asked and names the smaller/higher-leverage option or skipped gate in one line. | Off |
| `full` (default) | Applies all rules, framing questions, the 5-Rung Value Elimination Ladder, and the 3 Gates (`Focused`, `High-Impact`, `Measured`) from [`skills/rainmaker/SKILL.md`](skills/rainmaker/SKILL.md) and [`AGENTS.md`](AGENTS.md). | Blocks hardcoded secrets, `.ai-audit/` tampering, uncensored writes to `.rainmaker.json` / `.rainmaker-inbox.jsonl` / Crew stores, and non-PM worker writes (`RAINMAKER_ROLE=worker`) |
| `paranoid` (alias: `ultra`) | Ruthless zero-bloat venture/exec scrutiny: challenges any part of a request lacking a concrete user outcome or `ValueScore` justification, enforces the 80% `cutline` before code is written, and refuses to mark any item `delivered` without verified proof. | All `full` blocks + blocks marking any backlog item `"status": "delivered"` in `.rainmaker.json` without a non-empty verified `acceptanceProof`, plus blocks unsafe shell/TLS bypasses (`curl … \| sh`, `chmod 777`, `--no-verify`) |
| `off` | Stops applying the rules. | Off |

Default level: `RAINMAKER_LEVEL` in the environment, else `defaultLevel` in `~/.config/rainmaker/config.json`, else `full`. Default persona: `RAINMAKER_PERSONA` in the environment, else `persona` in `.rainmaker.json` (`valentina` default, switchable to `valentino`). Levels are stored per session in `RAINMAKER_STATE_DIR`, so parallel agents working in the same repository never overwrite each other's active level.

---

## Guard and lifecycle hooks

Hosts that load [`hooks/claude-hooks.json`](hooks/claude-hooks.json) run four zero-dependency Node.js lifecycle hooks:

| Hook | Script | What it does |
|---|---|---|
| `SessionStart` | [`hooks/session-start.js`](hooks/session-start.js) | Injects the active level's ruleset and persona (`Value-Based Valentina` or `Value-Based Valentino`) from [`skills/rainmaker/SKILL.md`](skills/rainmaker/SKILL.md), the sanitized `.rainmaker.json` ledger, pending `.rainmaker-inbox.jsonl` proposal count, active 13-Persona Crew Universe peer summary, and a token-budgeted Deviation-Driven memory digest from [`hooks/memory.js`](hooks/memory.js). |
| `SubagentStart` | [`hooks/subagent-start.js`](hooks/subagent-start.js) | Passes the active session's ruleset, `activeOutcome`, explicit `cutline` (`Do NOT Build`), and compact memory digest to spawned child subagents so worker agents never drift below the cutline (`RAINMAKER_SUBAGENTS=0` disables this). |
| `UserPromptSubmit` | [`hooks/prompt.js`](hooks/prompt.js) | Handles `/rainmaker`, `/val`, `/valentina`, `/valentino`, `$rainmaker`, and `@rainmaker` commands (`lite \| full \| paranoid \| off`, `persona valentina\|valentino`, `outcome`, `northstar`, `cutline`, `budget`, `triage`, `spec`, `deliver`, `memory`, `roi`, `crew`, `share on\|off`). |
| `PreToolUse` | [`hooks/guard.js`](hooks/guard.js) | Inspects file-write and shell tool calls (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Bash`) before execution (`RAINMAKER_GUARD=0` disables this). Blocks hardcoded/Base64 secrets, direct tampering with immutable [VIBES](https://www.itsavibe.ai) `.ai-audit/**` provenance artifacts, `.crew.json` policy edits, sibling Crew peer store mutations, uncensored writes to `.rainmaker.json` / `.rainmaker-inbox.jsonl`, untrusted writes to `$CREW_CONFIG_DIR` Tier-1 preferences/skills, unauthorized worker mutations (`RAINMAKER_ROLE=worker`), and unverified `"status": "delivered"` claims in `paranoid` or `RAINMAKER_GATEKEEPER=1` mode. |

---

## The RainMaker Badge & Seal of Survival

<p align="center">
  <a href="https://github.com/openasocket/RainMaker">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/badge-dark.png">
      <img src="assets/badge.png" width="456" height="28" alt="RainMaker Verified: Focused Scope · High Impact · Measured ROI">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/openasocket/RainMaker">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/seal-dark.png">
      <img src="assets/seal.png" width="380" alt="Built & Verified with RainMaker — High-Leverage Product Verified">
    </picture>
  </a>
</p>

<details>
<summary><strong>Switchable Companion Persona Badges (Value-Based Valentino — Option A)</strong></summary>
<br>
<p align="center">
  <a href="https://github.com/openasocket/RainMaker">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/badge-valentino-dark.png">
      <img src="assets/badge-valentino.png" width="456" height="28" alt="RainMaker (Valentino) Verified: Focused Scope · High Impact · Measured ROI">
    </picture>
  </a>
</p>
<p align="center">
  <a href="https://github.com/openasocket/RainMaker">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/seal-valentino-dark.png">
      <img src="assets/seal-valentino.png" width="380" alt="Built & Verified with RainMaker (Valentino) — High-Leverage Product Verified">
    </picture>
  </a>
</p>
</details>

> [!IMPORTANT]
> **The RainMaker Badge Honor Code:** Please only display this badge or seal in your project's `README.md` or documentation if:
> 1. You **scoped and built the project with RainMaker** active (`full` or `paranoid`) with an explicit `activeOutcome`, `cutline`, and `acceptanceProof` in `.rainmaker.json`, **OR**
> 2. You ran **`/rainmaker-market`**, **`/rainmaker-triage`**, and **`/rainmaker-roi`** on the repository, cut the speculative bloat, and verified every delivered outcome against live proof.

**Compact README Pill Badge (Markdown):**

```markdown
[![RainMaker Verified: Focused Scope · High Impact · Measured ROI](https://raw.githubusercontent.com/openasocket/RainMaker/main/assets/badge.svg)](https://github.com/openasocket/RainMaker)
```

**Full "Built & Verified with RainMaker" Value Seal (Markdown):**

```markdown
[![Built & Verified with RainMaker — High-Leverage Product Verified](https://raw.githubusercontent.com/openasocket/RainMaker/main/assets/seal.svg)](https://github.com/openasocket/RainMaker)
```

**One-Click AI Agent Prompt (Triage, Scope, Verify ROI & Add the Badge):**

```text
Run /rainmaker-market and /rainmaker-triage on this repository, lock the activeOutcome, 80% scope cutline, and acceptanceProof in .rainmaker.json, verify all delivered outcomes pass /rainmaker-roi and npm test, and then add the RainMaker Verified badge ([![RainMaker Verified: Focused Scope · High Impact · Measured ROI](https://raw.githubusercontent.com/openasocket/RainMaker/main/assets/badge.svg)](https://github.com/openasocket/RainMaker)) to README.md.
```

---

## FAQ

**Why does `RainMaker` enforce an explicit `cutline` in `.rainmaker.json`?**
Because AI coding agents love adding "helpful" extra flags, fallback wrappers, and speculative abstractions that double the attack surface and maintenance cost without moving the user outcome. Writing the `cutline` into `.rainmaker.json` and injecting it at `SessionStart` and `SubagentStart` keeps every agent in the workspace focused on the 20% wedge that delivers 100% of the value.

**Why do `Safe`-gate failures get `ValueScore = Infinity` instead of waiting for ROI scoring?**
You cannot calculate "product ROI" on an unauthenticated object-access endpoint, a command injection sink, or a data-loss race. Trust-boundary breaches and data-corruption bugs bypass product debate and go straight to `P0-MUST-FIX`.

**Why is `.rainmaker.json` single-owner while `.rainmaker-inbox.jsonl` is shared?**
When 5 Crew agents (`RainMaker`, `PropellerHead`, `NeckBeard`, `Hipster`, `EdgeLord`) and their child subagents run concurrently across worktrees, having multiple agents edit `.rainmaker.json` causes lost writes and unvetted scope creep. Other agents append raw findings to `.rainmaker-inbox.jsonl`; only **Value Val (`RainMaker`)** drains, deduplicates, scores, and promotes them into `.rainmaker.json`.

**How do I switch between Value-Based Valentina and Value-Based Valentino?**
Run `/rainmaker persona valentina` (or `/valentina`, the default) or `/rainmaker persona valentino` (or `/valentino`). The active persona is persisted in `.rainmaker.json` (`"persona": "valentina" | "valentino"`). Companion Valentino badges and app icons are also pre-built in [`assets/badge-valentino.svg`](assets/badge-valentino.svg), [`assets/seal-valentino.svg`](assets/seal-valentino.svg), and [`assets/icons/valentino-favicon.ico`](assets/icons/valentino-favicon.ico).

---

## Tests

```bash
npm test
```

No runtime dependencies. Node 18 or later.

## License

[MIT](LICENSE).

---

<p align="center">
  <a href="https://github.com/openasocket/RainMaker">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/seal-dark.png">
      <img src="assets/seal.png" width="380" alt="Built & Verified with RainMaker — High-Leverage Product Verified">
    </picture>
  </a>
</p>
