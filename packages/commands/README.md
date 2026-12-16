# @repo/commands

Server-only state commands shared by `apps/api` and `apps/worker` (ARCHITECTURE §4, §6): the review completion engine, task recompute and the version-ready step (D7). User-facing commands that need `authorize` stay in `apps/api/src/commands`.
