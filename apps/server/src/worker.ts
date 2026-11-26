import { writeFile } from "node:fs/promises";

process.env.SERVICE_NAME ??= "worker";
// Docker: /tmp (read by the compose healthcheck). Termux has no /tmp, so HEARTBEAT_FILE overrides it.
const HEARTBEAT_FILE = process.env.HEARTBEAT_FILE || "/tmp/cv-heartbeat";

await import("./config/env.js");
const { logger } = await import("./lib/logger.js");
const { runMigrations } = await import("./db/migrate.js");
const { pool } = await import("./db/client.js");
const { redis } = await import("./lib/redis.js");
const { every, stopAll } = await import("./worker/scheduler.js");
const { superviseOnce } = await import("./worker/supervisor.js");
const { reconcileAll } = await import("./modules/streaming/reconcile.js");
const { cleanupExpiredSessions } = await import("./modules/auth/service.js");
const { registerPhaseJobs, stopPhaseJobs } = await import("./worker/jobs.js");
const { startLogShipping } = await import("./modules/system/logs.js");

async function main() {
  startLogShipping();
  await runMigrations();
  logger.info("Worker iniciado");

  every("heartbeat", 10_000, async () => {
    // The file lets the container healthcheck detect a stuck event loop even when Redis is down.
    await writeFile(HEARTBEAT_FILE, String(Date.now())).catch(() => undefined);
    await redis.set("cv:worker:heartbeat", String(Date.now()), "EX", 60);
  });
  every("reconcile-streams", 20_000, () => reconcileAll());
  every("camera-supervisor", 5_000, () => superviseOnce());
  every("session-cleanup", 3_600_000, () => cleanupExpiredSessions());
  await registerPhaseJobs();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Encerrando worker");
    stopAll();
    await stopPhaseJobs();
    await pool.end().catch(() => undefined);
    redis.disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

process.on("unhandledRejection", (err) => logger.error({ err }, "Promise rejeitada sem tratamento"));

main().catch((err) => {
  logger.fatal({ err }, "Falha ao iniciar o worker");
  process.exit(1);
});
