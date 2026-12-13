/**
 * Wraps a drizzle query builder so chained calls cannot drop the scope.
 * `overrides` replace builder methods; a method that returns the builder itself
 * returns the guarded wrapper instead, so drizzle's types and chaining still work.
 */
export function guardBuilder<T extends object>(
  builder: T,
  overrides: Record<string, (...args: never[]) => unknown>,
): T {
  const proxy: T = new Proxy(builder, {
    get(target, property) {
      const override = typeof property === "string" && Object.hasOwn(overrides, property)
        ? overrides[property]
        : undefined;
      const value = override ?? Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, target, args);
        return result === target ? proxy : result;
      };
    },
  });
  return proxy;
}
