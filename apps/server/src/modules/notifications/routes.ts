import type { FastifyInstance } from "fastify";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client.js";
import { notificationChannels, notificationDeliveries } from "../../db/schema.js";
import { AppError, badRequest, notFound, parse, parsePartial, validationError } from "../../lib/errors.js";
import { secretBox } from "../../lib/secrets.js";
import { currentUser, requireAuth, requireRole } from "../auth/guard.js";
import { EVENT_TYPES } from "../events/service.js";
import { audit } from "../system/audit.js";
import { getSetting, setSetting, settingSchemas } from "../system/settings.js";
import { isProviderType, providers } from "./providers.js";
import { decryptConfig, maskConfig, mergeSecrets, sendToChannel } from "./service.js";

const channelBody = z.object({
  type: z.enum(["email", "telegram", "webhook"]),
  name: z.string().trim().min(1, "Informe um nome").max(80),
  enabled: z.boolean().default(true),
  eventTypes: z.array(z.enum(Object.keys(EVENT_TYPES) as [string, ...string[]])).max(50).default([]),
  minSeverity: z.enum(["info", "warning", "critical"]).default("warning"),
  config: z.record(z.string(), z.unknown()),
});

function validateConfig(type: string, config: Record<string, unknown>) {
  if (!isProviderType(type)) throw badRequest("Tipo de canal não suportado");
  const result = providers[type].schema.safeParse(config);
  if (!result.success) throw validationError(result.error);
  return result.data as Record<string, unknown>;
}

const serialize = (c: typeof notificationChannels.$inferSelect) => ({
  id: c.id,
  type: c.type,
  name: c.name,
  enabled: c.enabled,
  eventTypes: c.eventTypes,
  minSeverity: c.minSeverity,
  config: maskConfig(c.type, decryptConfig(c)),
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

export async function notificationRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireRole("admin"));

  app.get("/providers", { schema: { tags: ["Notificações"], summary: "Tipos de canal disponíveis" } }, async () =>
    Object.values(providers).map((p) => ({ type: p.type, label: p.label, secretFields: p.secretFields })),
  );

  app.get("/channels", { schema: { tags: ["Notificações"], summary: "Listar canais" } }, async () => (await db.select().from(notificationChannels).orderBy(notificationChannels.name)).map(serialize));

  app.post("/channels", { schema: { tags: ["Notificações"], summary: "Criar canal (e-mail, Telegram ou webhook)" } }, async (req, reply) => {
    const body = parse(channelBody, req.body);
    const config = validateConfig(body.type, body.config);
    const [channel] = await db
      .insert(notificationChannels)
      .values({ type: body.type, name: body.name, enabled: body.enabled, eventTypes: body.eventTypes, minSeverity: body.minSeverity, configEnc: secretBox.encrypt(JSON.stringify(config)) })
      .returning();
    await audit(req, { action: "notification.create", targetType: "channel", targetId: channel!.id, details: { type: body.type, name: body.name } });
    reply.code(201);
    return serialize(channel!);
  });

  app.patch("/channels/:id", { schema: { tags: ["Notificações"], summary: "Editar canal (segredos em branco são mantidos)" } }, async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const [existing] = await db.select().from(notificationChannels).where(eq(notificationChannels.id, id));
    if (!existing) throw notFound("Canal não encontrado");
    const body = parsePartial(channelBody.omit({ type: true }), req.body);
    const update: Partial<typeof notificationChannels.$inferInsert> = { ...body, config: undefined } as never;
    delete (update as Record<string, unknown>).config;
    if (body.config) {
      const merged = mergeSecrets(existing.type, body.config, decryptConfig(existing));
      update.configEnc = secretBox.encrypt(JSON.stringify(validateConfig(existing.type, merged)));
    }
    const [channel] = await db.update(notificationChannels).set(update).where(eq(notificationChannels.id, id)).returning();
    await audit(req, { action: "notification.update", targetType: "channel", targetId: id, details: { fields: Object.keys(body) } });
    return serialize(channel!);
  });

  app.delete("/channels/:id", { schema: { tags: ["Notificações"], summary: "Excluir canal" } }, async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const [channel] = await db.delete(notificationChannels).where(eq(notificationChannels.id, id)).returning();
    if (!channel) throw notFound("Canal não encontrado");
    await audit(req, { action: "notification.delete", targetType: "channel", targetId: id, details: { name: channel.name } });
    return { ok: true };
  });

  app.post("/channels/:id/test", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } }, schema: { tags: ["Notificações"], summary: "Enviar mensagem de teste" } }, async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const [channel] = await db.select().from(notificationChannels).where(eq(notificationChannels.id, id));
    if (!channel) throw notFound("Canal não encontrado");
    try {
      await sendToChannel(
        channel,
        {
          eventId: 0,
          type: "system",
          typeLabel: "Teste de notificação",
          severity: "info",
          message: `Mensagem de teste enviada por ${currentUser(req).username}. Se você recebeu, o canal "${channel.name}" está funcionando.`,
          cameraId: null,
          cameraName: null,
          startedAt: new Date(),
          data: null,
          link: `${process.env.PUBLIC_URL ?? ""}/configuracoes`,
        },
        1,
      );
      await db.insert(notificationDeliveries).values({ channelId: id, status: "sent", error: "teste" });
      return { ok: true };
    } catch (err) {
      await db.insert(notificationDeliveries).values({ channelId: id, status: "failed", error: `teste: ${(err as Error).message}`.slice(0, 480) });
      throw new AppError(502, "NOTIFICATION_TEST_FAILED", `Falha no envio: ${(err as Error).message}`);
    }
  });

  app.get("/deliveries", { schema: { tags: ["Notificações"], summary: "Histórico de envios" } }, async (req) => {
    const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    return db
      .select({ id: notificationDeliveries.id, channelId: notificationDeliveries.channelId, channelName: notificationChannels.name, eventId: notificationDeliveries.eventId, status: notificationDeliveries.status, error: notificationDeliveries.error, createdAt: notificationDeliveries.createdAt })
      .from(notificationDeliveries)
      .innerJoin(notificationChannels, eq(notificationChannels.id, notificationDeliveries.channelId))
      .orderBy(desc(notificationDeliveries.createdAt))
      .limit(limit);
  });

  app.get("/settings", { schema: { tags: ["Notificações"], summary: "Intervalos anti-flood" } }, async () => getSetting("notifications"));
  app.put("/settings", { schema: { tags: ["Notificações"], summary: "Alterar intervalos anti-flood" } }, async (req) => {
    const saved = await setSetting("notifications", parse(settingSchemas.notifications, req.body), currentUser(req).id);
    await audit(req, { action: "settings.notifications", details: saved });
    return saved;
  });
}
