/**
 * `pnpm billing:library-sizes [--apply]` — measures every library item again
 * (BILLING-AUTOMATION-PLAN §2.3). Without `--apply` it only prints what it would
 * change; a person reads that before the real run.
 */
import { createDb } from "@repo/db";
import { createStorageClient } from "@repo/storage";
import { backfillLibrarySizes } from "../billing/library-sizes.js";

async function main() {
  const { DATABASE_URL, S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
  // Every one of them: a default would measure some other bucket and write zeros.
  if (!DATABASE_URL || !S3_ENDPOINT || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
    throw new Error("DATABASE_URL, S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are all required.");
  }
  const database = createDb(DATABASE_URL);
  try {
    const storage = createStorageClient({ endpoint: S3_ENDPOINT, region: S3_REGION ?? "auto", bucket: S3_BUCKET, accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY });
    const report = await backfillLibrarySizes(database.db, storage, { apply: process.argv.includes("--apply") });
    console.log(JSON.stringify(report, null, 2));
    if (report.failed.length > 0) process.exitCode = 1;
  } finally {
    await database.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
