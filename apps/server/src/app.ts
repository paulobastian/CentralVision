import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyBaseLogger, type FastifyError } from "fastify";
import { env } from "./config/env.js";
import { AppError } from "./lib/errors.js";
import { logger } from "./lib/logger.js";
import { redis } from "./lib/redis.js";
import { authRoutes } from "./modules/auth/routes.js";
import { cameraRoutes } from "./modules/cameras/routes.js";
import { groupRoutes } from "./modules/groups/routes.js";
import { realtimeRoutes } from "./modules/realtime/routes.js";
import { internalRoutes, streamRoutes } from "./modules/streaming/routes.js";
import { healthReport } from "./modules/system/health.js";
import { userRoutes } from "./modules/users/routes.js";
import { registerPhaseRoutes } from "./routes.js";

export async function buildApp() {
  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 2 * 1024 * 1024,
    genReqId: () => crypto.randomUUID(),
  });

  // Zod validates inside handlers; route JSON schemas exist only for OpenAPI documentation.
  app.setValidatorCompiler(() => () => true);

  app.setErrorHandler((error: FastifyError | AppError, req, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, details: error.details } });
    }
    const status = error.statusCode ?? 500;
    if (status === 429) {
      return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "Muitas requisições. Aguarde alguns instantes e tente novamente." } });
    }
    if (status === 413) return reply.code(413).send({ error: { code: "PAYLOAD_TOO_LARGE", message: "Arquivo ou dados grandes demais" } });
    if (status < 500) {
      return reply.code(status).send({ error: { code: error.code ?? "BAD_REQUEST", message: "Requisição inválida" } });
    }
    req.log.error({ err: error }, "Erro não tratado");
    return reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: `Erro interno do servidor. Código para suporte: ${req.id}` } });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: "NOT_FOUND", message: "Rota não encontrada" } }));

  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "same-origin" } });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: "1 minute",
    redis,
    nameSpace: "cv:ratelimit:",
    skipOnError: true,
    keyGenerator: (req) => req.ip,
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  await app.register(swagger, {
    openapi: {
      info: { title: "Central Vision API", version: env.APP_VERSION, description: "API REST do Central Vision. Autentique com POST /api/auth/login e envie o token no cabeçalho Authorization: Bearer." },
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
      security: [{ bearer: [] }],
    },
  });
  await app.register(swaggerUi, { routePrefix: "/api/docs", uiConfig: { docExpansion: "list", deepLinking: true } });

  app.get("/api/health/live", { config: { rateLimit: false }, schema: { hide: true } }, async () => ({ ok: true }));

  app.get("/api/health", { config: { rateLimit: false }, schema: { tags: ["Sistema"], summary: "Verificação de saúde dos serviços" } }, async (_req, reply) => {
    const report = await healthReport();
    return reply.code(report.status === "down" ? 503 : 200).send({ ...report, version: env.APP_VERSION, time: new Date().toISOString() });
  });

  await app.register(authRoutes, { prefix: "/api/auth" });
  await app.register(userRoutes, { prefix: "/api/users" });
  await app.register(groupRoutes, { prefix: "/api/groups" });
  await app.register(cameraRoutes, { prefix: "/api/cameras" });
  await app.register(streamRoutes, { prefix: "/api" });
  await app.register(realtimeRoutes, { prefix: "/api/realtime" });
  await app.register(internalRoutes, { prefix: "/internal" });
  await registerPhaseRoutes(app);

  return app;
}
