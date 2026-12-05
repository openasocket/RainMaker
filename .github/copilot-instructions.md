# Copilot Instructions

Follow `AGENTS.md` in the repository root for every product, scoping, triage, and coding task. All framing questions, the Value Elimination Ladder, the 3 Gates (`Valuable`, `Cut-to-Bone`, `Measured`), and single-owner `.rainmaker.json` gatekeeping rules live there—do not maintain a separate copy here.

Skills in `skills/`:
- `rainmaker` — core Value Elimination Ladder, 3 Gates, persona toggle (`valentino` / `valentina`), and level selection (`lite`, `full`, `paranoid`, `off`).
- `rainmaker-market` — Branch 1: target user pain, competitive bloat teardown, differentiation wedge, and Value-to-Complexity analysis.
- `rainmaker-triage` — Branch 2: drain `.rainmaker-inbox.jsonl`, compute `ValueScore`, promote `Safe`-gate failures to `P0-MUST-FIX`, and set the explicit `cutline` in `.rainmaker.json`.
- `rainmaker-spec` — emit canonical `[RAINMAKER-TASK]` wire assignment specs for `PropellerHead`, `NeckBeard`, `Hipster`, and `EdgeLord`.
- `rainmaker-roi` — Branch 3: audit session token/dollar spend and `.ai-audit/` VIBES provenance against verified outcomes in `.rainmaker.json`.
- `rainmaker-memory` — inspect, pin, edit, forget, or reset Unified `$CREW_CONFIG_DIR` 3-tier memory, compliance enclaves, and passive GRPO signals.
