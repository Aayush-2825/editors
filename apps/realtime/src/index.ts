import { createServer } from "node:http";
import { hasRole } from "@repo/auth";
import type { WorkspaceRole } from "@repo/shared";

const port = Number(process.env.REALTIME_PORT ?? process.env.PORT ?? 4001);
const host = process.env.HOST ?? "0.0.0.0";

export const realtimeChannels: readonly WorkspaceRole[] = [
  "agency_owner",
  "project_manager",
  "editor",
  "scriptwriter",
];
export { hasRole };

const server = createServer((req, res) => {
  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", service: "realtime" }));
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.listen(port, host, () => {
  console.log(`Realtime server listening on http://${host}:${port}`);
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down realtime server...`);
  server.close(() => process.exit(0));
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
