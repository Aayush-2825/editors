import { handle } from "./fixtures.js";

const textOf = (query: unknown) => (typeof query === "string" ? query : String((query as { text?: unknown } | undefined)?.text ?? ""));

/** How many queries every pooled connection makes while `work` runs. */
export const queriesOf = async (work: () => Promise<unknown>): Promise<number> => (await sqlOf(work)).length;

/** Their text. */
export async function sqlOf(work: () => Promise<unknown>): Promise<string[]> {
  const proto = (handle.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client.prototype;
  const original = proto.query;
  const queries: string[] = [];
  proto.query = function (this: unknown, ...args: unknown[]) {
    queries.push(textOf(args[0]));
    return original.apply(this, args);
  };
  try {
    await work();
  } finally {
    proto.query = original;
  }
  return queries;
}

/** Runs `act` just before the first query of `work` that matches: what someone else commits in between. */
export async function interrupt<T>(match: RegExp, act: () => Promise<unknown>, work: () => PromiseLike<T>): Promise<T> {
  const proto = (handle.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client.prototype;
  const original = proto.query;
  let done = false;
  proto.query = function (this: unknown, ...args: unknown[]) {
    if (done || !match.test(textOf(args[0]))) return original.apply(this, args);
    done = true;
    return act().then(() => original.apply(this, args));
  };
  try {
    const result = await work();
    if (!done) throw new Error(`No query matches ${match}`);
    return result;
  } finally {
    proto.query = original;
  }
}
