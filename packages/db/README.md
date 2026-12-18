# `@repo/db`

Multi-tenant database schema, migrations, tenant-scoped client helpers, and audit log models.

## Database roles

| Role | Used by | Rights |
| --- | --- | --- |
| `app_migrator` | migrate, reset, seed, drizzle-kit, tests | Owns the database and schema. `CREATEDB` outside production. |
| `app_runtime` (`DATABASE_URL`) | api, realtime, worker and other scripts | Reads and writes rows. No DDL. Only `SELECT` and `INSERT` on the append-only tables (`APPEND_ONLY_TABLES` in `src/roles.ts`). |

A new append-only table needs an entry in `APPEND_ONLY_TABLES` and a `REVOKE` in its own migration, because new tables get full runtime rights by default.

## Local database commands (run from the repo root)

| Command | What it does |
| --- | --- |
| `pnpm db:roles` | Creates or updates `app_migrator` and `app_runtime` on an existing database, hands it to `app_migrator` and re-applies the runtime grants. Connects with `POSTGRES_USER`. Keeps data; safe to repeat. Run it after restoring a backup. |
| `pnpm db:migrate` | Applies pending migrations from `drizzle/` to `MIGRATOR_DATABASE_URL`. |
| `pnpm db:reset` | **Destructive.** Drops the `public` and `drizzle` schemas and re-applies every migration. Refuses when `NODE_ENV=production` or when the host is not `localhost`, `127.0.0.1`, `::1` or `postgres`. |
| `pnpm db:seed` | Seeds the demo workspace *Starship Studio* (`starship`): five tenant users at `@starship.test` (owner, PM, editor, scriptwriter, client reviewer), the client *Nimbus Foods* and the project *Spring Launch*; *Hero film 60s* (v1 and v2 with a closed, approved review history) and *Reel 1 – 9:16* (a draft nobody has been asked to review). Connects as `app_migrator`. Uses `SEED_PASSWORD` for every user. Idempotent. |
| `pnpm db:seed -- --profile=e2e` | Same workspace, users and project, but no tasks or deliverables. Gate 1 runs on this profile. |
| `pnpm db:seed -- --wait` | Demo profile: waits until the three seeded versions finish transcoding. The worker must be running (`pnpm dev`). |
| `pnpm db:seed:admin` | Separate step. Creates the platform admin from `SEED_ADMIN_*`; never run in production unless `ALLOW_ADMIN_SEED=true`. |
| `pnpm storage:purge-orphans` | Lists media objects under `workspaces/` that no row references. Dry run by default; `--apply` deletes. Remote endpoints also need `--bucket=<S3_BUCKET>`. |

The demo profile generates three short synthetic clips with ffmpeg (on `PATH`, or `FFMPEG_PATH`); no real media is used.
