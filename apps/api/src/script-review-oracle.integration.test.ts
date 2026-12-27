/**
 * One table for both kinds of subject (STORYBOARDS-PLAN §8): what a request and its version are after
 * each answer, by stage, rule, final or not, seats and answers. The rules are written out once more
 * below, and a video and a script must both follow them. What differs is named at the end.
 */
import { editorLedgerEntries, eq, versions } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { as, category, decide, ids, json, requestRow, startReviewsHarness, stopHarness, versionRow, world, type Who } from "../test/reviews-harness.js";
import { scriptRow, scriptVersionRow, scriptWorld } from "../test/script-reviews.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

type Answer = "approve" | "request_changes";
interface Row {
  stage: "internal" | "client";
  rule: "any" | "all";
  isFinal: boolean;
  seats: Who[];
  answers: Answer[];
}

const lists = (length: number): Answer[][] =>
  length === 0 ? [[]] : lists(length - 1).flatMap((list) => (["approve", "request_changes"] as const).map((last) => [...list, last]));
const ROWS: Row[] = [
  ...(["any", "all"] as const).flatMap((rule) =>
    [false, true].flatMap((isFinal) =>
      [["pm2"], ["pm2", "owner2"]].flatMap((seats) => lists(seats.length).map((answers) => ({ stage: "internal" as const, rule, isFinal, seats: seats as Who[], answers }))),
    ),
  ),
  // The client's answer is one seat of `any` and always final (§4.2).
  ...lists(1).map((answers) => ({ stage: "client" as const, rule: "any" as const, isFinal: true, seats: ["client"] as Who[], answers })),
];

/** After each answer: its status, then the request's and the version's. */
function expected({ rule, isFinal, seats, answers }: Row) {
  let open = true;
  let last = ["open", "in_review"];
  return answers.map((answer, at) => {
    if (!open) return [409, ...last];
    if (answer === "request_changes") last = ["changes_requested", "changes_requested"];
    else if (rule === "any" || at === seats.length - 1) last = ["approved", isFinal ? "approved" : "internal_approved"];
    open = last[0] === "open";
    return [201, ...last];
  });
}

const KINDS = {
  version: async (stage: Row["stage"]) => {
    const w = await world();
    // A video passes the team first (D2).
    if (stage === "client") await handle.db.update(versions).set({ reviewStatus: "internal_approved" }).where(eq(versions.id, w.versionId));
    return { url: `/videos/versions/${w.versionId}`, taskId: w.taskId, scriptId: null, status: async () => (await versionRow(w.versionId)).reviewStatus };
  },
  script_version: async () => {
    const w = await scriptWorld();
    return { url: `/script-versions/${w.versionId}`, taskId: null, scriptId: w.scriptId, status: async () => (await scriptVersionRow(w.versionId)).reviewStatus };
  },
};

async function run(kind: keyof typeof KINDS, row: Row) {
  const subject = await KINDS[kind](row.stage);
  const asked = await as("pm", "POST", `${subject.url}/review-requests`, {
    stage: row.stage,
    // The client's stage takes neither.
    ...(row.stage === "internal" ? { rule: row.rule, isFinal: row.isFinal } : { makeClientVisible: true }),
    reviewers: row.seats.map((who) => ({ userId: ids[who] })),
    expectedRowVersion: 0,
  });
  expect(asked.statusCode, asked.body).toBe(201);
  const requestId = json(asked).reviewRequest.id as string;
  const seen = [];
  for (const [at, answer] of row.answers.entries()) {
    const { statusCode } = await decide(row.seats[at]!, requestId, { decision: answer, ...(answer === "request_changes" ? { reason: "Shorter" } : {}) });
    seen.push([statusCode, (await requestRow(requestId)).status, await subject.status()]);
  }
  return { seen, subject };
}

describe("a script follows the table a video follows", () => {
  it("has every combination", () => {
    // Two rules × final or not × (2 answers of one seat + 4 of two), and the client's 2.
    expect(ROWS).toHaveLength(2 * 2 * (2 + 4) + 2);
    expect(ROWS.map(expected).flat().map(([status]) => status)).toEqual(expect.arrayContaining([201, 409]));
  });

  it.each(ROWS)("$stage, $rule, final: $isFinal, $seats: $answers", async (row) => {
    const model = expected(row);
    const ledger = await handle.db.select().from(editorLedgerEntries);
    const script = await run("script_version", row);
    expect(script.seen).toEqual(model);
    // What differs: no ledger row, and the script's own status says approved, asked or neither.
    expect(await handle.db.select().from(editorLedgerEntries)).toEqual(ledger);
    const end = model.at(-1)![2];
    expect(await scriptRow(script.subject.scriptId!)).toMatchObject({
      approvalStatus: end === "approved" ? "approved" : end === "changes_requested" ? "draft" : "in_review",
      productionStatus: end === "approved" ? "approved" : "drafted",
    });

    const video = await run("version", row);
    expect(video.seen).toEqual(model);
    expect(await category(video.subject.taskId!)).toBe({ approved: "approved", changes_requested: "changes_requested", internal_approved: "in_progress" }[end as string]);
  });
});
