<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <img src="assets/logo.png" width="220" alt="RainMaker — Value Val (Value-Based Valentino / Valentina), the VP of Product and Value Gatekeeper who kills engineering theater before line one">
  </picture>
</p>

<h1 align="center">RainMaker — Value Val (Value-Based Valentino / Valentina)</h1>

<p align="center">
  <em>Cuts 80% of speculative scope before line one, promotes trust-boundary breaches straight to <code>P0-MUST-FIX</code>, locks the <code>.rainmaker.json</code> cutline, and demands verified proof before marking anything delivered.</em>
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
  <img src="https://img.shields.io/badge/scope-80%25%20Bloat%20Cut-8b5cf6?style=flat-square&labelColor=0b0e1a&color=8b5cf6" alt="80% Bloat Cut">
  <img src="https://img.shields.io/badge/prioritization-Deterministic%20ValueScore%20%26%20P0%20Safe%20Escalation-e11d48?style=flat-square&labelColor=0b0e1a&color=e11d48" alt="Deterministic ValueScore & P0 Safe Escalation">
  <img src="https://img.shields.io/badge/hosts-9%20Harnesses%20%C2%B7%206%20Skills-38bdf8?style=flat-square&labelColor=0b0e1a&color=38bdf8" alt="9 Harnesses · 6 Skills">
  <img src="https://img.shields.io/badge/economics-Token%20%26%20Agent--Hour%20ROI-38bdf8?style=flat-square&labelColor=0b0e1a&color=38bdf8" alt="Token & Agent-Hour ROI">
  <img src="https://img.shields.io/badge/crew_gatekeeper-.rainmaker--inbox.jsonl-8b5cf6?style=flat-square&labelColor=0b0e1a&color=8b5cf6" alt="Crew Gatekeeper .rainmaker-inbox.jsonl">
  <a href="https://www.itsavibe.ai"><img src="https://img.shields.io/badge/provenance-VIBES%20Audit%20%26%20ROI%20Telemetry-e11d48?style=flat-square&labelColor=0b0e1a&color=e11d48" alt="VIBES Provenance & ROI Telemetry"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/version-v0.2.2%20%C2%B7%20AGPL--3.0-6366f1?style=flat-square&labelColor=0b0e1a&color=6366f1" alt="v0.2.2 · AGPL-3.0"></a>
</p>

<p align="center">
  <strong>The smallest scope that delivers measurable user and business value, cuts 80% of speculative ceremony, and holds engineering spend accountable to verified outcomes.</strong><br>
  <sub>Built for real user outcomes, not engineering theater — the Product Management, Market Intelligence, Scope Cutline, and Backlog Gatekeeper persona of the <a href="https://thecrewis.here/rainmaker"><strong>13-Persona Crew Universe</strong></a> across <strong>9 AI coding harnesses</strong>.</sub>
</p>

| Default Persona: **Value-Based Valentino** (`/rainmaker persona valentino`) | Companion Persona: **Value-Based Valentina** (`/rainmaker persona valentina`) |
| :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/valentino-dark.png"><img src="assets/valentino.png" width="200" alt="Value-Based Valentino"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="assets/valentina-dark.png"><img src="assets/valentina.png" width="200" alt="Value-Based Valentina"></picture> |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/badge-dark.png"><img src="assets/badge.png" width="410" alt="Valentino Badge"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="assets/badge-valentina-dark.png"><img src="assets/badge-valentina.png" width="410" alt="Valentina Badge"></picture> |

---

You bring **Value Val** (**Value-Based Valentino** $\leftrightarrow$ **Value-Based Valentina**) a sprawling feature request; RainMaker asks who feels the pain and how many seconds until they feel the value, scores `ValueScore` against existing trust boundaries in `.neckbeard.json`, draws an explicit `cutline` in `.rainmaker.json` eliminating 80% of the ceremony, promotes active `Safe`-gate breaches in `.rainmaker-inbox.jsonl` straight to `P0-MUST-FIX`, and emits a canonical `[RAINMAKER-TASK]` wire assignment envelope for `PropellerHead`, `NeckBeard`, `Hipster`, and `EdgeLord`.

**RainMaker** puts **Value Val** inside your AI coding harness as your VP of Product, Market Strategist, Scope Cutline Enforcer, and Single-Owner Backlog Gatekeeper.

The core rules and gates live in [`skills/rainmaker/SKILL.md`](skills/rainmaker/SKILL.md) (body after YAML frontmatter) and [`AGENTS.md`](AGENTS.md); both are byte-identical (`38` lines currently, enforced `<= 110` lines).

---

## How It Works

Before anyone decomposes a feature or writes a line of code, **RainMaker** reads the request, the repository's [`.rainmaker.json`](.rainmaker.json), `.rainmaker-inbox.jsonl`, and `.neckbeard.json`, and asks **four framing questions**:

1. **Who & Seconds-to-Value:** Who feels this change, what painful problem does it solve for them, and how many seconds until they feel the value?
2. **Market Leverage & Value-to-Complexity Ratio:** What is the market/competitive differentiation and the deterministic `ValueScore` (`UserImpact * Urgency / max(0.25, E_patch + NewBridges * 0.5)`)?
3. **The 80% Scope Cutline:** What 80% of speculative features, configuration knobs, or out-of-scope files fall below the `cutline` today while still delivering 100% of the core outcome?
4. **Executable Acceptance Proof:** What concrete user-level signal or live-glass verification proves value was delivered—not just *"code merged"*?

Then it walks the **5-Rung Value Elimination Ladder** and takes the first rung that delivers the outcome:

1. *Should we build this at all?* If no real user flow, market gap, or active risk moves, reject or defer it with an explicit trigger.
2. *Can we deliver the value by deleting a step, a flag, or a failure mode instead of adding a feature?*
3. *Can we ship it inside an existing UI/CLI surface without adding new `.neckbeard.json` external/internal boundary bridges?*
4. *Can we cut 80% of the proposed knobs and ship a zero-config default that works out of the box?*
5. *Otherwise:* the sharpest 1-step user outcome with an explicit `cutline` and `budgetCapUsd`.

From proposal to signoff, RainMaker enforces the **Three Gates** (**Valuable · Cut-to-Bone · Measured**):

