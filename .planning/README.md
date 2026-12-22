# `.planning/`: what to read, in order

Read 1 and 2 before any work; then only the plans of your phase.

## 1. Governing

1. [CONTEXT.md](CONTEXT.md): locked stack and infrastructure
2. [ARCHITECTURE.md](ARCHITECTURE.md): invariants, decisions, authorization, flows
3. [AGENTS.md](../AGENTS.md): rules for every agent and PR

Approved amendments to these three (A1 to A10) are in MASTER §9; the named PR applies each.

## 2. Execution and design truth

- [MASTER-EXECUTION-PLAN.md](MASTER-EXECUTION-PLAN.md): phases, PRs, branches, migration slots, lock order (§5), review points (§2), locked decisions (§10)
- [FOLDERS-V2-AND-HIERARCHY-PLAN.md](FOLDERS-V2-AND-HIERARCHY-PLAN.md): the two trees
- [CANVAS-MODE-PLAN.md](CANVAS-MODE-PLAN.md): the `Canvas` tab
- [design-system/DESIGN_SYSTEM.md](design-system/DESIGN_SYSTEM.md): look and layout; §12 is a hard rule

## 3. Detail plans by phase

Each starts with a reconciliation addendum: read it first. MASTER wins over the plan below it.

| Phase | Plans |
|---|---|
| C0 | [B6](B6-PLAN.md) (B6a) · [B7](B7-PLAN.md) (B7d) · [SCRIPTS-V2](SCRIPTS-V2-PLAN.md) (SV1b) |
| P1 | [FOLDERS-V2-AND-HIERARCHY](FOLDERS-V2-AND-HIERARCHY-PLAN.md) · [HUB](HUB-PLAN.md) |
| P2 | [B3](B3-PLAN.md) · [B6](B6-PLAN.md) · [STORYBOARDS](STORYBOARDS-PLAN.md) (CMT1) |
| P3 | [HUB](HUB-PLAN.md) · [B7](B7-PLAN.md) · [DASHBOARDS](DASHBOARDS-CUSTOMISATION-PLAN.md) |
| P4 | [SCRIPTS-V2](SCRIPTS-V2-PLAN.md) · [STORYBOARDS](STORYBOARDS-PLAN.md) (RG1, RG2) · [CONVERSATIONS](CONVERSATIONS-PLAN.md) (mentions) |
| P5 | [STORYBOARDS](STORYBOARDS-PLAN.md) · [CANVAS-MODE](CANVAS-MODE-PLAN.md) |
| P6 | [CONVERSATIONS](CONVERSATIONS-PLAN.md) |
| P7 | [DASHBOARDS](DASHBOARDS-CUSTOMISATION-PLAN.md) · [FUTURE_REVIEW_PRO](FUTURE_REVIEW_PRO.md) · the two plans written in P3 |
| Lane | [IMPORT](IMPORT-PLAN.md) |

## 4. Scope and history (reference, not instructions)

- [ROADMAP.md](ROADMAP.md): milestones so far and deferred items
- [CLIENT-SCOPE.md](CLIENT-SCOPE.md): what the client asked for, by tier
- [DEPLOY-CHECKLIST.md](DEPLOY-CHECKLIST.md): checks before a production deploy
- [B2-PLAN.md](B2-PLAN.md) (shipped), [FUTURE_CHAT_DOCS.md](FUTURE_CHAT_DOCS.md) (parked)
- `archive/` (the first PRD and specs) and `investigations/`: only when a task names them
