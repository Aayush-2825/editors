import { handle } from "./fixtures.js";

/** Every query of every pooled connection while `work` runs. */
export async function queriesOf(work: () => Promise<unknown>): Promise<number> {
  const proto = (handle.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client.prototype;
  const original = proto.query;
  let queries = 0;
  proto.query = function (this: unknown, ...args: unknown[]) {
    queries += 1;
    return original.apply(this, args);
  };
  try {
    await work();
  } finally {
    proto.query = original;
  }
  return queries;
}