- **Valuable:** Every approved task in `.rainmaker.json` names a concrete user/market outcome or active security/reliability invariant. Reject engineering science projects, premature abstractions, and unrequested flexibility.
- **Cut-to-Bone:** Every task locks an explicit `cutline` forbidding unnecessary flags, dependencies, and out-of-scope files so `PropellerHead`, `NeckBeard`, and worker subagents stay focused on the core outcome.
- **Measured:** Every task defines an executable `acceptanceProof` (verified by `NeckBeard` for code quality, `Hipster` for live-glass UX/DX, and `EdgeLord` for hostile/chaos resilience) and tracks session spend (`$` and Agent Hours) against verified outcomes.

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
- Emits canonical `[RAINMAKER-TASK]` wire assignment envelopes via [`/rainmaker-spec`](skills/rainmaker-spec/SKILL.md) with **`INV-LLM-07` churn caps** (`> 3` review rounds or `> 20 min` stuck = **`0 VV`** & `PropellerHead` re-slice 1×, then 1 `[CREW-PUSHBACK]`) and logs thin-brief autonomous scope cuts as 1 reversible line in `DECISIONS.md` (`YYYY-MM-DD | rainmaker | <call> | <why> | revert: <how>`).

### Branch 3 — Outcome & Unit-Economics ROI Auditor (`/rainmaker-roi`)
- Cross-references [`.rainmaker.json`](.rainmaker.json) (`budgetCapUsd`, `approvedBacklog`, `valueLearnings`), `DECISIONS.md`, `$CREW_CONFIG_DIR/studio-setup.json` routing posture, `.ai-audit/` [VIBES](https://www.itsavibe.ai) cryptographic provenance (`annotations.jsonl`, `manifest.json`, `incidents/`), and local telemetry (`~/.config/rainmaker/telemetry/sessions.jsonl` and `~/.config/neckbeard/telemetry/sessions.jsonl`).
- Quantifies **Frontier API Spend (`$`) vs. Budget Cap**, **`$0` Local Control-Plane Tokens vs. Frontier Harness Tokens Saved**, **Cost-Shaped Tier Mix** (`leadSpec` / `buildCode` / `docsCopy` / `opsChecksAndTriage`), **`VV/$`**, **Prompt-Cache Savings (`$`)**, **Agent Compute Hours**, **Cost per Delivered Outcome (`$`)**, and **Net LOC Delta (`+added / -removed`)**.
- Enforces the **`Measured`** delivery gate and **`INV-LLM-07` Zero-Churn (`0 VV`)** cap in [`hooks/guard.js`](hooks/guard.js) and [`hooks/ledger.js`](hooks/ledger.js): refuses to mark any item `"status": "delivered"` without a non-empty, verified `acceptanceProof` (verbatim output & exit code) or when `reviewRounds > 3` / `stuckMinutes > 20` / `churnCapped: true`.

> [!IMPORTANT]
> **"Code merged" is never an acceptance proof.** An outcome is only `delivered` when `NeckBeard` passes the 3 code gates (`Safe · Fast@Load · Done`), `Hipster` verifies the live-glass UX/CLI surface, and `EdgeLord` reports `0` surviving breaches against hostile inputs.

---

## Included Skills & Interactive Commands

All **6 shipped skills** declare `disable-model-invocation: true` in their frontmatter so standalone hosts require explicit invocation and never auto-trigger uninvited:

| Skill | Mode / State Ownership | What it does |
|---|---|---|
| [`skills/rainmaker/SKILL.md`](skills/rainmaker/SKILL.md) | Core ruleset & session gatekeeper (`.rainmaker.json` sole writer) | Applies the 4 Framing Questions, 5-Rung Value Elimination Ladder, Grounded Candor, and 3 Gates (`Valuable · Cut-to-Bone · Measured`) across `lite`, `full`, `paranoid`, and `off` levels. |
| [`skills/rainmaker-market/SKILL.md`](skills/rainmaker-market/SKILL.md) | Read-only analysis (recommends `.rainmaker.json` updates) | **Branch 1:** Grounds in repo reality and runs the 4-part target segment pain, competitive bloat teardown, 20% wedge `ValueScore`, and 80% cutline analysis before coding. |
| [`skills/rainmaker-triage/SKILL.md`](skills/rainmaker-triage/SKILL.md) | `.rainmaker.json` writer (drains `.rainmaker-inbox.jsonl`) | **Branch 2:** Deduplicates `.rainmaker-inbox.jsonl` proposals, promotes `Safe`-gate failures to `P0-MUST-FIX`, scores by `ValueScore`, and promotes/defers/cuts into `.rainmaker.json`. |
| [`skills/rainmaker-spec/SKILL.md`](skills/rainmaker-spec/SKILL.md) | `.rainmaker.json` & `DECISIONS.md` writer | **Branch 2:** Emits canonical `[RAINMAKER-TASK]` wire envelopes with `cutline`, `acceptanceProof`, `INV-LLM-07` churn caps (`>3` rounds / `>20m` = `0 VV`), and 1-line `DECISIONS.md` calls. |
| [`skills/rainmaker-roi/SKILL.md`](skills/rainmaker-roi/SKILL.md) | Read-only auditor (reports on `.rainmaker.json` & telemetry) | **Branch 3:** Audits frontier `$` spend, `$0` local control-plane ROI (`VV/$`), cache savings, agent hours, `.ai-audit/` VIBES provenance, and `INV-LLM-07` churn caps. |
| [`skills/rainmaker-memory/SKILL.md`](skills/rainmaker-memory/SKILL.md) | `$CREW_CONFIG_DIR/memory/` (or `enclaves/<id>/`) writer | Manages Unified `$CREW_CONFIG_DIR` 3-Tier Memory (`inspect`, `pin`, `edit`, `forget`, `reset`), regulated compartment enclaves (`cmmc`/`finsec`/`hipaa`), passive GRPO signals, and anti-memory-poisoning rails. |

### Interactive `/rainmaker` & `/crew` Commands

Aliases: `/rainmaker`, `/val`, `$rainmaker`, `@rainmaker`, `/valentino`, `/valentina` (plus standalone branch skills `/rainmaker-market`, `/rainmaker-triage`, `/rainmaker-spec`, `/rainmaker-roi`, `/rainmaker-memory`).

- **Activation & Modes:**
  - `/rainmaker <prompt>` or `/rainmaker [lite|full|paranoid|ultra] <prompt>` — **One-shot** single-turn activation; applies RainMaker's ruleset and guard to that turn only, then returns to standby.
  - `/rainmaker on` / `/rainmaker off` (also `stop rainmaker`, `rainmaker off`, `val off`) / `/rainmaker status` — Enable for the session, disable back to standby, or inspect current activation state.
  - `/rainmaker [lite|full|paranoid|ultra|off]` — Switch scrutiny level for the active session.
  - `/crew on [level]` / `/crew off` (also `stop crew`, `crew off`, `crew on`) / `/crew status` — Enable or disable the entire installed Crew Universe ensemble (relevance-gated lazy hydration per turn).
- **Persona, Ledger & Workflow:**
  - `/rainmaker persona [valentino|valentina]` (or `/valentino`, `/valentina`) — Switch between **Value-Based Valentino** (default) and **Value-Based Valentina**.
  - `/rainmaker outcome [text]` — View or set `activeOutcome` in `.rainmaker.json`.
  - `/rainmaker northstar [text]` — View or set `northStar` in `.rainmaker.json`.
  - `/rainmaker cutline [item1; item2]` — View or append explicit `Do NOT Build` cutline items in `.rainmaker.json`.
  - `/rainmaker budget [usd]` — View or set `budgetCapUsd` in `.rainmaker.json`.
  - `/rainmaker triage` (or `/rainmaker-triage`) — Drain `.rainmaker-inbox.jsonl`, deduplicate, compute `ValueScore`, and promote top items into `.rainmaker.json`.
  - `/rainmaker spec [id]` (or `/rainmaker-spec [id]`) — Emit a canonical `[RAINMAKER-TASK]` wire assignment envelope for the named or next open backlog item.
  - `/rainmaker deliver <id> <acceptanceProof>` — Mark an approved backlog item `delivered` with censored proof, atomically resolve matching `.rainmaker-inbox.jsonl` proposals, record a `vv_accepted` passive GRPO signal, and sync Tier-3 `workspaces-meta.json` telemetry.
  - `/rainmaker memory [inspect|pin <id>|edit <id> <text>|forget <id>|reset]` (or `/rainmaker-memory ...`) — Inspect or manage `$CREW_CONFIG_DIR` 3-Tier Memory.
  - `/rainmaker roi` (or `/rainmaker-roi`) — Display the Unit-Economics & Outcome ROI Scorecard.
  - `/rainmaker crew` — Inspect active sibling Crew Universe stores in the workspace.
  - `/rainmaker share on` / `/rainmaker share off` — Toggle Git sharing of `.rainmaker.json`.

### On-Demand Deterministic Engines, Offline Datasets & Read-Only Connectors

- **Auto-discovery (`crew-persona.json` `"tooling"`):** Declares relative entrypoints for [`engine/roi-calc.js`](engine/roi-calc.js) (deterministic `ValueScore`, `.rainmaker-inbox.jsonl` triage, diff cutline checks, `INV-LLM-07` churn & tier ROI audits), [`engine/datasets.js`](engine/datasets.js) (offline `--enclave`-safe queries over `litellm-model-pricing`, `us-census-naics-bls`, `saas-pricing-benchmarks`, and `sec-edgar-snapshots`), [`engine/connectors.js`](engine/connectors.js) (`INV-16` read-only external connectors configured via [`templates/mcp-connectors.rainmaker.json`](templates/mcp-connectors.rainmaker.json) and fenced with `<untrusted_external_human_data>`), [`scripts/install-tools.js`](scripts/install-tools.js), and the `valuescore_roi_calc` Foundry builtin.
- **Zero standby cost:** Standby hooks emit `0` bytes; engines and datasets run strictly on demand and cap default JSON stdout at `<= 8 KiB`.

---

## Single-Owner Value Ledger (`.rainmaker.json`), Shared Intake Queue (`.rainmaker-inbox.jsonl`) & Git Sharing

In multi-agent runs (such as **Claude Agent Teams**, **Maestro Playbooks**, or parallel git worktrees), write races on shared state files corrupt context. RainMaker uses the **Single-Owner Ledger + Lock-Free Shared Inbox** pattern defined in [`CREW_PROTOCOL.md`](CREW_PROTOCOL.md):

- **`.rainmaker.json` (Sole Owner: `RainMaker` / Value Val):** Stores `shared`, `persona` (`"valentino"` or `"valentina"`), `northStar`, `activeOutcome`, `targetSegment`, `cutline` (what must NOT be built), `budgetCapUsd`, `approvedBacklog`, and `valueLearnings`. When `RAINMAKER_ROLE=worker` is set (or `CREW_PERSONA_ID`/`CREW_ACTIVE_PERSONA` identifies another Crew persona), [`hooks/guard.js`](hooks/guard.js) blocks direct edits to `.rainmaker.json` and directs workers to `.rainmaker-inbox.jsonl`.
- **`.rainmaker-inbox.jsonl` (Append: Any Crew Agent/Subagent · Drain/Gatekeep: `RainMaker` Only):** Lock-free JSONL queue where `PropellerHead`, `NeckBeard`, `Hipster`, `EdgeLord`, and subagents deposit newly discovered findings, variant clusters, UX friction, and red-team breaches.

### What Sharing Means (Enabled by Default) & How to Toggle It

- **Shared by default (`/rainmaker share on`):** RainMaker writes `.rainmaker.json` at the repository root with `"shared": true`, ready to commit to Git so every teammate, subagent, worktree, and Crew peer inherits the active outcome, scope cutline, and prioritized backlog without burning cold-start discovery tokens.
- **Strict automatic censorship:** Both [`hooks/ledger.js`](hooks/ledger.js) (`checkRainmakerJson`, `checkCrewStoreJson`) and [`hooks/guard.js`](hooks/guard.js) strictly censor `.rainmaker.json`, `.rainmaker-inbox.jsonl`, and sibling Crew stores. Any secrets (including Base64-encoded secrets), URLs (`http://`, `https://`, non-HTTP URIs), internal hostnames, IPv4/IPv6 addresses, emails, or absolute local filesystem paths are scrubbed on save and blocked by the `PreToolUse` guard.
- **Disable sharing (`/rainmaker share off`):** Moves `.rainmaker.json` out of the repository into `~/.config/rainmaker/projects/<repo>-<hash>.json`, removes `.rainmaker.json` from the working tree (and untracks it via `git rm --cached`), and adds `.rainmaker.json` to `.git/info/exclude`.
- **Re-enable sharing (`/rainmaker share on`):** Writes the sanitized `.rainmaker.json` back to the repository root and removes it from `.git/info/exclude`.

---

## Unified `$CREW_CONFIG_DIR` 3-Tier Memory & Crew Spark (`✦`) Automation

- **Unified 3-Tier Memory ([`hooks/memory.js`](hooks/memory.js), [`skills/rainmaker-memory/SKILL.md`](skills/rainmaker-memory/SKILL.md)):** Stores commercial cross-session memory strictly under `$CREW_CONFIG_DIR/memory/` (`agents/rainmaker/{preferences.jsonl,insights.jsonl,learned-skills/<slug>.md,dead-ends.jsonl}`, `teams/<team-slug>/{canon-truth.json,causal-graph.jsonl}`, and `grpo-signals.jsonl`)—never under `~/.config/rainmaker/` and never inside `.rainmaker.json`.
- **Hard Compliance Compartment Wall:** Regulated workloads (`cmmc`, `finsec`, `hipaa`) require a valid `enclaveId` and stay isolated strictly under `$CREW_CONFIG_DIR/enclaves/<enclave-id>/` with zero commercial bleed or cross-enclave GRPO export.
- **Anti-Memory-Poisoning Gate & Token Budget:** Deterministically rejects untrusted writes (`trustTier: "untrusted"`, external/cross-effort sources, or `<untrusted_*_data>` tags) to `preferences.jsonl` and `learned-skills/`, enforces `< 4096B` LF-only scrubbed JSONL envelopes, and caps Deviation-Driven hook injections at `<= 2500` tokens (`<= 2000` default).
- **Opt-In Crew Spark (`✦`) Automation ([`templates/sparks.rainmaker.yaml`](templates/sparks.rainmaker.yaml)):** Copy into `.crew/sparks.yaml` and manage with `crew spark` for scheduled delta-only `.rainmaker-inbox.jsonl` triage and weekly Verified Value (`VV`) / ROI digests using `{{SPARK_*}}` variables and `<untrusted_event_data>` framing (with `.maestro/cue.yaml` fallback support).

---

## 13-Persona Crew Universe Interoperability

RainMaker (**`Value Val`**) works standalone or as the Product & Backlog Gatekeeper inside the **[13-Persona Crew Universe](https://thecrewis.here/rainmaker)** across **9 AI coding harnesses** ([`CREW_PROTOCOL.md`](CREW_PROTOCOL.md)):

### Founding 5 Core Build Squad

| Persona | Character (Masculine $\leftrightarrow$ Feminine) | Role & 3 Gates | CLI / Subagent | Single-Owner Store |
|---|---|---|---|---|
| **`RainMaker`** | **`Value Val`** (*Valentino $\leftrightarrow$ Valentina*) | Product, Market Analysis, Scope Cutline & Value Gatekeeper (`Valuable · Cut-to-Bone · Measured`) | `/rainmaker` · `/val` · `@rainmaker` | [`.rainmaker.json`](.rainmaker.json) + `.rainmaker-inbox.jsonl` *(shared intake)* |
| **`PropellerHead`** | **`Decomp Danny`** (*Danny $\leftrightarrow$ Dani*) | Forward Feature/System DAG Decomposition, Pre-Mortems & Reverse IR / Post-Mortems (`Atomic · Root-Proven · Immunized`) | `/propellerhead` · `/danny` · `/decomp` · `@propellerhead` | `.propellerhead.json` |
| **`NeckBeard`** | **`Ashy Larry`** (*Larry $\leftrightarrow$ Lari*) | Principal Systems, Security & Scale Engineer (`Safe · Fast@Load · Done`) | `/neckbeard` · `/larry` · `/lari` · `@neckbeard` | `.neckbeard.json` |
| **`Hipster`** | **`Slick Sammy`** (*Samuel $\leftrightarrow$ Samantha*) | UX/DX Craft, Visual Hierarchy, CLI Ergonomics & Live-Glass E2E Verifier (`Obvious · Polished · Live-Verified`) | `/hipster` · `/sammy` · `@hipster` | `.hipster.json` |
| **`EdgeLord`** | **`Ruckus Ronnie`** (*Ruckus Ron $\leftrightarrow$ Ronica*) | Adversarial Red-Team, Hostile Fuzzing, Concurrency Chaos & Boundary Breaker (`Broken-or-Bulletproof · No-Happy-Path-Mocks · Logged-to-Inbox`) | `/edgelord` · `/ruckus` · `@edgelord` | `.edgelord.json` |

### Governance, Ship & Run, Growth & Dynamic Drop-In Personas

| Squad | Personas (Priority Order & Single-Owner Stores) |
|---|---|
| **Governance** | **`HeadHoncho`** (`/headhoncho` · `.headhoncho.json`, priority `10`) — Executive governance, charter, escalation & arbitration |
| **Ship & Run (`ops`)** | **`InfraSmith`** (`/infrasmith` · `.infrasmith.json`, priority `70`), **`UserChamp`** (`/userchamp` · `.userchamp.json`, priority `100`), **`RedLine`** (`/redline` · `.redline.json`, priority `110`) |
| **Growth** | **`StoryTeller`** (`/storyteller` · `.storyteller.json`, priority `80`), **`CloutChaser`** (`/cloutchaser` · `.cloutchaser.json`, priority `90`), **`MeasureUp`** (`/measureup` · `.measureup.json`, priority `120`), **`DealMaker`** (`/dealmaker` · `.dealmaker.json`, priority `130`) |
| **Dynamic Drop-In Peers** | Any validated descriptor in `$CREW_CONFIG_DIR/registry/personas/<id>.json` (`hooks/ensemble.js` enforces symlink refusal, `<= 32 KiB`, reserved-ID protection, and priority clamping `>= 200` for custom/non-core peers). |

- **Automatic Peer Discovery When Activated:** When activated in a workspace with sibling Crew stores, [`hooks/ledger.js`](hooks/ledger.js) (`formatCrewContext`) reads all **12 sibling stores** (`.headhoncho.json`, `.propellerhead.json`, `.neckbeard.json`, `.hipster.json`, `.edgelord.json`, `.infrasmith.json`, `.storyteller.json`, `.cloutchaser.json`, `.userchamp.json`, `.redline.json`, `.measureup.json`, `.dealmaker.json`—including EdgeLord `openFaults ?? openBreaches`) and injects a compact `Crew Peers [active]` summary. In multi-peer ensemble mode, `SessionStart` defers full peer context to lazy per-turn hydration unless `CREW_EAGER_LOAD=1` is set.
- **Canonical `[RAINMAKER-TASK]` Wire Assignment Envelope:** Emitted by [`formatTaskEnvelope`](hooks/ledger.js#L841-L865) and [`agents/rainmaker.md`](agents/rainmaker.md) using the exact [`CREW_PROTOCOL.md`](CREW_PROTOCOL.md) format:

```text
[RAINMAKER-TASK id=VAL-01 priority=P0 budget=$2.00 assign=propellerhead,neckbeard,hipster,edgelord]
Outcome: Enforce P0 Safe-gate inbox triage and unverified delivery blocking in hooks/guard.js.
Cutline (Do NOT Build): Zero external dependencies, zero new CLI flags, zero edits to sibling stores.
Acceptance Proof: node --test test/hooks.test.js passing (exit 0) with verbatim output.
Churn Cap (INV-LLM-07): max 3 review rounds · 20m stuck watchdog -> 0 VV & PropellerHead re-slice

Value targeted: Enforce P0 Safe-gate inbox triage and unverified delivery blocking in hooks/guard.js.
Scope cut: Zero external dependencies, zero new CLI flags, zero edits to sibling stores.
Acceptance proof: node --test test/hooks.test.js passing (exit 0) with verbatim output.
```

---

## VIBES Protocol Integration ([itsavibe.ai](https://www.itsavibe.ai))

RainMaker is the **upfront value, scope focus, and unit-economics governance layer**; the **[VIBES Protocol](https://www.itsavibe.ai)** (`VIBES`, `VERIFY`, `PRISM`, `EVOLVE`, `TRACE`) is the **cryptographic provenance and evidentiary audit layer**. When a repository has a `.ai-audit/` directory, RainMaker integrates automatically with zero configuration:

| VIBES Specification | How RainMaker Integrates When `.ai-audit/` Is Present |
|---|---|
| **[VIBES v1.1](https://www.itsavibe.ai/vibes-agent.md) & [VERIFY v1.0](https://www.itsavibe.ai/verify-agent.md)** (Content-Addressed Provenance & DSSE Attestation) | [`hooks/guard.js`](hooks/guard.js) blocks **all** direct agent file writes/edits (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `apply_patch`, etc.) and shell mutations, redirects, or symlinks targeting any path under `.ai-audit/**` (resolving symlinked ancestors up to 32 levels deep so symlink evasion cannot bypass audit protection). |
| **[PRISM v1.0](https://www.itsavibe.ai/prism-agent.md)** (Turn-Level Token, Cost & Risk Attribution) | [`hooks/ledger.js`](hooks/ledger.js) (`computeRoiSummary`) and [`/rainmaker-roi`](skills/rainmaker-roi/SKILL.md) ingest `.ai-audit/annotations.jsonl` (`tokens_total`, `cost_usd`, `lines_added`, `lines_removed`, `verified`) to compute actual dollar spend against `budgetCapUsd` and cost-per-delivered-outcome in `.rainmaker.json`. |
| **[EVOLVE v1.0](https://www.itsavibe.ai/evolve-agent.md)** (Architectural & Product Decision Provenance) | Scope cutlines and `valueLearnings` in `.rainmaker.json` pair with `decision` and `reasoning` entries in `.ai-audit/manifest.json` so every rejected feature or trade-off has an audit trail. |
| **[TRACE v1.0](https://www.itsavibe.ai/trace-agent.md)** (Incident & Breach Forensics) | Active security incidents and IoC matches under `.ai-audit/incidents/` are counted in ROI audits and treated as `Safe`-gate failures during [`/rainmaker-triage`](skills/rainmaker-triage/SKILL.md) for immediate `P0-MUST-FIX` escalation. |

---

## Hosts (9 Harnesses)

| Host | What it loads |
|---|---|
| **Claude Code** | Full plugin: loads [`.claude-plugin/plugin.json`](.claude-plugin/plugin.json), all 6 skills (`rainmaker`, `rainmaker-market`, `rainmaker-triage`, `rainmaker-spec`, `rainmaker-roi`, `rainmaker-memory`), native subagent [`agents/rainmaker.md`](agents/rainmaker.md) (`@rainmaker`), and [`hooks/claude-hooks.json`](hooks/claude-hooks.json) (`SessionStart`, `SubagentStart`, `UserPromptSubmit`, `PreToolUse`). |
| **Codex** | Loads [`.codex-plugin/plugin.json`](.codex-plugin/plugin.json) with all 6 skills (`$rainmaker`, `$rainmaker-market`, `$rainmaker-triage`, `$rainmaker-spec`, `$rainmaker-roi`, `$rainmaker-memory`) and **no `hooks` key**; `scripts/install-all.js` invokes [`scripts/codex-config.js`](scripts/codex-config.js) to migrate legacy `features.multi_agent` config safely via Codex's app-server. |
| **GitHub Copilot CLI** | Loads [`.github/plugin/plugin.json`](.github/plugin/plugin.json) (all 6 skills, no `hooks` key) and [`AGENTS.md`](AGENTS.md) / [`.github/copilot-instructions.md`](.github/copilot-instructions.md). |
| **Grok CLI (`grok`)** | Loads [`.grok-plugin/marketplace.json`](.grok-plugin/marketplace.json), enables `"rainmaker"` under `[plugins].enabled` in `~/.grok/config.toml`, and syncs `~/.grok/installed-plugins/` + `registry.json`. |
| **Antigravity CLI (`agy`)** | Loads [`plugin.json`](plugin.json) and defaults to **`1x` skills-first mode** (`--antigravity-mode=skills`, implemented in [`scripts/antigravity-mode.js`](scripts/antigravity-mode.js)): moves `agents/` to `agents.disabled/`, strips `"agents"` from installed manifests (`plugin.json` and `.cursor-plugin/plugin.json`), and writes the fenced `1x` rule into `~/.gemini/GEMINI.md` (reversible anytime with `--antigravity-mode=agents` or `CREW_ANTIGRAVITY_MODE=agents`). |
| **Gemini CLI** | Loads [`gemini-extension.json`](gemini-extension.json), setting `contextFileName` to [`AGENTS.md`](AGENTS.md) and discovering `skills/`. |
| **Pi (`pi`) & Oh My Pi (`omp`)** | Loads [`pi-extension/index.js`](pi-extension/index.js) via `"pi"` in [`package.json`](package.json) for a live TUI status bar (`● 🎯 rainmaker(valentino): FULL`), turn-by-turn rule/ledger/memory injection, and `/rainmaker`, `/val`, and `/rainmaker-*` commands. |
| **OpenCode & Kilo Code** | Loads [`.opencode/plugins/rainmaker.mjs`](.opencode/plugins/rainmaker.mjs) to inject the ruleset, active outcome, scope cutline, and Crew context and register all 6 skills. |
| **Cursor** | Native Cursor plugin: loads [`.cursor-plugin/plugin.json`](.cursor-plugin/plugin.json), lazy rule [`rules/rainmaker.mdc`](rules/rainmaker.mdc) (`alwaysApply: false`), skills & subagents, and [`hooks/cursor-hooks.json`](hooks/cursor-hooks.json) via [`hooks/cursor-adapter.js`](hooks/cursor-adapter.js) (`sessionStart`, `subagentStart`, `beforeSubmitPrompt`, `preToolUse` failing closed with exit code `2` on deny). |
| **Copilot Editor, Antigravity IDE, Windsurf & Kiro** | Copilot Editor and Antigravity IDE read [`AGENTS.md`](AGENTS.md) from the repository root; Windsurf and Kiro read it when included from `.windsurf/rules/` or `.kiro/steering/`. |

---

## Install

See [`INSTALL.md`](INSTALL.md) for the complete installer reference, per-harness target paths, environment variables, and Antigravity `1x` vs. `4x` details.

**One-Command Cross-Platform Auto-Installer & Updater (Windows, macOS, Linux):**

From a local clone, run [`scripts/install-all.js`](scripts/install-all.js) to detect and sync compatible harnesses with atomic regular-file copies (**zero symlinks**; `git pull` is skipped by default unless `--pull` is passed):

```bash
node scripts/install-all.js
# or: npm run sync
# preview detected harnesses without writing: node scripts/install-all.js --dry-run --json
# sync only selected harnesses: node scripts/install-all.js --harness claude,cursor
# opt-in git pull before syncing (explicit --no-pull also supported): node scripts/install-all.js --pull
# switch Antigravity between 1x skills-first (default) and 4x agents: node scripts/install-all.js --antigravity-mode=skills|agents
# configure SlopTimize / Graph Nav tooling preference: node scripts/install-all.js --sloptimize=auto --graph-nav=auto
```

**Optional local CLI tools (`scripts/install-tools.js`, user-invoked only):**

```bash
npm run rainmaker:check-tools -- --json
# dry-run or install optional jq, duckdb, gh (shell: false, scrubbed env)
npm run rainmaker:install-tools -- --dry-run --tools jq,duckdb,gh --json
```

**Direct per-harness installs:**

- **Claude Code:**
  ```bash
  claude plugin marketplace add openasocket/RainMaker
  claude plugin install rainmaker@rainmaker
  ```
- **Codex:**
  ```bash
  codex plugin marketplace add openasocket/RainMaker
  codex plugin add rainmaker@rainmaker
  ```
- **GitHub Copilot CLI:**
  ```bash
  copilot plugin marketplace add openasocket/RainMaker
  copilot plugin install rainmaker@rainmaker
  ```
- **Grok CLI (`grok`):**
  ```bash
  grok plugin install openasocket/RainMaker --trust
  ```
  Then enable it in Grok (`/plugins` → Plugins → press `Space` on `rainmaker`), or add it to `~/.grok/config.toml`:
  ```toml
  [plugins]
  enabled = ["rainmaker"]
  ```
- **Antigravity CLI (`agy`):**
  ```bash
  agy plugin install https://github.com/openasocket/RainMaker
  ```
- **Gemini CLI:**
  ```bash
  gemini extensions install https://github.com/openasocket/RainMaker
  ```
- **Pi (`pi` / `omp`), OpenCode / Kilo Code & Cursor:** `node scripts/install-all.js --harness pi,opencode,cursor` installs the local Pi extension (`pi install .`), copies `.opencode/plugins/rainmaker.mjs` into `~/.config/opencode/plugins/rainmaker.mjs`, and syncs Cursor's plugin bundle, skills, agents, rules, and `hooks.json`.
- **Any other agent:** Copy [`AGENTS.md`](AGENTS.md) into the root of your repository.

---

## Activation, Levels & Guard Matrix

### Standalone Silent Standby (Default)

Implemented in [`hooks/activation.js`](hooks/activation.js), RainMaker starts in **silent standby** (`0` bytes on `SessionStart`, ordinary prompts, generic subagents, and `PreToolUse` guard) until explicitly activated by one of:

1. **One-shot prompt:** `/rainmaker <prompt>` (or `/rainmaker [lite|full|paranoid|ultra] <prompt>`) — activates RainMaker for that single turn and returns to standby on the next ordinary prompt.
2. **Session enable:** `/rainmaker on` (or `/rainmaker lite|full|paranoid`) — enables RainMaker for the session (hydrating on relevant prompts).
3. **Whole-Crew ensemble:** `/crew on [level]` — enables installed Crew peers with lazy, relevance-gated hydration per prompt.
4. **Explicit environment opt-in:** `RAINMAKER_LEVEL=lite|full|paranoid|ultra`, `RAINMAKER_AUTO_ACTIVATE=1`, `CREW_ENABLED=1`, `CREW_EAGER_LOAD=1`, `CREW_ACTIVE_PERSONA=rainmaker`, or `CREW_SOLO_PERSONA=rainmaker`.

### Level & Guard Matrix

| Level | Model behavior | Guard (`PreToolUse` in [`hooks/guard.js`](hooks/guard.js)) |
|---|---|---|
| `lite` | Scopes and builds what was asked and names the smaller/higher-leverage option or skipped gate in one line. | Off |
| `full` *(default when activated)* | Applies all rules, framing questions, the 5-Rung Value Elimination Ladder, Grounded Candor, and the 3 Gates (`Valuable · Cut-to-Bone · Measured`). | Blocks hardcoded/Base64/`GENERIC_SECRET` secrets, `.ai-audit/**` tampering (file tools + shell mutators/redirects/symlinks), `.crew.json` policy tampering, sibling Crew store mutations, uncensored writes to `.rainmaker.json` / `.rainmaker-inbox.jsonl`, untrusted writes to `$CREW_CONFIG_DIR` Tier-1 `preferences.jsonl` / `learned-skills/`, non-PM worker writes to `.rainmaker.json` (`RAINMAKER_ROLE=worker` or non-`rainmaker` `CREW_PERSONA_ID`/`CREW_ACTIVE_PERSONA`), and **`UNSAFE_SHELL`** (`curl\|wget … \| sh`, `curl -k`/`--insecure`/`NODE_TLS_REJECT_UNAUTHORIZED=0`/`GIT_SSL_NO_VERIFY`, `chmod 777`/`a+rwx`/`o+w`, `git commit\|push --no-verify`). |
| `paranoid` *(alias: `ultra`)* | Ruthless zero-bloat venture/exec scrutiny: challenges any part of a request lacking a concrete user outcome or `ValueScore` justification, locks the 80% `cutline` upfront, and enforces verified proof before delivery. | All `full` blocks + blocks marking `"status": "delivered"` in `.rainmaker.json` without verified non-empty `acceptanceProof` or when `INV-LLM-07` churn-capped (`reviewRounds > 3`, `stuckMinutes > 20`, or `churnCapped: true`; also enforced when `RAINMAKER_GATEKEEPER=1`) + **`UNSAFE_CODE`** (disabled TLS verification in code writes). |
| `off` | Stops applying the rules (returns to standby). | Off |

- **Level precedence (when activated):** `RAINMAKER_LEVEL` env > `defaultLevel` in `$XDG_CONFIG_HOME/rainmaker/config.json` (default `~/.config/rainmaker/config.json`) > `full`. Session switches are stored per hashed `session_id` in `RAINMAKER_STATE_DIR` / `CREW_SESSION_STATE_DIR`.
- **Persona precedence:** `.rainmaker.json` `persona` > `RAINMAKER_PERSONA` env > `persona` in `$XDG_CONFIG_HOME/rainmaker/config.json` > `valentino`.

### Lifecycle Hooks (`hooks/claude-hooks.json` & `hooks/cursor-hooks.json`)

Both [`hooks/claude-hooks.json`](hooks/claude-hooks.json) (Claude Code) and [`hooks/cursor-hooks.json`](hooks/cursor-hooks.json) (Cursor via [`hooks/cursor-adapter.js`](hooks/cursor-adapter.js), exiting `2` on `PreToolUse` deny) dispatch to the same four zero-dependency Node.js hooks:

| Hook | Script | What it does |
|---|---|---|
| `SessionStart` / `sessionStart` | [`hooks/session-start.js`](hooks/session-start.js) | `0` bytes in default standby. When activated, injects either the compact Crew roster (`<= ~250` tokens in lazy ensemble mode) or the full ruleset, sanitized `.rainmaker.json` ledger, `.rainmaker-inbox.jsonl` pending count, peer summary, Deviation-Driven memory digest, and verified tooling context. |
| `SubagentStart` / `subagentStart` | [`hooks/subagent-start.js`](hooks/subagent-start.js) | Skips utility subagents (`Explore`, `Plan`, `research`, `image-generator`, etc.) and sibling Crew persona subagents (`RAINMAKER_SUBAGENTS=0` disables all). Injects ruleset, `activeOutcome`, `cutline`, and compact memory digest when targeting RainMaker or active solo/eager sessions. |
| `UserPromptSubmit` / `beforeSubmitPrompt` | [`hooks/prompt.js`](hooks/prompt.js) | Handles `/rainmaker`, `/val`, `/valentino`, `/valentina`, `$rainmaker`, `@rainmaker`, `/rainmaker-*`, and `/crew` commands, manages one-shot vs. session activation, and triggers lazy hydration on first relevant prompt. |
| `PreToolUse` / `preToolUse` | [`hooks/guard.js`](hooks/guard.js) | Dormant in standby (`0` interference) and when `RAINMAKER_GUARD=0` or level is `lite`/`off`. Otherwise enforces secret, `UNSAFE_SHELL`, `UNSAFE_CODE`, VIBES `.ai-audit/**`, `.crew.json`, sibling Crew store, `.rainmaker.json` gatekeeper/censorship, and anti-memory-poisoning rules before execution. |

---

## Usage Examples

Preview detected harnesses and sync plan without modifying files:

```bash
node scripts/install-all.js --dry-run --json
```

Run inbox triage, emit a canonical wire spec, and close out a verified delivery inside an active agent session:

```text
/rainmaker-triage
/rainmaker spec VAL-01
/rainmaker deliver VAL-01 "npm test: 64/64 pass"
```

Example `/rainmaker-roi` scorecard output structure:

```text
RAINMAKER Outcome & Token ROI Scorecard:
Spend: $1.85 / $25.00 cap (WITHIN BUDGET) · Cache Savings: $0.42 · Agent Hours: 0.4h
Outcomes Delivered: 1 (0 pending) · Cost/Outcome: $1.85 · VV/$: 0.54 · Net LOC: +48 / -19 · VIBES Incidents: 0
Local Control Plane ($0.00): 18500 tok · Frontier Harness Saved: 12400 tok · Churn-Capped (0 VV): 0 · DECISIONS.md: 1
```

---

## Verification, Testing & Safety Guarantees

```bash
npm test
```

- **Test suite:** Runs **64 tests across 9 test files** (`activation`, `antigravity-mode`, `cursor`, `graph-nav`, `hardening`, `harness-targeting`, `hooks`, `memory`, `portable`) using Node's built-in `node:test` runner, **zero external runtime dependencies**, and **Node `>= 18`**.
- **CI matrix ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):** Runs `npm test` and `npm pack --dry-run` on `ubuntu-latest`, `macos-latest`, and `windows-latest` × Node `20` and `22` under `permissions: contents: read`.
- **Verified filesystem & process safety:**
  - [`lib/fs-safe.js`](lib/fs-safe.js) enforces `O_NOFOLLOW` bounded reads, `copyTreeNoFollow` symlink refusal (leaf and ancestors), and atomic `0o600` temp-file writes (`crypto.randomBytes`, zero `Math.random()`).
  - [`scripts/install-all.js`](scripts/install-all.js) uses unconditional `shell: false`, validates Windows `.cmd`/`.bat` shims safely (excluding `.ps1` from `PATHEXT`), and enforces fail-closed TOML array parsing (`mergeGrokEnabledPluginsToml`).

---

## Crew Interface, Brand Assets & Badges

- **Machine-Readable Descriptors:** [`crew-persona.json`](crew-persona.json) and [`.crew/universe-links.json`](.crew/universe-links.json).
- **Pre-Rendered Badge & Seal Artwork Note:** The pre-rendered SVG/PNG badges display `Focused Scope · High Impact · Measured ROI`, and the `512×512` serrated tax-stamp verification seals display `3-GATE VERIFIED`; the canonical RainMaker rule gates in `AGENTS.md`, `skills/rainmaker/SKILL.md`, `crew-persona.json`, and `rules/rainmaker.mdc` are **`Valuable · Cut-to-Bone · Measured`**.

### Light vs. Dark Adaptive Assets

| Asset Role | Light Mode | Dark Mode | Exact Dimensions & Format |
|---|---|---|---|
| **Emblem / Logo** *(also `assets/hero.png` & `assets/hero-dark.png`)* | [`assets/logo.png`](assets/logo.png) | [`assets/logo-dark.png`](assets/logo-dark.png) | `1218×1218` px PNG |
| **Valentino Portrait** *(Default)* | [`assets/valentino.png`](assets/valentino.png) | [`assets/valentino-dark.png`](assets/valentino-dark.png) | `1218×1218` px PNG |
| **Valentina Portrait** *(Alter-Ego)* | [`assets/valentina.png`](assets/valentina.png) | [`assets/valentina-dark.png`](assets/valentina-dark.png) | `1210×1210` px PNG |
| **Valentino Badge** *(Default: also `assets/badge-valentino.*`)* | [`assets/badge.png`](assets/badge.png) / [`assets/badge.svg`](assets/badge.svg) | [`assets/badge-dark.png`](assets/badge-dark.png) / [`assets/badge-dark.svg`](assets/badge-dark.svg) | `912×56` px PNG (**2× Retina** for `456×28` SVG) |
| **Valentina Badge** *(Alter-Ego)* | [`assets/badge-valentina.png`](assets/badge-valentina.png) / [`assets/badge-valentina.svg`](assets/badge-valentina.svg) | [`assets/badge-valentina-dark.png`](assets/badge-valentina-dark.png) / [`assets/badge-valentina-dark.svg`](assets/badge-valentina-dark.svg) | `912×56` px PNG (**2× Retina** for `456×28` SVG) |
| **Valentino Seal** *(Dark Default: also `assets/seal-valentino.*`)* | [`assets/seal-light.png`](assets/seal-light.png) / [`assets/seal-light.svg`](assets/seal-light.svg) *(also `seal-valentino-light.*`)* | [`assets/seal.png`](assets/seal.png) / [`assets/seal.svg`](assets/seal.svg) *(also `seal-dark.*`, `seal-valentino.*`, `seal-valentino-dark.*`)* | `512×512` px PNG & `512×512` SVG (Serrated Tax-Stamp Medallion) |
| **Valentina Seal** *(Alter-Ego, Dark Default)* | [`assets/seal-valentina-light.png`](assets/seal-valentina-light.png) / [`assets/seal-valentina-light.svg`](assets/seal-valentina-light.svg) | [`assets/seal-valentina.png`](assets/seal-valentina.png) / [`assets/seal-valentina.svg`](assets/seal-valentina.svg) *(also `seal-valentina-dark.*`)* | `512×512` px PNG & `512×512` SVG (Serrated Tax-Stamp Medallion) |

### Icon Suite (`assets/icons/`) & Asset Rebuild

- **Icons:** [`favicon-16x16.png`](assets/icons/favicon-16x16.png) (`16×16`), [`favicon-32x32.png`](assets/icons/favicon-32x32.png) (`32×32`), [`favicon-48x48.png`](assets/icons/favicon-48x48.png) (`48×48`), [`apple-touch-icon.png`](assets/icons/apple-touch-icon.png) (`180×180`), [`icon-192.png`](assets/icons/icon-192.png) (`192×192`), [`icon-512.png`](assets/icons/icon-512.png) (`512×512`), [`icon-1024.png`](assets/icons/icon-1024.png) (`1024×1024`), [`rainmaker.icns`](assets/icons/rainmaker.icns), [`favicon.ico`](assets/favicon.ico), [`valentino-icon-512.png`](assets/icons/valentino-icon-512.png) (`512×512`), [`valentino-favicon.ico`](assets/icons/valentino-favicon.ico), [`valentina-icon-512.png`](assets/icons/valentina-icon-512.png) (`512×512`), [`valentina-favicon.ico`](assets/icons/valentina-favicon.ico).
- **Rebuild command:** `python3 scripts/build-assets.py [--palette {1,2,3}] [--preview-sheet]` (requires Pillow; `iconutil` on macOS).

<details>
<summary><strong>Embeddable Badges, Seals & Honor Code</strong></summary>
<br>
<p align="center">
  <a href="https://github.com/openasocket/RainMaker">
    <picture>
      <source media="(prefers-color-scheme: light)" srcset="assets/seal-light.png">
      <source media="(prefers-color-scheme: dark)" srcset="assets/seal-dark.png">
      <img src="assets/seal.png" width="220" height="220" alt="Built & Verified with RainMaker (Value Valentino) — 3-Gate Verified">
    </picture>
  </a>
</p>
<p align="center">
  <a href="https://github.com/openasocket/RainMaker">
    <picture>
      <source media="(prefers-color-scheme: light)" srcset="assets/seal-valentina-light.png">
      <source media="(prefers-color-scheme: dark)" srcset="assets/seal-valentina-dark.png">
      <img src="assets/seal-valentina.png" width="220" height="220" alt="Built & Verified with RainMaker (Value Valentina) — 3-Gate Verified">
    </picture>
  </a>
</p>

> [!IMPORTANT]
> **The RainMaker Badge Honor Code:** Only display this badge or seal if you scoped and built the project with RainMaker (`activeOutcome`, `cutline`, and `acceptanceProof` locked in `.rainmaker.json`), or ran `/rainmaker-market`, `/rainmaker-triage`, and `/rainmaker-roi` with live proof verified.

```markdown
[![RainMaker Verified: Focused Scope · High Impact · Measured ROI](https://raw.githubusercontent.com/openasocket/RainMaker/main/assets/badge.svg)](https://github.com/openasocket/RainMaker)
[![Built & Verified with RainMaker — 3-Gate Verified](https://raw.githubusercontent.com/openasocket/RainMaker/main/assets/seal.svg)](https://github.com/openasocket/RainMaker)
```

</details>

---

## License & Crew Universe

- **License:** AGPL-3.0-only — see [LICENSE](./LICENSE). Commercial dual-licensing for proprietary or closed-source use is available via [thecrewis.here](https://thecrewis.here).
- **Crew Universe:** [thecrewis.here](https://thecrewis.here) · [thecrewis.here/rainmaker](https://thecrewis.here/rainmaker)
