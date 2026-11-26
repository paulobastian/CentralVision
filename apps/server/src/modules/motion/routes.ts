import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { events, motionSettings } from "../../db/schema.js";
import { forbidden, notFound, parse } from "../../lib/errors.js";
import { redis } from "../../lib/redis.js";
import { currentUser, requireAuth, requireRole } from "../auth/guard.js";
import { getCameraOrThrow } from "../cameras/service.js";
import { createEvent } from "../events/service.js";
import { audit } from "../system/audit.js";
import { assertCameraPermission, getCameraAccess } from "../users/permissions.js";

const point = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);
const motionBody = z.object({
  enabled: z.boolean(),
  source: z.enum(["server", "onvif"]),
  sensitivity: z.number().int().min(1).max(100),
  minAreaPercent: z.number().min(0.1).max(50),
  cooldownSeconds: z.number().int().min(2).max(600),
  notify: z.boolean(),
  zones: z
    .array(z.object({ id: z.string().min(1).max(40), kind: z.enum(["include", "exclude"]), points: z.array(point).min(3, "Cada zona precisa de pelo menos 3 pontos").max(32) }))
    .max(16),
});

export async function motionRoutes(app: FastifyInstance) {
  app.get("/cameras/:id/motion", { preHandler: requireAuth, schema: { tags: ["Movimento"], summary: "Configuração de detecção de movimento" } }, async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await assertCameraPermission(currentUser(req), id, "view");
    const [row] = await db.select().from(motionSettings).where(eq(motionSettings.cameraId, id));
    if (!row) throw notFound("Câmera não encontrada");
    return row;
  });

  app.put("/cameras/:id/motion", { preHandler: [requireAuth, requireRole("admin")], schema: { tags: ["Movimento"], summary: "Alterar detecção de movimento (sensibilidade, zonas, origem)" } }, async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const body = parse(motionBody, req.body);
    const cam = await getCameraOrThrow(id);
    if (!cam) throw notFound("Câmera não encontrada");
    const [row] = await db.insert(motionSettings).values({ cameraId: id, ...body }).onConflictDoUpdate({ target: motionSettings.cameraId, set: body }).returning();
    await audit(req, { action: "motion.update", targetType: "camera", targetId: id, details: { ...body, zones: body.zones.length } });
    await createEvent({ type: "config_changed", cameraId: id, message: `Detecção de movimento de "${cam.name}" ${body.enabled ? "configurada" : "desativada"} por ${currentUser(req).username}`, notify: false });
    return row;
  });

  app.get("/cameras/:id/motion/status", { preHandler: requireAuth, config: { rateLimit: { max: 180, timeWindow: "1 minute" } }, schema: { tags: ["Movimento"], summary: "Nível de movimento em tempo real (ajuste de sensibilidade)" } }, async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await assertCameraPermission(currentUser(req), id, "view");
    const raw = await redis.get(`cv:motion:status:${id}`);
    return raw ? JSON.parse(raw) : { running: false, active: false, score: 0, error: null };
  });

  app.get("/events/:id/snapshot", { preHandler: requireAuth, schema: { tags: ["Eventos"], summary: "Imagem capturada no evento" } }, async (req, reply) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const user = currentUser(req);
    const [event] = await db.select().from(events).where(eq(events.id, id));
    if (!event?.data?.snapshot) throw notFound("Evento sem imagem");
    if (user.role !== "admin" && (!event.cameraId || !(await getCameraAccess(user)).get(event.cameraId)?.view)) throw forbidden();
    const file = path.join(env.RECORDINGS_PATH, ".snapshots", `${event.id}.jpg`);
    if (!(await stat(file).catch(() => null))) throw notFound("Imagem do evento não está mais disponível");
    reply.header("Content-Type", "image/jpeg").header("Cache-Control", "private, max-age=86400");
    return reply.send(createReadStream(file));
  });
}
