import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../../config/env.js";
import { safeEqual } from "../../lib/crypto.js";
import { notFound, parse } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { currentUser, requireAuth } from "../auth/guard.js";
import { signStreamToken, STREAM_TOKEN_TTL_SECONDS, verifyStreamToken } from "../auth/tokens.js";
import { getCameraOrThrow } from "../cameras/service.js";
import { assertCameraPermission } from "../users/permissions.js";
import { pathNames } from "./mediamtx.js";

export async function streamRoutes(app: FastifyInstance) {
  app.post(
    "/cameras/:id/stream-token",
    { preHandler: requireAuth, config: { rateLimit: { max: 240, timeWindow: "1 minute" } }, schema: { tags: ["Streaming"], summary: "Emitir token de visualização ao vivo (WebRTC/HLS)" } },
    async (req) => {
      const { id } = parse(z.object({ id: z.uuid() }), req.params);
      const user = currentUser(req);
      await assertCameraPermission(user, id, "view");
      const cam = await getCameraOrThrow(id);
      if (!cam) throw notFound("Câmera não encontrada");
      const token = await signStreamToken({ sub: user.id, cam: id, act: "read" });
      const main = cam.transcode ? pathNames.transcoded(id) : pathNames.main(id);
      const sub = cam.transcode ? main : cam.streamUrlSub ? pathNames.sub(id) : main;
      return {
        token,
        expiresIn: STREAM_TOKEN_TTL_SECONDS,
        paths: { main, sub },
        whep: { main: `/live/${main}/whep`, sub: `/live/${sub}/whep` },
        hls: { main: `/hls/${main}/index.m3u8`, sub: `/hls/${sub}/index.m3u8` },
      };
    },
  );
}

const authBody = z.object({
  user: z.string().optional().default(""),
  password: z.string().optional().default(""),
  token: z.string().optional().default(""),
  ip: z.string().optional(),
  action: z.string(),
  path: z.string().optional().default(""),
  protocol: z.string().optional(),
  id: z.string().nullable().optional(),
  query: z.string().optional().default(""),
});

/** Endpoint called by MediaMTX for every publisher/reader/API request. Never exposed through the gateway. */
export async function internalRoutes(app: FastifyInstance) {
  app.post("/mediamtx/auth", { config: { rateLimit: false }, schema: { hide: true } }, async (req, reply) => {
    if (req.headers["x-forwarded-for"]) return reply.code(403).send();
    const body = authBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send();
    const b = body.data;

    if (b.user === env.MEDIAMTX_INTERNAL_USER && b.password && safeEqual(b.password, env.MEDIAMTX_INTERNAL_PASSWORD)) {
      return reply.code(200).send();
    }

    if (b.action === "read" && (b.protocol === "webrtc" || b.protocol === "hls")) {
      const token = new URLSearchParams(b.query).get("token") || b.token || b.password;
      const parsed = pathNames.parse(b.path);
      if (token && parsed) {
        try {
          const claims = await verifyStreamToken(token);
          if (claims.act === "read" && claims.cam === parsed.cameraId) return reply.code(200).send();
        } catch {
          // fall through to 401
        }
      }
    }

    logger.debug({ action: b.action, path: b.path, protocol: b.protocol, ip: b.ip }, "Acesso ao streaming negado");
    return reply.code(401).send();
  });
}
