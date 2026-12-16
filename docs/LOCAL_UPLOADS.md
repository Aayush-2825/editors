# Local uploads (A7a)

Browser uploads go straight from the page to the local object store (RustFS, the `minio` service in `docker-compose.yml`, port 9000). The API only signs requests (`/api/v1/workspace/uploads/:id/sign`).

## CORS on the local bucket

`apps/api/src/index.ts` calls `ensureBucketCors(["*"])` at startup outside production, so **`pnpm dev` applies it** (`GET, HEAD, PUT, POST, DELETE`, any header, `ExposeHeaders: ETag`) every time the API starts. Nothing else (compose, seed, worker) sets it. The API logs `Storage bucket CORS configured (agency-media)`, or a warning when the store is down; if you see the warning, restart the API after the store is healthy. A volume created before A7a is fixed by restarting the API; no data reset is needed.

Check it:

```powershell
curl.exe -s -i -X OPTIONS "http://localhost:9000/agency-media/x?uploads" -H "Origin: http://localhost:3000" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: content-type"
```

Expect `200` with `access-control-allow-methods: GET, HEAD, PUT, POST, DELETE`. A `403` means the old rule is still in place.

## Manual browser test

1. Start the services and apply migrations (once): `docker compose up -d postgres redis minio minio-init mailpit`, then `pnpm db:roles` and `pnpm db:migrate`.
2. `pnpm db:seed` (set `SEED_PASSWORD` in `.env` first), then `pnpm dev`. Wait for `[api] Storage bucket CORS configured`.
3. Open `http://starship.localhost:3000` and sign in as `maya@starship.test` (owner) or `priya@starship.test` (editor) with `SEED_PASSWORD`. Open the project *Spring Launch*, Videos tab.
4. Upload a short `.mp4`. Expect: progress bar, a toast, the new video in the list, then `processing` turning `ready` (the worker transcodes it). Browser dev tools, Network: `POST .../uploads` (201), `.../sign` calls, `.../started` once, `PUT` parts to `localhost:9000`, `POST .../complete` (200).
5. Other cases: choose **Project file** in the Type menu and upload a `.pdf` (no video appears; one `project_files` row); upload a second file to an existing video with *New version*; refresh mid-upload (the session expires; the janitor cleans it within 24 h, or run it by hand: see below); upload a `.exe` (refused with 422).
6. Look at storage: `http://localhost:9001` (console, `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`), bucket `agency-media`, key `workspaces/<workspaceId>/uploads/<sessionId>/original`.
7. Database check: `select id, status, failure_code, storage_cleaned_at from upload_sessions order by created_at desc limit 5;` and `select event_type, processed_at from outbox_events order by created_at desc limit 5;` (`processed_at` is set within about 2 s of complete).

Cancel test: start a large upload, close the tab, and check that the session is `open` until `expires_at`; the janitor (every 5 minutes, worker) then marks it `expired` and removes the parts.
