// Runs the real ESLint config of each server app over small sources.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const apps = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../apps");

async function restricted(app, file, code) {
  const cwd = path.join(apps, app);
  const eslint = new ESLint({ cwd });
  const [result] = await eslint.lintText(code, { filePath: path.join(cwd, file) });
  assert.ok(result, `${app}/${file} is not linted`);
  return result.messages.filter((message) => message.ruleId === "no-restricted-imports");
}

const use = (name, from) => `import { ${name} } from "${from}";\nexport const used = ${name};\n`;

const RAW_IMPORTS = [
  ["eq", "drizzle-orm"],
  ["pgTable", "drizzle-orm/pg-core"],
  ["Pool", "pg"],
  ["createDb", "@repo/db/testing"],
  ["createDb", "../../../packages/db/src/client.js"],
  ["sql", "@repo/db"],
  ["createDbFromPool", "@repo/db"],
  ["createPgPool", "@repo/db"],
];

for (const app of ["api", "realtime", "worker"]) {
  test(`${app}: raw database imports fail`, async () => {
    for (const [name, from] of RAW_IMPORTS) {
      const messages = await restricted(app, "src/example.ts", use(name, from));
      assert.equal(messages.length, 1, `${name} from ${from}`);
    }
  });

  test(`${app}: the scoped entry points pass`, async () => {
    for (const [name, from] of [
      ["createRepository", "@repo/db"],
      ["eq", "@repo/db"],
      ["listWorkspaceIds", "@repo/db/lookups"],
    ]) {
      assert.deepEqual(await restricted(app, "src/example.ts", use(name, from)), []);
    }
  });

  test(`${app}: tests may use raw access`, async () => {
    const code = use("createDb", "@repo/db/testing");
    assert.deepEqual(await restricted(app, "src/example.test.ts", code), []);
    assert.deepEqual(await restricted(app, "test/example.ts", code), []);
  });
}

test("globalRepo is limited to auth and platform modules", async () => {
  const code = use("createGlobalRepo", "@repo/db/global");
  assert.equal((await restricted("api", "src/routes/tasks.ts", code)).length, 1);
  assert.equal((await restricted("worker", "src/index.ts", code)).length, 1);
  assert.deepEqual(await restricted("api", "src/routes/platform.ts", code), []);
  assert.deepEqual(await restricted("api", "src/middleware/auth-tenant.ts", code), []);
});

test("an allowed globalRepo module still cannot import Drizzle", async () => {
  const messages = await restricted("api", "src/routes/platform.ts", use("eq", "drizzle-orm"));
  assert.equal(messages.length, 1);
});

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function restrictedIn(cwd, file, code) {
  const eslint = new ESLint({ cwd });
  const [result] = await eslint.lintText(code, { filePath: path.join(cwd, file) });
  assert.ok(result, `${cwd}/${file} is not linted`);
  return result.messages.filter((message) => message.ruleId === "no-restricted-imports");
}

test("domain: database, service and I/O imports fail", async () => {
  const domain = path.join(packages, "domain");
  for (const [name, from] of [
    ["createRepository", "@repo/db"],
    ["createDb", "@repo/db/testing"],
    ["createDb", "../../db/src/client.js"],
    ["eq", "drizzle-orm"],
    ["Pool", "pg"],
    ["auth", "@repo/auth"],
    ["putObject", "@repo/storage"],
    ["charge", "@repo/billing"],
    ["readFile", "node:fs"],
  ]) {
    const messages = await restrictedIn(domain, "src/example.ts", use(name, from));
    assert.equal(messages.length, 1, `${name} from ${from}`);
  }
  assert.deepEqual(
    await restrictedIn(domain, "src/example.ts", use("WORKFLOW_SYSTEM_CATEGORIES", "@repo/shared")),
    [],
  );
});

test("frontend: @repo/domain is server-only", async () => {
  const web = path.join(apps, "web");
  assert.equal((await restrictedIn(web, "src/example.ts", use("taskMachine", "@repo/domain"))).length, 1);
  const ui = path.join(packages, "ui");
  assert.equal((await restrictedIn(ui, "src/example.ts", use("taskMachine", "@repo/domain"))).length, 1);
});

test("authz: rules are pure, loaders read only the scoped repository", async () => {
  const authz = path.join(packages, "authz");
  for (const [name, from] of [
    ["createRepository", "@repo/db"],
    ["eq", "drizzle-orm"],
    ["auth", "@repo/auth"],
    ["readFile", "node:fs"],
  ]) {
    const messages = await restrictedIn(authz, "src/authorize.ts", use(name, from));
    assert.equal(messages.length, 1, `${name} from ${from}`);
  }
  assert.deepEqual(await restrictedIn(authz, "src/load/example.ts", use("createRepository", "@repo/db")), []);
  for (const [name, from] of [
    ["eq", "drizzle-orm"],
    ["createDb", "@repo/db/testing"],
    ["createGlobalRepo", "@repo/db/global"],
  ]) {
    const messages = await restrictedIn(authz, "src/load/example.ts", use(name, from));
    assert.equal(messages.length, 1, `${name} from ${from}`);
  }
});

test("frontend: @repo/authz is server-only", async () => {
  const web = path.join(apps, "web");
  assert.equal((await restrictedIn(web, "src/example.ts", use("authorize", "@repo/authz"))).length, 1);
  const ui = path.join(packages, "ui");
  assert.equal((await restrictedIn(ui, "src/example.ts", use("authorize", "@repo/authz"))).length, 1);
});
