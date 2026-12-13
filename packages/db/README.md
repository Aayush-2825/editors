# `@repo/db`

Multi-tenant database schema, migrations, tenant-scoped client helpers, and audit log models.

## Local database commands (run from the repo root)

| Command | What it does |
| --- | --- |
| `pnpm db:migrate` | Applies pending migrations from `drizzle/` to `DATABASE_URL`. |
| `pnpm db:reset` | **Destructive.** Drops the `public` and `drizzle` schemas and re-applies every migration. Refuses when `NODE_ENV=production` or when the host is not `localhost`, `127.0.0.1`, `::1` or `postgres`. |
| `pnpm db:seed` | Seeds the demo workspace *Starship Studio* (`starship`): five tenant users at `@starship.test` (owner, PM, editor, scriptwriter, client reviewer), the client *Nimbus Foods* and the project *Spring Launch*. Uses `SEED_PASSWORD` for every user. Idempotent. |
| `pnpm db:seed -- --profile=e2e` | Same workspace, users and project, but no tasks or deliverables. Gate 1 runs on this profile. |
| `pnpm db:seed -- --wait` | Demo profile: waits until both seeded versions finish transcoding. The worker must be running (`pnpm dev`). |
| `pnpm db:seed:admin` | Separate step. Creates the platform admin from `SEED_ADMIN_*`; never run in production unless `ALLOW_ADMIN_SEED=true`. |
| `pnpm storage:purge-orphans` | Lists media objects under `workspaces/` that no row references. Dry run by default; `--apply` deletes. Remote endpoints also need `--bucket=<S3_BUCKET>`. |

The demo profile generates two short synthetic clips with ffmpeg (on `PATH`, or `FFMPEG_PATH`); no real media is used.
