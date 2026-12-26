/** Everybody's names are asked about by the one proxy, so no single name may use up what it can ask. */
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHealthRoutes } from "./health.js";

const PER_NAME = 30;
const OVERALL = 300;

let app: FastifyInstance;
let lookups: string[] = [];

beforeEach(async () => {
  lookups = [];
  app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(rateLimit, { global: true, max: 120, timeWindow: 60_000, skipOnError: true });
  await app.register(
    createHealthRoutes({
      checkPostgres: async () => {},
      checkRedis: async () => {},
      domainConfig: {
        nodeEnv: "test",
        rootDomain: "localhost",
        appDomain: "app.localhost",
        apiDomain: "api.localhost",
        realtimeDomain: "ws.localhost",
        appUrl: "http://localhost:3000",
        apiUrl: "http://localhost:4000",
      },
      isWorkspaceSlugActive: async (slug) => {
        lookups.push(slug);
        return slug.startsWith("studio");
      },
    }),
  );
});
afterEach(() => app.close());

const ask = async (domain: string) =>
  (await app.inject({ method: "GET", url: "/internal/caddy/allow-domain", query: { domain } })).statusCode;
const times = async (count: number, domain: (index: number) => string) => {
  const answers: number[] = [];
  for (let index = 0; index < count; index += 1) answers.push(await ask(domain(index)));
  return answers;
};
const all = (count: number, status: number) => Array.from({ length: count }, () => status);

describe("how often a name may be asked about", () => {
  it("refuses a name that is asked about too often, and still answers for the others", async () => {
    const answers = await times(OVERALL + 100, () => "guess.localhost");
    expect(answers.slice(0, PER_NAME)).toEqual(all(PER_NAME, 403));
    expect(answers.slice(PER_NAME)).toEqual(all(OVERALL + 100 - PER_NAME, 429));
    expect(lookups).toHaveLength(PER_NAME);
    expect(await ask("studio-a.localhost")).toBe(200);
  });

  it("counts every spelling of a name as that name", async () => {
    const spellings = ["studio-a.localhost", "STUDIO-A.localhost", "studio-a.localhost."];
    expect(await times(PER_NAME, (index) => spellings[index % spellings.length]!)).toEqual(all(PER_NAME, 200));
    for (const spelling of spellings) expect(await ask(spelling)).toBe(429);
  });

  it("counts everything that is no name together", async () => {
    const answers = await times(OVERALL + 100, (index) => `http://no-name-${index}/`);
    expect(answers.slice(0, PER_NAME)).toEqual(all(PER_NAME, 400));
    expect(answers.slice(PER_NAME)).toEqual(all(OVERALL + 100 - PER_NAME, 429));
    expect(await ask("studio-a.localhost")).toBe(200);
  });

  it("still answers only so many in all, whatever they are about", async () => {
    const answers = await times(OVERALL + 10, (index) => `guess-${index}.localhost`);
    expect(answers).toEqual([...all(OVERALL, 403), ...all(10, 429)]);
  });
});
