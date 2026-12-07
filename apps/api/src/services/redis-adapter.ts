import type { RedisClientLike } from "@repo/auth";
import type { Redis } from "ioredis";

export function toAuthRedisAdapter(redis: Redis): RedisClientLike {
  return {
    get: (key) => redis.get(key),
    set: (key, value, ...args) => {
      if (args.length === 2 && args[0] === "EX" && typeof args[1] === "number") {
        return redis.set(key, value, "EX", args[1]);
      }
      return redis.set(key, value);
    },
    del: (...keys) => redis.del(...keys),
    getdel: (key) => redis.getdel(key),
    incr: (key) => redis.incr(key),
    expire: (key, seconds) => redis.expire(key, seconds),
    eval: (script, numkeys, ...args) => redis.eval(script, numkeys, ...args),
    quit: () => redis.quit(),
  };
}
