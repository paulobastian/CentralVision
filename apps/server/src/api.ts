process.env.SERVICE_NAME ??= "api";

const { env } = await import("./config/env.js");
const { logger } = await import("./lib/logger.js");
const { runMigrations } = await import("./db/migrate.js");
const { ensureInitialAdmin } = await import("./db/bootstrap.js");
const { buildApp } = await import("./app.js");
const { scheduleReconcile } = await import("./modules/cameras/service.js");
const { pool } = await import("./db/client.js");
const { redis } = await import("./lib/redis.js");
const { startLogShipping } = await import("./modules/system/logs.js");

async function main() {
  startLogShipping();
  await runMigrations();
  await ensureInitialAdmin();
  const app = await buildApp();
  await app.listen({ host: env.API_HOST, port: env.API_PORT });
  // MediaMTX authenticates API calls against this server, so reconcile only after listening.
  scheduleReconcile(1000);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Encerrando API");
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await app.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    redis.disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

process.on("unhandledRejection", (err) => logger.error({ err }, "Promise rejeitada sem tratamento"));

main().catch((err) => {
  logger.fatal({ err }, "Falha ao iniciar a API");
  process.exit(1);
});
