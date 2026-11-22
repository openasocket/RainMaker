# RainMaker — Value-Based Valentino / Valentina (`Value Val`)

> **The smallest scope that delivers measurable user and business value, cuts 80% of speculative ceremony, and holds engineering spend accountable to verified outcomes.**

**`RainMaker`** is the Product Management, Market Intelligence, Scope Cutline, and Value Gatekeeper agent framework in the **5-Character Crew** (`RainMaker` · `PropellerHead` · `NeckBeard` · `Hipster` · `EdgeLord`).

- **Character:** **`Value Val`** (Switchable persona: **Value-Based Valentino** $\leftrightarrow$ **Value-Based Valentina**)
- **CLI Commands & Subagent:** `/rainmaker` · `/val` · `/rainmaker-market` · `/rainmaker-triage` · `/rainmaker-roi` · `@rainmaker`
- **Single-Owner Repo Store:** **`.rainmaker.json`** *(PM-Gatekept Value Ledger — protected by `PreToolUse` guard)*
- **Shared Multi-Agent Intake Queue:** **`.rainmaker-inbox.jsonl`** *(Append-only proposal queue where `PropellerHead`, `NeckBeard`, `Hipster`, and `EdgeLord` deposit findings, variants, UX friction, and red-team breaches for `Value Val` to triage)*

---

## 1. The 3 Branches of `RainMaker` (`Value Val`)

1. **Branch 1 — Market, User & Competitive Intelligence (`/rainmaker-market`):**
   - Validates who the target user is, what painful problem exists, how competitors fail or overcomplicate it, and where the highest-leverage differentiation lives.
   - Prevents engineering from building solutions in search of a problem.
2. **Branch 2 — Scope Cutline & Shared Inbox Gatekeeping (`/rainmaker`, `/rainmaker-triage`):**
   - Drains `.rainmaker-inbox.jsonl` (proposals submitted by `NeckBeard`, `PropellerHead`, `Hipster`, `EdgeLord`, or subagents).
   - Scores every feature and non-P0 remediation by:
     $$\text{ValueScore} = \frac{\text{UserImpact (1-10)} \times \text{Urgency (1-10)}}{\text{E\_patch (Hours)} + \text{NewBoundaryComplexity}}$$
   - Automatically promotes any **Safe** gate failure (trust-boundary breach or data-loss risk) to `P0 Must Fix`.
   - Draws an explicit **Scope Cutline** (`cutline` in `.rainmaker.json`): the 80% of knobs, flags, premature abstractions, and out-of-scope files that `NeckBeard` and `PropellerHead` are forbidden from building.
3. **Branch 3 — Outcome & Unit-Economics ROI (`/rainmaker-roi`):**
   - Cross-references `~/.config/neckbeard/telemetry/sessions.jsonl` and `.ai-audit/` VIBES provenance against `.rainmaker.json` to quantify **API Spend ($), Prompt-Cache Savings ($), and Agent Compute Hours vs. Wall-Clock Hours** per delivered user outcome.
   - Refuses to mark an item `status: "delivered"` in `.rainmaker.json` until `NeckBeard` (3 Gates), `Hipster` (Live-Glass UX/DX proof), and `EdgeLord` (Hostile/Chaos verification) pass the `acceptanceProof`.

---

## 2. The 3 Gates of `RainMaker`

- **Valuable:** Ties directly to a concrete user outcome, market gap, revenue/retention driver, or active production security/data risk. Zero speculative "for later" architecture.
- **Cut-to-Bone:** Explicit `cutline` strips every non-essential option, knob, or ceremony before `PropellerHead` decomposes it or `NeckBeard` writes code.
- **Measured:** Defines the verifiable user-level `acceptanceProof` and tracks engineering cost (`$` & Agent Hours) against value delivered.

---

## 3. Repository Documents for Maestro Agents

- **[`AGENTS.md`](AGENTS.md):** The `<= 110` line core system ruleset for `RainMaker` (`Value Val`), ready for injection across all 8 agent harnesses.
- **[`SPEC.md`](SPEC.md):** Complete Maestro implementation blueprint (directory structure, 8-harness manifests, `skills/rainmaker*/SKILL.md`, `agents/rainmaker.md`, `hooks/`, `.rainmaker.json` & `.rainmaker-inbox.jsonl` schemas, `PreToolUse` gatekeeper guard, and test suite).
- **[`CREW_PROTOCOL.md`](CREW_PROTOCOL.md):** The 5-Character Crew wire message protocol, single-owner state schemas, and cross-session memory/learning model.
