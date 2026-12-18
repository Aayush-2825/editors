# Handoff: how to set up `.planning/` and start the agent

## Folder layout
```
.planning/
  CONTEXT.md           ← read 1 (your existing file; add the override table from ARCHITECTURE §0 at its top)
  ARCHITECTURE.md      ← read 2 (v1.1, this set)
  ROADMAP.md           ← read 3 (v1.1, this set; replaces old ROADMAP.md)
  FUTURE_REVIEW_PRO.md ← parked
  FUTURE_CHAT_DOCS.md  ← parked
  archive/
    PRD-Agency-Workspace.pdf
    chat-spec.txt                 (attachment.txt)
    FLOWS.md
    Codec-Studio-Agent-Prompts.md
    ARCHITECTURE-v1.0.md
    architecture-review-v1.0.txt
```
The agent reads **3 files**. Two parked files and the archive are off-limits until a roadmap phase names them.

## Where old content went
| Old document | Now |
|---|---|
| FLOWS.md (defects, state machines, F1–F19) | ARCHITECTURE §4, §8 (Phase 4.5 flows); chat/script/payout/billing flows deferred per ROADMAP |
| Agent-Prompts Part 1 (review security) | ARCHITECTURE §5 + ROADMAP A5–A6 |
| Agent-Prompts Part 2 (Kanban) | ARCHITECTURE §8 F9 + ROADMAP B5 |
| Agent-Prompts Part 3 (review upgrade tiers) | FUTURE_REVIEW_PRO.md |
| Agent-Prompts Part 4 (chat amendments) | FUTURE_CHAT_DOCS.md |
| PRD | Archive (product intent); contracts live in ARCHITECTURE |

## Kickoff prompt (paste to the agent)
> Read `.planning/CONTEXT.md`, `.planning/ARCHITECTURE.md`, `.planning/ROADMAP.md` in that order. Do not read other files in `.planning/`.
> 1. Summarize in ≤ 20 lines: invariants, locked decisions, and the 4.5A milestone list.
> 2. Audit the existing codebase against the 16 invariants; list violations by file (no code changes yet).
> 3. List conflicts between the codebase/CONTEXT.md and ARCHITECTURE.md, including library versions vs §10 / §10.1 and the actual table names vs §7.1.
> 4. Propose the plan for milestone A1–A3 (files, migrations, tests) and **wait for my approval**.
> Rules: ARCHITECTURE §13 applies. Stop and ask if a contract is ambiguous.

## Decisions you can still override (all locked as proposed)
D1 name+role · D2 internal review required (toggle) · D3 any-one client approval · D4 no blocking QC in 4.5 · D5 watermark opt-in (Review Pro) · D6 payout on final approval · D13 single-owner self-settlement · D14 wipe & re-seed. Change them in ARCHITECTURE §2 **before** handing over; nowhere else.
