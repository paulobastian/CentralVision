import type { FastifyRequest } from "fastify";
import { db } from "../../db/client.js";
import { auditLogs } from "../../db/schema.js";
import { logger } from "../../lib/logger.js";

export type AuditInput = {
  action: string;
  targetType?: string;
  targetId?: string | number;
  details?: Record<string, unknown>;
  userId?: string | null;
  username?: string | null;
};

export async function audit(req: FastifyRequest | null, input: AuditInput) {
  try {
    await db.insert(auditLogs).values({
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId !== undefined ? String(input.targetId) : undefined,
      details: input.details,
      userId: input.userId ?? req?.user?.id ?? null,
      username: input.username ?? req?.user?.username ?? null,
      ip: req?.ip,
      userAgent: req?.headers["user-agent"]?.slice(0, 512),
    });
  } catch (err) {
    // Auditing must never break the request, but the failure must be visible.
    logger.error({ err, action: input.action }, "Falha ao gravar log de auditoria");
  }
}
