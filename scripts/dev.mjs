import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import process from "node:process";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

const require = createRequire(new URL("../package.json", import.meta.url));
const turboBin = require.resolve("turbo/bin/turbo");
const turbo = spawn(process.execPath, [turboBin, "run", "dev"], {
  cwd: process.cwd(),
  env: process.env,
  stdio: "inherit",
});

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    if (turbo.exitCode === null) turbo.kill(signal);
  });
}

turbo.on("error", (error) => {
  console.error("Could not start Turborepo dev stack:", error);
  process.exitCode = 1;
});
turbo.on("exit", (code, signal) => {
  if (signal && !stopping) {
    process.kill(process.pid, signal);
    return;
  }
  process.exitCode = code ?? 1;
});
