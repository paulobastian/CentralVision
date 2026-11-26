import type { FastifyInstance } from "fastify";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client.js";
import { cameras, events } from "../../db/schema.js";
import { forbidden, notFound, parse } from "../../lib/errors.js";
import { currentUser, requireAuth, requireRole } from "../auth/guard.js";
import { audit } from "../system/audit.js";
import { getCameraAccess, type AuthUser } from "../users/permissions.js";
import { EVENT_TYPES } from "./service.js";

const listQuery = z.object({
  cameraId: z.uuid().optional(),
  type: z.string().max(40).optional(),
  severity: z.enum(["info", "warning", "critical"]).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  acknowledged: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Non-admins only see events from cameras they can view (never system-wide events such as logins). */
async function scopeCondition(user: AuthUser): Promise<SQL | undefined> {
  if (user.role === "admin") return undefined;
  const ids = [...(await getCameraAccess(user)).keys()];
  if (ids.length === 0) return sql`false`;
  return inArray(events.cameraId, ids);
}

export async function eventRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/types", { schema: { tags: ["Eventos"], summary: "Tipos de evento" } }, async () =>
    Object.entries(EVENT_TYPES).map(([id, v]) => ({ id, label: v.label, severity: v.severity })),
  );

  app.get("/", { schema: { tags: ["Eventos"], summary: "Listar eventos com filtros" } }, async (req) => {
    const q = parse(listQuery, req.query);
    const user = currentUser(req);
    const conds: SQL[] = [];
    const scope = await scopeCondition(user);
    if (scope) conds.push(scope);
    if (q.cameraId) conds.push(eq(events.cameraId, q.cameraId));
    if (q.type) conds.push(eq(events.type, q.type));
    if (q.severity) conds.push(eq(events.severity, q.severity));
    if (q.from) conds.push(gte(events.startedAt, q.from));
    if (q.to) conds.push(lte(events.startedAt, q.to));
    if (q.acknowledged === "true") conds.push(isNotNull(events.acknowledgedAt));
    if (q.acknowledged === "false") conds.push(isNull(events.acknowledgedAt));
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [count]] = await Promise.all([
      db
        .select({ event: events, cameraName: cameras.name })
        .from(events)
        .leftJoin(cameras, eq(cameras.id, events.cameraId))
        .where(where)
        .orderBy(desc(events.startedAt))
        .limit(q.limit)
        .offset(q.offset),
      db.select({ total: sql<number>`count(*)::int` }).from(events).where(where),
    ]);
    return { total: count?.total ?? 0, items: rows.map((r) => ({ ...r.event, cameraName: r.cameraName })) };
  });

  app.get("/summary", { schema: { tags: ["Eventos"], summary: "Resumo de eventos das últimas 24 horas" } }, async (req) => {
    const user = currentUser(req);
    const scope = await scopeCondition(user);
    const since = new Date(Date.now() - 24 * 3600_000);
    const rows = await db
      .select({ type: events.type, severity: events.severity, total: sql<number>`count(*)::int` })
      .from(events)
      .where(and(gte(events.startedAt, since), scope))
      .groupBy(events.type, events.severity);
    const [unack] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(events)
      .where(and(isNull(events.acknowledgedAt), sql`${events.severity} <> 'info'`, scope));
    return { since, byType: rows, unacknowledged: unack?.total ?? 0 };
  });

  app.post("/:id/ack", { preHandler: requireRole("admin", "operator"), schema: { tags: ["Eventos"], summary: "Reconhecer evento" } }, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const user = currentUser(req);
    const [event] = await db.select().from(events).where(eq(events.id, id));
    if (!event) throw notFound("Evento não encontrado");
    if (user.role !== "admin" && (!event.cameraId || !(await getCameraAccess(user)).has(event.cameraId))) throw forbidden();
    await db.update(events).set({ acknowledgedAt: new Date(), acknowledgedBy: user.id }).where(eq(events.id, id));
    await audit(req, { action: "event.ack", targetType: "event", targetId: id });
    return { ok: true };
  });

  app.post("/ack-all", { preHandler: requireRole("admin"), schema: { tags: ["Eventos"], summary: "Reconhecer todos os eventos pendentes" } }, async (req) => {
    const user = currentUser(req);
    const updated = await db.update(events).set({ acknowledgedAt: new Date(), acknowledgedBy: user.id }).where(isNull(events.acknowledgedAt)).returning({ id: events.id });
    await audit(req, { action: "event.ack_all", details: { count: updated.length } });
    return { acknowledged: updated.length };
  });
}
