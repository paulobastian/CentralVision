import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client.js";
import { cameras, ptzPatrols, ptzPresets } from "../../db/schema.js";
import { AppError, badRequest, notFound, parse } from "../../lib/errors.js";
import { redis } from "../../lib/redis.js";
import { currentUser, requireAuth, requireRole } from "../auth/guard.js";
import { audit } from "../system/audit.js";
import { assertCameraPermission } from "../users/permissions.js";
import { ptz } from "./service.js";

const idParam = z.object({ id: z.uuid() });
export const MANUAL_PAUSE_SECONDS = 60;

export async function ptzRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  const guard = async (req: Parameters<typeof currentUser>[0]) => {
    const { id } = parse(idParam, req.params);
    await assertCameraPermission(currentUser(req), id, "ptz");
    return id;
  };

  app.post("/cameras/:id/ptz/move", { config: { rateLimit: { max: 600, timeWindow: "1 minute" } }, schema: { tags: ["PTZ"], summary: "Movimento contínuo (pan/tilt/zoom com velocidade)" } }, async (req) => {
    const id = await guard(req);
    const body = parse(z.object({ x: z.number().min(-1).max(1).default(0), y: z.number().min(-1).max(1).default(0), zoom: z.number().min(-1).max(1).default(0), speed: z.number().min(0.05).max(1).default(0.5) }), req.body);
    // Manual control pauses automatic patrols for this camera.
    await redis.set(`cv:ptz:manual:${id}`, "1", "EX", MANUAL_PAUSE_SECONDS);
    await ptz.move(id, body);
    return { ok: true };
  });

  app.post("/cameras/:id/ptz/stop", { config: { rateLimit: { max: 600, timeWindow: "1 minute" } }, schema: { tags: ["PTZ"], summary: "Parar movimento" } }, async (req) => {
    const id = await guard(req);
    await ptz.stop(id);
    return { ok: true };
  });

  app.get("/cameras/:id/ptz/presets", { schema: { tags: ["PTZ"], summary: "Presets salvos (sistema + câmera)" } }, async (req) => {
    const id = await guard(req);
    const saved = await db.select().from(ptzPresets).where(eq(ptzPresets.cameraId, id)).orderBy(ptzPresets.name);
    let device: { name: string; token: string }[] = [];
    let deviceError: string | null = null;
    try {
      device = await ptz.presets(id);
    } catch (err) {
      deviceError = (err as Error).message;
    }
    return { saved, device, deviceError };
  });

  app.post("/cameras/:id/ptz/presets", { schema: { tags: ["PTZ"], summary: "Salvar a posição atual como preset" } }, async (req, reply) => {
    const id = await guard(req);
    const { name } = parse(z.object({ name: z.string().trim().min(1, "Informe um nome").max(60) }), req.body);
    const token = await ptz.savePreset(id, name);
    if (!token) throw new AppError(502, "PTZ_PRESET_FAILED", "A câmera não retornou o identificador do preset");
    const [row] = await db.insert(ptzPresets).values({ cameraId: id, name, token }).returning();
    await audit(req, { action: "ptz.preset_save", targetType: "camera", targetId: id, details: { name } });
    reply.code(201);
    return row;
  });

  app.post("/cameras/:id/ptz/presets/goto", { schema: { tags: ["PTZ"], summary: "Chamar preset" } }, async (req) => {
    const id = await guard(req);
    const { token, speed } = parse(z.object({ token: z.string().min(1).max(64), speed: z.number().min(0.05).max(1).default(1) }), req.body);
    await redis.set(`cv:ptz:manual:${id}`, "1", "EX", MANUAL_PAUSE_SECONDS);
    await ptz.gotoPreset(id, token, speed);
    return { ok: true };
  });

  app.delete("/cameras/:id/ptz/presets/:presetId", { schema: { tags: ["PTZ"], summary: "Excluir preset" } }, async (req) => {
    const id = await guard(req);
    const { presetId } = parse(z.object({ id: z.uuid(), presetId: z.uuid() }), req.params);
    const [row] = await db.delete(ptzPresets).where(and(eq(ptzPresets.id, presetId), eq(ptzPresets.cameraId, id))).returning();
    if (!row) throw notFound("Preset não encontrado");
    if (row.token) await ptz.removePreset(id, row.token).catch(() => undefined);
    await audit(req, { action: "ptz.preset_delete", targetType: "camera", targetId: id, details: { name: row.name } });
    return { ok: true };
  });

  app.get("/cameras/:id/ptz/patrols", { schema: { tags: ["PTZ"], summary: "Patrulhas automáticas" } }, async (req) => {
    const id = await guard(req);
    return db.select().from(ptzPatrols).where(eq(ptzPatrols.cameraId, id));
  });

  const patrolBody = z.object({
    name: z.string().trim().min(1).max(60),
    presetIds: z.array(z.uuid()).min(2, "Uma patrulha precisa de pelo menos 2 presets").max(32),
    dwellSeconds: z.number().int().min(3).max(3600),
    enabled: z.boolean(),
  });

  app.put("/cameras/:id/ptz/patrols", { preHandler: requireRole("admin", "operator"), schema: { tags: ["PTZ"], summary: "Criar ou atualizar a patrulha da câmera" } }, async (req) => {
    const id = await guard(req);
    const body = parse(patrolBody, req.body);
    const presets = await db.select({ id: ptzPresets.id }).from(ptzPresets).where(eq(ptzPresets.cameraId, id));
    const known = new Set(presets.map((p) => p.id));
    if (body.presetIds.some((p) => !known.has(p))) throw badRequest("A patrulha contém presets de outra câmera ou inexistentes");
    const [cam] = await db.select({ hasPtz: cameras.hasPtz }).from(cameras).where(eq(cameras.id, id));
    if (!cam?.hasPtz) throw badRequest("Câmera sem PTZ");
    await db.delete(ptzPatrols).where(eq(ptzPatrols.cameraId, id));
    const [row] = await db.insert(ptzPatrols).values({ cameraId: id, ...body }).returning();
    await audit(req, { action: "ptz.patrol", targetType: "camera", targetId: id, details: { enabled: body.enabled, presets: body.presetIds.length } });
    return row;
  });
}
