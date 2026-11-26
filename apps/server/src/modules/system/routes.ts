import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { and, desc, eq, gte, like, lte, type SQL } from "drizzle-orm";
import { z } from "zod";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { auditLogs, cameras } from "../../db/schema.js";
import { AppError, badRequest, parse } from "../../lib/errors.js";
import { publish } from "../../lib/redis.js";
import { currentUser, requireAuth, requireRole } from "../auth/guard.js";
import { invalidateAuthCaches } from "../auth/service.js";
import { scheduleReconcile } from "../cameras/service.js";
import { createEvent } from "../events/service.js";
import { discover } from "../onvif/discovery.js";
import { getCameraAccess } from "../users/permissions.js";
import { audit } from "./audit.js";
import { automaticBackupPassphrase, backupFileName, collectConfiguration, createEncryptedBackup, listServerBackups, restoreEncryptedBackup, safeBackupPath } from "./backup.js";
import { readLogs } from "./logs.js";
import { checkForUpdates, systemMetrics } from "./metrics.js";
import { buildReport, reportToCsv } from "./reports.js";
import { getSetting, setSetting, settingSchemas } from "./settings.js";

const MAX_BACKUP_BYTES = 20 * 1024 * 1024;

export async function systemRoutes(app: FastifyInstance) {
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_BACKUP_BYTES }, (_req, body, done) => done(null, body));
  app.addHook("preHandler", requireAuth);

  app.get("/audit", { preHandler: requireRole("admin"), schema: { tags: ["Sistema"], summary: "Logs de auditoria" } }, async (req) => {
    const q = parse(
      z.object({
        action: z.string().max(60).optional(),
        userId: z.uuid().optional(),
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    const conds: SQL[] = [];
    if (q.action) conds.push(like(auditLogs.action, `${q.action.replace(/[%_\\]/g, "")}%`));
    if (q.userId) conds.push(eq(auditLogs.userId, q.userId));
    if (q.from) conds.push(gte(auditLogs.createdAt, q.from));
    if (q.to) conds.push(lte(auditLogs.createdAt, q.to));
    return db
      .select()
      .from(auditLogs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(auditLogs.createdAt))
      .limit(q.limit)
      .offset(q.offset);
  });

  app.get("/logs", { preHandler: requireRole("admin"), schema: { tags: ["Sistema"], summary: "Avisos e erros recentes da API e do worker" } }, async (req) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(1000).default(200), level: z.enum(["warn", "error"]).default("warn"), service: z.enum(["api", "worker"]).optional() }), req.query);
    return readLogs(q.limit, q.level === "error" ? 50 : 40, q.service);
  });

  app.get("/metrics", { preHandler: requireRole("admin"), schema: { tags: ["Sistema"], summary: "Uso de CPU, memória, armazenamento e streaming" } }, async () => systemMetrics());

  app.get("/updates", { preHandler: requireRole("admin"), schema: { tags: ["Sistema"], summary: "Verificar atualizações" } }, async () => checkForUpdates());

  app.get("/settings/:key", { preHandler: requireRole("admin"), schema: { tags: ["Sistema"], summary: "Ler configuração (retention, system)" } }, async (req) => {
    const { key } = parse(z.object({ key: z.enum(["retention", "system"]) }), req.params);
    return getSetting(key);
  });

  app.put("/settings/:key", { preHandler: requireRole("admin"), schema: { tags: ["Sistema"], summary: "Alterar configuração (retention, system)" } }, async (req) => {
    const { key } = parse(z.object({ key: z.enum(["retention", "system"]) }), req.params);
    const saved = await setSetting(key, parse(settingSchemas[key], req.body), currentUser(req).id);
    await audit(req, { action: `settings.${key}`, details: saved as Record<string, unknown> });
    await createEvent({ type: "config_changed", message: `Configuração "${key}" alterada por ${currentUser(req).username}`, notify: false });
    return saved;
  });

  app.post(
    "/discovery",
    { preHandler: requireRole("admin"), config: { rateLimit: { max: 6, timeWindow: "1 minute" } }, schema: { tags: ["Sistema"], summary: "Descobrir câmeras ONVIF (multicast + varredura unicast da sub-rede)" } },
    async (req) => {
      const body = parse(
        z.object({
          subnet: z
            .string()
            .trim()
            .regex(/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/, "Sub-rede no formato 192.168.1.0/24")
            .optional()
            .or(z.literal("").transform(() => undefined)),
          timeoutMs: z.number().int().min(1000).max(15_000).default(4000),
          scanRtsp: z.boolean().default(false),
        }),
        req.body,
      );
      let devices;
      try {
        devices = await discover(body);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      const registered = await db.select({ id: cameras.id, host: cameras.host, name: cameras.name }).from(cameras);
      await audit(req, { action: "system.discovery", details: { subnet: body.subnet, found: devices.length } });
      return devices.map((d) => ({ ...d, registeredAs: registered.find((c) => c.host === d.address) ?? null }));
    },
  );

  app.get("/discovery/suggestion", { preHandler: requireRole("admin"), schema: { hide: true } }, async () => {
    const host = new URL(env.PUBLIC_URL).hostname;
    const m = /^(\d+)\.(\d+)\.(\d+)\.\d+$/.exec(host);
    return { subnet: m ? `${m[1]}.${m[2]}.${m[3]}.0/24` : "" };
  });

  app.get(
    "/reports",
    { preHandler: requireRole("admin", "operator"), schema: { tags: ["Sistema"], summary: "Relatório de disponibilidade, eventos e gravações (JSON ou CSV)" } },
    async (req, reply) => {
      const q = parse(
        z
          .object({ from: z.coerce.date(), to: z.coerce.date(), format: z.enum(["json", "csv"]).default("json") })
          .refine((r) => r.to > r.from, "Período inválido")
          .refine((r) => r.to.getTime() - r.from.getTime() <= 366 * 86400_000, "Período máximo de 1 ano"),
        req.query,
      );
      const ids = [...(await getCameraAccess(currentUser(req))).keys()];
      const report = await buildReport(q.from, q.to, ids);
      if (q.format === "csv") {
        reply.header("Content-Type", "text/csv; charset=utf-8").header("Content-Disposition", `attachment; filename="relatorio-central-vision-${q.from.toISOString().slice(0, 10)}_${q.to.toISOString().slice(0, 10)}.csv"`);
        return reply.send(reportToCsv(report));
      }
      return report;
    },
  );

  app.get("/config/export", { preHandler: requireRole("admin"), schema: { tags: ["Backup"], summary: "Exportar configuração sem senhas (JSON legível)" } }, async (req, reply) => {
    const snapshot = await collectConfiguration({ includeSecrets: false });
    await audit(req, { action: "backup.export_config" });
    reply.header("Content-Type", "application/json; charset=utf-8").header("Content-Disposition", `attachment; filename="${backupFileName("configuracao").replace(".cvbackup", ".json")}"`);
    return reply.send(JSON.stringify(snapshot, null, 2));
  });

  app.post(
    "/backup",
    { preHandler: requireRole("admin"), config: { rateLimit: { max: 5, timeWindow: "1 minute" } }, schema: { tags: ["Backup"], summary: "Gerar backup completo criptografado com senha" } },
    async (req, reply) => {
      const { passphrase } = parse(z.object({ passphrase: z.string().min(10, "A senha do backup deve ter pelo menos 10 caracteres").max(256) }), req.body);
      const blob = await createEncryptedBackup(passphrase);
      await audit(req, { action: "backup.create" });
      reply.header("Content-Type", "application/octet-stream").header("Content-Disposition", `attachment; filename="${backupFileName()}"`).header("Cache-Control", "no-store");
      return reply.send(blob);
    },
  );

  app.get("/backups", { preHandler: requireRole("admin"), schema: { tags: ["Backup"], summary: "Backups automáticos no servidor" } }, async () => ({
    automaticPassphraseSource: process.env.BACKUP_PASSPHRASE ? "BACKUP_PASSPHRASE" : "ENCRYPTION_KEY",
    items: await listServerBackups(),
  }));

  app.get("/backups/:name", { preHandler: requireRole("admin"), schema: { tags: ["Backup"], summary: "Baixar backup automático" } }, async (req, reply) => {
    const { name } = parse(z.object({ name: z.string().max(100) }), req.params);
    const file = await readFile(safeBackupPath(name)).catch(() => null);
    if (!file) throw new AppError(404, "NOT_FOUND", "Backup não encontrado");
    await audit(req, { action: "backup.download", details: { name } });
    reply.header("Content-Type", "application/octet-stream").header("Content-Disposition", `attachment; filename="${name}"`);
    return reply.send(file);
  });

  const afterRestore = async (req: Parameters<typeof currentUser>[0], details: Record<string, unknown>) => {
    invalidateAuthCaches();
    await audit(req, { action: "backup.restore", details });
    await createEvent({ type: "config_changed", severity: "warning", message: `Configuração restaurada de backup por ${currentUser(req).username}. Todas as sessões foram encerradas.`, data: details });
    await publish({ type: "camera.changed", cameraId: null });
    scheduleReconcile(500);
  };

  app.post(
    "/restore",
    { preHandler: requireRole("admin"), config: { rateLimit: { max: 5, timeWindow: "5 minutes" } }, bodyLimit: MAX_BACKUP_BYTES, schema: { tags: ["Backup"], summary: "Restaurar backup enviado (corpo application/octet-stream; senha no cabeçalho X-Backup-Passphrase)" } },
    async (req) => {
      const passphrase = req.headers["x-backup-passphrase"];
      if (typeof passphrase !== "string" || !passphrase) throw badRequest("Informe a senha do backup");
      if (req.headers["x-confirm-restore"] !== "RESTAURAR") throw badRequest('Confirme a restauração digitando "RESTAURAR"');
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw badRequest("Envie o arquivo .cvbackup");
      const result = await restoreEncryptedBackup(req.body, decodeURIComponent(passphrase));
      await afterRestore(req, { source: "upload", ...result });
      return result;
    },
  );

  app.post("/backups/:name/restore", { preHandler: requireRole("admin"), config: { rateLimit: { max: 5, timeWindow: "5 minutes" } }, schema: { tags: ["Backup"], summary: "Restaurar backup automático do servidor" } }, async (req) => {
    const { name } = parse(z.object({ name: z.string().max(100) }), req.params);
    const { passphrase } = parse(z.object({ confirm: z.literal("RESTAURAR", { error: 'Digite "RESTAURAR" para confirmar' }), passphrase: z.string().max(256).optional() }), req.body);
    const file = await readFile(safeBackupPath(name)).catch(() => null);
    if (!file) throw new AppError(404, "NOT_FOUND", "Backup não encontrado");
    const result = await restoreEncryptedBackup(file, passphrase || automaticBackupPassphrase());
    await afterRestore(req, { source: name, ...result });
    return result;
  });
}
