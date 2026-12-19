# Investigation: Intermittent Windows Vitest Worker Crash (`3221226505` / `0xC0000409`)

- **Branch:** `investigate/win-worker-crash`
- **Base (`origin/main`):** `f1b2e2cb7d3c187b0cce5e1380abae92bb85572c` (`f1b2e2c`)
- **Scope:** Read-only on app and test code (no source, config, or test files modified). Workspace packages were built into gitignored `dist/` only so `apps/api` tests could import current `@repo/auth` exports.
- **Environment:**
  - OS: Windows 11 Home Single Language, release `10.0.26300` (x64)
  - CPU / RAM: 12 logical CPUs (`os.availableParallelism() === 12`), `15.34 GB` visible physical RAM (`34.62 GB` commit limit)
  - Node.js: `v24.15.0` (only version installed in `nvm-windows`; released 2026-04-15; V8 `13.6.233.17-node.48`, libuv `1.51.0`, modules ABI `137`, napi `10`). CI (`.github/workflows/ci.yml`) runs **`node-version: 22`** on `ubuntu-latest`.
  - pnpm: `10.30.3`
  - Vitest: `5.1.2` (`apps/api/vitest.config.ts` sets no `pool`, `maxWorkers`, or `isolate`; Vitest 5 defaults are `pool: "forks"`, `maxWorkers: os.availableParallelism() = 12`, `isolate: true`. Note: `test.poolOptions` was removed in Vitest 5 and replaced by top-level options.)
  - Services during experiments: **Postgres and Redis were stopped** (ports `5432` and `6379` closed; `com.docker.service` stopped). `src/auth-rate-limit-redis.integration.test.ts` was excluded from batch runs because its top-level `ioredis` client retries indefinitely without Redis, leaving **55 of 56** API test files in every run.

---

## Summary

The intermittent `3221226505` (`0xC0000409`, `STATUS_STACK_BUFFER_OVERRUN` / `__fastfail`) crash **reproduced 4 times across 70 full API runs (5.7%) with Postgres, Redis, and PR #50's template-DB cloning completely out of the loop**. Three runs explicitly reported exit code `3221226505`; the fourth lost 1 test file (3 tests) with the identical missing-worker signature before full stderr capture was added.

- **Exact reproduced error (`forks`, `maxWorkers=6`, `isolate=true`, run 2):**
  `Error: Worker exited unexpectedly with exit code 3221226505 during started state while running test file c:/dev/codec-ag/apps/api/src/access-events.integration.test.ts`
- **Under `pool=threads`**, the crash did not stop — it **killed the entire main `node.exe` process** with exit code `3221226505` and no test summary (2/20 runs).
- **Windows Event Viewer & CrashDumps are empty** even immediately after a live crash because Windows Error Reporting is disabled on this host (`HKLM:\SOFTWARE\Microsoft\Windows\Windows Error Reporting\Disabled = 1`) and no `LocalDumps\node.exe` rule exists.

---

## 1. Native Modules (`.node` / `.dll`) and When They Load

### Full workspace `.node` and `.dll` inventory

Scanned `node_modules` recursively and traced dependents with `pnpm why -r`:

