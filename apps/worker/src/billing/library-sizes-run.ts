/**
 * The arguments and the printing of the library size backfill. It writes only for `--apply`, spelled
 * exactly, and prints the counts and the old figures before the first write.
 */
import type { Database } from "@repo/db";
import type { StorageClient } from "@repo/storage";
import { backfillLibrarySizes } from "./library-sizes.js";

export async function runLibrarySizes(
  argv: readonly string[],
  db: Database,
  storage: StorageClient,
  print: (line: string) => void | Promise<void>,
) {
  // `pnpm <script> -- --apply` passes the `--` on.
  const args = argv.filter((argument) => argument !== "--");
  const unknown = args.filter((argument) => argument !== "--apply");
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown.join(" ")}. Only --apply is accepted.`);
  const apply = args.includes("--apply");

  let items = 0;
  const report = await backfillLibrarySizes(db, storage, {
    apply,
    beforeWrite: async (plan) => {
      items = plan.workspaces.reduce((total, workspace) => total + workspace.changed.length, 0);
      await print(
        [
          apply ? "About to write." : "Dry run.",
          `workspaces to change: ${plan.workspaces.length}`,
          `items to change: ${items}`,
          `workspaces crossing a storage level: ${plan.workspaces.filter((workspace) => workspace.levels).length}`,
          `workspaces that could not be measured: ${plan.failed.length}`,
        ].join("\n"),
      );
      await print(JSON.stringify(plan, null, 2));
    },
  });

  if (!apply) {
    await print("Dry run: nothing was written. Read the list, then run again with --apply.");
    return report;
  }
  // A workspace whose write failed was rolled back whole.
  const unwritten = new Set(report.unwritten);
  const written = report.workspaces.filter((workspace) => !unwritten.has(workspace.workspaceId));
  for (const failure of report.failed) await print(`Not done: ${failure}`);
  const writtenItems = written.reduce((total, workspace) => total + workspace.changed.length, 0);
  await print(`Written: ${writtenItems} items in ${written.length} workspaces.`);
  return report;
}
