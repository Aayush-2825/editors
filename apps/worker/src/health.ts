import { createServer, type Server } from "node:http";

export interface WorkerHealthStatus {
  status: "ok";
  service: "worker";
  redisStatus: string;
  emailWorkerRunning: boolean;
  /** §6.5 outbox metrics; null until the first read. */
  outbox: { lagSeconds: number; pending: number; dead: number } | null;
}

export interface CreateWorkerHealthServerOptions {
  getStatus: () => WorkerHealthStatus;
}

export function createWorkerHealthServer(options: CreateWorkerHealthServerOptions): Server {
  return createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    if (pathname === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(options.getStatus()));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });
}