| Native binary | Package / version | Dependent path | Loads in `apps/api` tests? |
| --- | --- | --- | --- |
| `rolldown-binding.win32-x64-msvc.node` | `@rolldown/binding-win32-x64-msvc@1.3.4` | `rolldown@1.3.4` → `vite@8.4.0` → `vitest@5.1.2` | **Main process only** (once at startup) |
| `node.napi.node` (and unused `node.abi115.node`) | `@msgpackr-extract/msgpackr-extract-win32-x64@3.0.7` | `msgpackr@2.1.4` → `bullmq@6.7.10` → `@repo/api` | **Workers: 2 of 56 files only** (`src/routes/auth-methods.test.ts`, `src/seed.integration.test.ts`) |
| `sharp-win32-x64-0.35.5.node`, `libvips-42.dll`, `libvips-cpp-8.18.7.dll` | `@img/sharp-win32-x64@0.35.5` | `next@16.4.6` → `better-auth@1.7.29` (peer) | **No** |
| `process-start-time.win32-x64.node` | `napi-windows-process-start-time@0.1.0` | `vite@8.4.0` (`dist/node/cli.js` lazy import only) | **No** |
| `lightningcss.win32-x64-msvc.node` | `lightningcss-win32-x64-msvc@1.33.0` | `vite@8.4.0` / `@tailwindcss/postcss` | **No** |
| `next-swc.win32-x64-msvc.node` | `@next/swc-win32-x64-msvc@16.4.6` | `next` (`apps/web`) | **No** |
| `tailwindcss-oxide.win32-x64-msvc.node` | `@tailwindcss/oxide-win32-x64-msvc@4.3.5` | `@tailwindcss/postcss` (`apps/web`) | **No** |
| `resolver.win32-x64-msvc.node` | `@unrs/resolver-binding-win32-x64-msvc@1.13.0` | `eslint-import-resolver-typescript` | **No** |

