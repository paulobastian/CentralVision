import type { FastifyInstance } from "fastify";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client.js";
import { cameraGroups } from "../../db/schema.js";
import { conflict, isUniqueViolation, notFound, parse, parsePartial } from "../../lib/errors.js";
import { publish } from "../../lib/redis.js";
import { requireAuth, requireRole } from "../auth/guard.js";
import { audit } from "../system/audit.js";

const body = z.object({
  name: z.string().trim().min(1, "Informe o nome").max(80),
  description: z.string().trim().max(255).nullable().optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Cor inválida")
    .default("#3b82f6"),
  sortOrder: z.number().int().min(0).max(10000).default(0),
});

const idParam = z.object({ id: z.uuid("ID inválido") });

export async function groupRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/", { schema: { tags: ["Grupos"], summary: "Listar grupos de câmeras" } }, async () =>
    db.select().from(cameraGroups).orderBy(asc(cameraGroups.sortOrder), asc(cameraGroups.name)),
  );

  app.post("/", { preHandler: requireRole("admin"), schema: { tags: ["Grupos"], summary: "Criar grupo" } }, async (req, reply) => {
    const data = parse(body, req.body);
    try {
      const [group] = await db.insert(cameraGroups).values(data).returning();
      await audit(req, { action: "group.create", targetType: "group", targetId: group!.id, details: { name: data.name } });
      reply.code(201);
      return group;
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Já existe um grupo com este nome");
      throw err;
    }
  });

  app.patch("/:id", { preHandler: requireRole("admin"), schema: { tags: ["Grupos"], summary: "Editar grupo" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const data = parsePartial(body, req.body);
    try {
      const [group] = await db.update(cameraGroups).set(data).where(eq(cameraGroups.id, id)).returning();
      if (!group) throw notFound("Grupo não encontrado");
      await audit(req, { action: "group.update", targetType: "group", targetId: id, details: data });
      await publish({ type: "camera.changed", cameraId: null });
      return group;
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("Já existe um grupo com este nome");
      throw err;
    }
  });

  app.delete("/:id", { preHandler: requireRole("admin"), schema: { tags: ["Grupos"], summary: "Excluir grupo (câmeras ficam sem grupo)" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const [group] = await db.delete(cameraGroups).where(eq(cameraGroups.id, id)).returning();
    if (!group) throw notFound("Grupo não encontrado");
    await audit(req, { action: "group.delete", targetType: "group", targetId: id, details: { name: group.name } });
    await publish({ type: "camera.changed", cameraId: null });
    return { ok: true };
  });
}
