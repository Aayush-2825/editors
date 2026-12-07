import { Redis, type RedisOptions } from "ioredis";

export interface RedisClientLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: (string | number)[]): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  getdel?: (key: string) => Promise<string | null>;
  incr?: (key: string) => Promise<number>;
  expire?: (key: string, seconds: number) => Promise<number>;
  eval?: (script: string, numkeys: number, ...args: (string | number)[]) => Promise<unknown>;
  quit?: () => Promise<unknown>;
}

export interface SecondaryStorageAdapter {
  get: (key: string) => Promise<string | null>;
  getAndDelete: (key: string) => Promise<string | null>;
  increment: (key: string, ttl: number) => Promise<number>;
  set: (key: string, value: string, ttl?: number) => Promise<void>;
  delete: (key: string) => Promise<void>;
}

const INCREMENT_WITH_FIXED_TTL_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 and tonumber(ARGV[1]) > 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return current
`;

export function createRedisClient(
  redisUrl: string,
  options?: Omit<RedisOptions, "lazyConnect">,
): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    ...options,
  });
}

export function createRedisSecondaryStorage(
  redis: RedisClientLike,
  keyPrefix = "ba:",
): SecondaryStorageAdapter {
  const prefixKey = (key: string) => `${keyPrefix}${key}`;

  return {
    get: async (key: string) => {
      return redis.get(prefixKey(key));
    },
    getAndDelete: async (key: string) => {
      const fullKey = prefixKey(key);
      if (typeof redis.getdel === "function") {
        return redis.getdel(fullKey);
      }
      const value = await redis.get(fullKey);
      if (value !== null) {
        await redis.del(fullKey);
      }
      return value;
    },
    increment: async (key: string, ttl: number) => {
      const fullKey = prefixKey(key);
      const ttlSeconds = Math.max(1, Math.ceil(ttl));
      if (typeof redis.eval === "function") {
        const result = await redis.eval(
          INCREMENT_WITH_FIXED_TTL_LUA,
          1,
          fullKey,
          ttlSeconds,
        );
        return Number(result);
      }
      if (typeof redis.incr === "function") {
        const next = await redis.incr(fullKey);
        if (next === 1 && typeof redis.expire === "function") {
          await redis.expire(fullKey, ttlSeconds);
        }
        return next;
      }
      const currentRaw = await redis.get(fullKey);
      const next = (currentRaw ? Number.parseInt(currentRaw, 10) || 0 : 0) + 1;
      await redis.set(fullKey, String(next), "EX", ttlSeconds);
      return next;
    },
    set: async (key: string, value: string, ttl?: number) => {
      const fullKey = prefixKey(key);
      if (typeof ttl === "number" && ttl > 0) {
        await redis.set(fullKey, value, "EX", Math.ceil(ttl));
      } else {
        await redis.set(fullKey, value);
      }
    },
    delete: async (key: string) => {
      await redis.del(prefixKey(key));
    },
  };
}
