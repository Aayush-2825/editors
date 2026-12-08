# CLAUDE.md

This repository uses [AGENTS.md](./AGENTS.md) as the canonical agent guide. Read `AGENTS.md` and `.planning/CONTEXT.md`, `.planning/ROADMAP.md`, `.planning/DESIGN.md`, and `.planning/STATE.md` before making changes.

Quick reference:
- Verify changes with `pnpm turbo run build check-types lint test` and `pnpm turbo boundaries`.
- Enforce all RBAC and tenant isolation rules in `apps/api`, not just `apps/web`.
- Never import `@repo/db`, `@repo/auth`, `@repo/storage`, or `@repo/billing` from `apps/web`.
