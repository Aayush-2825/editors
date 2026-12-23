/**
 * `Idempotency-Key` for create commands (ARCHITECTURE §6.7): claim the key,
 * run the command, and store the response in the command's own transaction.
 */
import { createHash } from "node:crypto";
import { and, eq, idempotencyKeys, lt, or, type ScopedRepository } from "@repo/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ApiHttpError } from "./errors.js";

/** Stores the response; call it inside the transaction that does the work. */
export type Complete = (tx: ScopedRepository, body: object) => Promise<void>;

const TTL_MS = 24 * 60 * 60 * 1000;
const STALE_CLAIM_MS = 60 * 1000;
const keySchema = z.string().uuid();

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Answers `status` (201) with what `command` stored, running it at most once per
 * key. `present` turns the stored body into the answer, the first time and on every
 * replay: for a body that holds something which must not be stored. `compared` is
 * the request body as two requests are compared; its hash is stored, and is fast to
 * guess from, so a short secret in it has to be replaced.
 */
export async function idempotently(
  repo: ScopedRepository,
  request: FastifyRequest,
  reply: FastifyReply,
  actorId: string,
  command: (complete: Complete) => Promise<object>,
  status = 201,
  present: (stored: object) => object | Promise<object> = (stored) => stored,
  compared: unknown = request.body,
) {
  const parsed = keySchema.safeParse(request.headers["idempotency-key"]);
  if (!parsed.success) {
    throw new ApiHttpError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header holding a UUID.");
  }
  const key = parsed.data;
  const requestHash = createHash("sha256")
    .update(canonical([request.method, request.routeOptions.url, request.params, compared]))
    .digest("hex");
  const mine = and(eq(idempotencyKeys.actorId, actorId), eq(idempotencyKeys.key, key));

  // Expired keys, and claims abandoned by a crash, are free again.
  await repo.delete(idempotencyKeys).where(
    and(
      mine,
      or(
        lt(idempotencyKeys.createdAt, new Date(Date.now() - TTL_MS)),
        and(
          eq(idempotencyKeys.status, "in_progress"),
          lt(idempotencyKeys.createdAt, new Date(Date.now() - STALE_CLAIM_MS)),
        ),
      ),
    ),
  );
  const claimed = await repo
    .insert(idempotencyKeys)
    .values({ actorId, key, requestHash })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });

  if (claimed.length === 0) {
    const [existing] = await repo.select().from(idempotencyKeys).where(mine).limit(1);
    if (existing && existing.requestHash !== requestHash) {
      throw new ApiHttpError(422, "IDEMPOTENCY_KEY_REUSED", "This key was used for a different request.");
    }
    if (existing?.status === "completed") {
      return reply.status(existing.responseStatus!).send(await present(existing.responseBody as object));
    }
    throw new ApiHttpError(409, "IDEMPOTENCY_IN_PROGRESS", "This request is already being processed.", {
      "Retry-After": "2",
    });
  }

  let body: object;
  try {
    body = await command(async (tx, response) => {
      await tx
        .update(idempotencyKeys)
        .set({ status: "completed", responseStatus: status, responseBody: response })
        .where(mine);
    });
  } catch (error) {
    await repo.delete(idempotencyKeys).where(and(mine, eq(idempotencyKeys.status, "in_progress")));
    throw error;
  }
  return reply.status(status).send(await present(body));
}