- **Checked and absent:** `argon2`, `bcrypt`, `ffmpeg` bindings, `pg-native` are **not installed** in `node_modules`. (`better-auth@1.7.29` uses Node's built-in `node:crypto scrypt` on the libuv thread pool, and `apps/api/src/scripts/seed.ts` shells out to `ffmpeg` via `execFile` rather than a native binding.)

### Runtime `process.dlopen` trace

Hooked `process.dlopen` via `NODE_OPTIONS="--require trace-dlopen.cjs"` across full API suite runs:

- **Full suite (default `maxWorkers=12`, `forks`):**
  - `rolldown-binding.win32-x64-msvc.node`: loaded **1 time** (main Vitest process only, `mainThread=true`).
  - `msgpackr-extract-win32-x64@3.0.7/node.napi.node`: loaded **2 times** (`src/routes/auth-methods.test.ts` via `src/services/email-queue.ts`, and `src/seed.integration.test.ts` via `src/scripts/seed.ts` → `src/services/video-queue.ts`).
- **Full suite (`--pool=forks --maxWorkers=6 --isolate`):**
  - `06:37:49.850Z` `pid=15492`: `rolldown-binding.win32-x64-msvc.node` (main process)
  - `06:38:06.496Z` `pid=19580`: `msgpackr-extract/node.napi.node` (`+16.6s`, `seed.integration.test.ts`)
  - `06:38:46.361Z` `pid=31312`: `msgpackr-extract/node.napi.node` (`+56.5s`, `routes/auth-methods.test.ts`)
- **Zero `.node` addons** load in `src/auth-endpoints.integration.test.ts`, `src/concurrency.integration.test.ts`, `src/uploads.integration.test.ts`, or `src/access-events.integration.test.ts` (confirmed directly by tracing `auth-endpoints` + `uploads` + `auth-methods` + `seed` together). `src/app.ts` uses `import type { VideoQueueHandle }`, so `bullmq` is not in the module graph of ordinary API integration tests.

---

## 2. Experiment Matrix and Crash Counts

Each batch ran 10 full invocations of `vitest run --root apps/api --reporter=dot --exclude=dist/** --exclude=node_modules/** --exclude=**/auth-rate-limit-redis.integration.test.ts --testTimeout=5000 --hookTimeout=5000` (55 files per run, sequential batches so runs never contended with each other).

| Experiment | Pool | `maxWorkers` | `isolate` | Runs | Crashes | Avg / Min–Max (s) | Observed crash details |
| --- | --- | ---: | --- | ---: | ---: | ---: | --- |
| Baseline (v1 harness) | `forks` | 12 (default) | `true` | 10 | **1 / 10** | 32.0 / 31.3–34.9 | Run 2: `47 failed \| 7 passed (55)`, `990` skipped vs `993` (1 worker/file missing, 3 tests lost; full stderr not retained in v1 harness). |
| Baseline (v2 harness) | `forks` | 12 | `true` | 10 | **0 / 10** | 33.7 / 31.1–39.1 | All 10 runs accounted for 55/55 files. |
| Lower worker count by 1 | `forks` | 11 | `true` | 10 | **0 / 10** | 35.4 / 34.2–36.7 | All 10 runs accounted for 55/55 files. |
| Half logical CPUs | `forks` | 6 | `true` | 10 | **1 / 10** | 54.0 / 46.1–86.6 | Run 2 (`free=3888→3935 MB`): `Worker exited unexpectedly with exit code 3221226505 during started state while running test file c:/dev/codec-ag/apps/api/src/access-events.integration.test.ts` (`47 failed \| 7 passed (55)`, `985` skipped vs `993`). |
| `forks`, no isolation | `forks` | 12 | `false` | 10 | **0 / 10** | 24.5 / 16.3–45.7 | All 10 runs accounted for 55/55 files. |
| `threads`, isolated | `threads` | 12 | `true` | 10 | **1 / 10** | 62.3 / 13.2–128.4 | Run 2 (`free=3577→3213 MB`): **entire `node.exe` process** exited `3221226505` at `13.2s` (no summary printed). Run 3 also had 1 extra test failure (`49 failed \| 6 passed`). |
| `threads`, no isolation | `threads` | 12 | `false` | 10 | **1 / 10** | 16.5 / 15.7–18.5 | Run 2 (`free=5375→5308 MB`): **entire `node.exe` process** exited `3221226505` at `18.5s` (no summary printed). |
| **Total** | — | — | — | **70** | **4 / 70 (5.7%)** | — | 3 confirmed `3221226505`, 1 identical missing-file run. |

**Statistical caveat:** At the observed base rate of `4/70` (`5.7%`), the probability of seeing `0/10` crashes purely by chance is `(1 - 4/70)^10 ≈ 55.6%`. Therefore, `0/10` on `forks/maxWorkers=11` and `forks/isolate=false` **does not prove** either setting eliminates the crash.

**Side effect observed with `isolate: false`:** In `threads-max12-no-isolate`, `[ioredis] Unhandled error event: AggregateError` leaked across unrelated files (`concurrency`, `auth-tokens`, `platform-billing`, `auth-own-data`, `reviewer-eligibility`, `tenant-isolation`, `reviews-locking`, `billing-pay`, `auth-rate-limit-down`) because module-level handles are shared across test files.

**Note on `during started state`:** In Vitest `5.1.2` (`dist/chunks/index.6pLw0FLK.js:5443-5450`), `RunnerState.STARTED` is set after the worker finishes its initial handshake (`message.type === "started"`), so `during started state while running test file ...` means the child process died after starting and receiving the file assignment.

---

## 3. Correlation Assessment

1. **PR #50 template-DB cloning:** **Not the root cause.** Every run in this investigation failed immediately with `connect ECONNREFUSED 127.0.0.1:5432` before any template database creation, advisory lock, or clone ran — yet the exact `3221226505` crash still occurred in 4/70 runs. *(PR #50's commit `daa699a` also split `reviews.integration.test.ts` into 4 files, adding 3 more worker-file executions per run, and template cloning speeds up DB setup so workers reach concurrent module import/execution closer together, which can increase how often a pre-existing intermittent crash is noticed.)*
2. **Worker count:** **Did not prevent the crash.** `forks` still crashed with `maxWorkers=6` (half of the 12 logical CPUs).
3. **Pool type (`forks` vs `threads`):** **Did not prevent the crash — `threads` worsens the failure mode.**
   - `forks`: 2/50 runs crashed (4.0%); Vitest caught the dead child process and finished the remaining 54 files.
   - `threads`: 2/20 runs crashed (10.0%); the worker thread's `__fastfail` (`0xC0000409`) killed the **entire `node.exe` process** immediately with exit code `3221226505` and no summary.
4. **Memory pressure:** **Not a clear OOM.** Idle free physical RAM was `~3.97 GB` of `15.34 GB` (dropping as low as `1.64 GB` during peak load), while free commit charge stayed `~18–21 GB` of `34.62 GB`. All three logged `3221226505` crashes occurred with `3.2–5.4 GB` of physical RAM free (`forks-max6` run 2: `3888→3935 MB`; `threads-isolate` run 2: `3577→3213 MB`; `threads-no-isolate` run 2: `5375→5308 MB`).
5. **Node version / OS build:** **Unverified directly (only `v24.15.0` installed locally).** Local Windows runs `node v24.15.0` (V8 `13.6.233.17-node.48`, released April 2026 — 8 months behind) on Windows 11 build `10.0.26300`, whereas CI runs `node-version: 22` on `ubuntu-latest`. We did not install Node 22 or a newer Node 24 patch release to keep the host unchanged.

---

## 4. Windows Event Viewer and Crash Dumps

- Checked `Application` event log (`Id=1000, 1001, 1026`), both historically and immediately after the live `forks-max6` run 2 `3221226505` crash: **0 `node.exe` entries**.
- Checked `%LOCALAPPDATA%\CrashDumps`, `%ProgramData%\Microsoft\Windows\WER\ReportArchive`, and `%ProgramData%\Microsoft\Windows\WER\ReportQueue`: **0 `node.exe` dumps or reports**.
- Checked Windows Error Reporting registry settings:
  - `HKLM:\SOFTWARE\Microsoft\Windows\Windows Error Reporting\Disabled = 1`
  - `HKLM:\SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps` has **no** entry for `node.exe` (only entries for vendor apps: McAfee, Google Nearby Share, NVIDIA, QuickShare).

Because WER is disabled and no `LocalDumps\node.exe` rule is configured, Windows never captured a faulting module name or minidump for the `0xC0000409` fast-fail.

---

## 5. Most Likely Cause (with Evidence)

The crash is most consistent with a **runtime-level `__fastfail` (`0xC0000409`) in `node.exe v24.15.0` (V8 `13.6.233.17-node.48`) on Windows 11 build `10.0.26300`** (or a system/injected DLL loaded into `node.exe`) triggered intermittently under concurrent multi-file execution — **not** by Postgres/Redis, PR #50's template-DB cloning, `argon2`/`bcrypt`/`sharp`/`ffmpeg`/`pg-native`, or Vitest's `forks` pool specifically.

Evidence:
- Reproduces without Postgres, Redis, or template-DB cloning (4/70 runs).
- Reproduces across **both** `pool=forks` (2/50) and `pool=threads` (2/20), and across both `isolate=true` and `isolate=false`.
- Reproduces on a file (`src/access-events.integration.test.ts`, first alphabetically in `apps/api/src/`) that loads **zero** `.node` native addons, and at `maxWorkers=6` with `~3.9 GB` free physical RAM.
- Exact faulting module/symbol remains **unverified** until WER `LocalDumps` captures a minidump for `node.exe`.

---

## 6. Recommended Change (Not Applied)

No Vitest pool or worker-count setting eliminated the crash in these experiments, and `isolate: false` leaks module-level `ioredis` handles across `apps/api` test files.

**Single recommended config change:** Add `"engines": { "node": "22.x" }` (or a `.nvmrc` pinning `22`) to match `.github/workflows/ci.yml`'s `node-version: 22`, and move Windows development off `node v24.15.0` onto Node `22` LTS (or test the latest Node `24.x` patch release). Keep `apps/api/vitest.config.ts` on its defaults (`pool: "forks"`, `isolate: true`) — do **not** switch to `pool: "threads"` (turns single-worker crashes into full-process aborts) or `isolate: false` (leaks Redis clients across files).

### Optional next step for the host machine (if staying on Node 24)

To identify the exact faulting module/symbol on the next crash, configure a temporary WER local dump rule for `node.exe` in an elevated PowerShell session, reproduce once, and inspect the `.dmp` in WinDbg (`!analyze -v`):

- Registry key: `HKLM\SOFTWARE\Microsoft\Windows\Windows Error Reporting\LocalDumps\node.exe` (`DumpFolder`, `DumpCount = 3`, `DumpType = 1` or `2`).
- Note that `Disabled = 1` under `Windows Error Reporting` currently suppresses Event Log / WER capture.
