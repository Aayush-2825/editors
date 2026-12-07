import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

const appRequire = createRequire(path.join(process.cwd(), "package.json"));
const tscBin = appRequire.resolve("typescript/bin/tsc");
const distDir = path.resolve(process.cwd(), "dist");

function collectJsFiles(dir, files = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(fullPath, files);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      files.push(fullPath);
    }
  }
  return files;
}

/**
 * Computes a deterministic SHA-256 fingerprint over compiled `.js` file contents
 * in `dist/`. Ignores filesystem metadata/atime updates (e.g. OneDrive sync).
 */
function computeDistFingerprint() {
  const files = collectJsFiles(distDir).sort();
  if (files.length === 0) {
    return "";
  }
  const hash = createHash("sha256");
  for (const file of files) {
    const rel = path.relative(distDir, file);
    hash.update(rel);
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function hasDistEntrypoint() {
  try {
    return statSync(path.join(distDir, "index.js")).isFile();
  } catch {
    return false;
  }
}

// Build once upfront so dist/index.js exists before launching the service.
const initialBuild = spawnSync(
  process.execPath,
  [tscBin, "-p", "tsconfig.build.json"],
  { stdio: "inherit" },
);

if (initialBuild.status !== 0 || !hasDistEntrypoint()) {
  process.exit(initialBuild.status ?? 1);
}

let runningFingerprint = computeDistFingerprint();
let shuttingDown = false;
let nodeServer = null;
let restartInFlight = false;
let restartQueued = false;

function startNodeServer() {
  if (shuttingDown) {
    return;
  }
  const child = spawn(
    process.execPath,
    ["--env-file-if-exists=../../.env", "dist/index.js"],
    { stdio: "inherit" },
  );
  nodeServer = child;

  child.on("exit", (code) => {
    if (nodeServer === child) {
      nodeServer = null;
    }
    if (!shuttingDown && !restartInFlight && code !== null && code !== 0) {
      console.error(`[dev-node-service] Service exited with code ${code}`);
    }
  });
}

async function stopNodeServer(signal = "SIGTERM") {
  const child = nodeServer;
  if (!child || child.exitCode !== null) {
    nodeServer = null;
    return;
  }

  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    child.once("exit", finish);
    child.kill(signal);

    setTimeout(() => {
      if (!settled && child.exitCode === null) {
        child.kill("SIGKILL");
      }
      finish();
    }, 3_000).unref();
  });

  if (nodeServer === child) {
    nodeServer = null;
  }
}

async function restartIfDistChanged() {
  const nextFingerprint = computeDistFingerprint();
  if (!nextFingerprint || nextFingerprint === runningFingerprint) {
    return;
  }

  if (restartInFlight) {
    restartQueued = true;
    return;
  }

  restartInFlight = true;
  try {
    runningFingerprint = nextFingerprint;
    await stopNodeServer("SIGTERM");
    startNodeServer();
  } finally {
    restartInFlight = false;
    if (restartQueued && !shuttingDown) {
      restartQueued = false;
      await restartIfDistChanged();
    }
  }
}

startNodeServer();

const tscWatch = spawn(
  process.execPath,
  [tscBin, "-p", "tsconfig.build.json", "--watch", "--preserveWatchOutput"],
  { stdio: ["ignore", "pipe", "pipe"] },
);

let stdoutBuffer = "";
tscWatch.stdout.on("data", (chunk) => {
  const text = chunk.toString();
  process.stdout.write(text);
  stdoutBuffer += text;

  const lines = stdoutBuffer.split(/\r?\n/);
  stdoutBuffer = lines.pop() ?? "";
  for (const line of lines) {
    if (/Found 0 errors\./i.test(line)) {
      void restartIfDistChanged();
    }
  }
});

tscWatch.stderr.on("data", (chunk) => {
  process.stderr.write(chunk);
});

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (tscWatch.exitCode === null) {
    tscWatch.kill(signal);
  }
  await stopNodeServer(signal);
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

tscWatch.on("exit", (code) => {
  if (!shuttingDown && code && code !== 0) {
    void shutdown("SIGTERM").then(() => process.exit(code));
  }
});
