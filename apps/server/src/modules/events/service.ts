import { db } from "../../db/client.js";
import { events } from "../../db/schema.js";
import { logger } from "../../lib/logger.js";
import { publish, redis } from "../../lib/redis.js";

export const EVENT_TYPES = {
  camera_offline: { label: "Câmera desconectada", severity: "critical" },
  camera_online: { label: "Câmera reconectada", severity: "info" },
  signal_lost: { label: "Perda de sinal", severity: "warning" },
  motion: { label: "Movimento detectado", severity: "warning" },
  storage_failure: { label: "Falha de armazenamento", severity: "critical" },
  disk_low: { label: "Espaço em disco baixo", severity: "warning" },
  config_changed: { label: "Alteração de configuração", severity: "info" },
  login_failed: { label: "Tentativa de login inválida", severity: "warning" },
  suspicious_access: { label: "Acesso suspeito", severity: "critical" },
  recording_error: { label: "Erro de gravação", severity: "critical" },
  recording_manual: { label: "Gravação manual", severity: "info" },
  system: { label: "Sistema", severity: "info" },
} as const;

export type EventType = keyof typeof EVENT_TYPES;
export type Severity = "info" | "warning" | "critical";

export const NOTIFY_QUEUE = "cv:notify";

export async function createEvent(input: {
  type: EventType;
  message: string;
  cameraId?: string | null;
  severity?: Severity;
  data?: Record<string, unknown>;
  startedAt?: Date;
  endedAt?: Date | null;
  notify?: boolean;
}) {
  try {
    const [row] = await db
      .insert(events)
      .values({
        type: input.type,
        message: input.message.slice(0, 500),
        cameraId: input.cameraId ?? null,
        severity: input.severity ?? EVENT_TYPES[input.type].severity,
        data: input.data,
        startedAt: input.startedAt ?? new Date(),
        endedAt: input.endedAt ?? null,
      })
      .returning();
    if (!row) return undefined;
    await publish({
      type: "event.created",
      event: { id: row.id, cameraId: row.cameraId, type: row.type, severity: row.severity, message: row.message, startedAt: row.startedAt.toISOString() },
    });
    if (input.notify !== false) await redis.lpush(NOTIFY_QUEUE, String(row.id));
    return row;
  } catch (err) {
    logger.error({ err, type: input.type }, "Falha ao registrar evento");
    return undefined;
  }
}
