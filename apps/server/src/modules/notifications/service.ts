import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { cameras, events, notificationChannels, notificationDeliveries, type NotificationChannel } from "../../db/schema.js";
import { logger } from "../../lib/logger.js";
import { redis } from "../../lib/redis.js";
import { secretBox } from "../../lib/secrets.js";
import { EVENT_TYPES, type EventType } from "../events/service.js";
import { getSetting } from "../system/settings.js";
import { isProviderType, providers, type NotificationPayload } from "./providers.js";

const SEVERITY_RANK = { info: 0, warning: 1, critical: 2 } as const;
export const MASK = "••••••••";

export function decryptConfig(channel: Pick<NotificationChannel, "configEnc">): Record<string, unknown> {
  return JSON.parse(secretBox.decrypt(channel.configEnc)) as Record<string, unknown>;
}

/** Hides secrets from API responses; `hasX` flags tell the UI a value is stored. */
export function maskConfig(type: string, config: Record<string, unknown>) {
  if (!isProviderType(type)) return config;
  const out: Record<string, unknown> = { ...config };
  for (const field of providers[type].secretFields as string[]) {
    out[`has_${field}`] = Boolean(config[field]);
    out[field] = config[field] ? MASK : "";
  }
  return out;
}

/** Keeps stored secrets when the client sends the mask or an empty value. */
export function mergeSecrets(type: string, incoming: Record<string, unknown>, previous: Record<string, unknown> | null) {
  if (!isProviderType(type) || !previous) return incoming;
  const out = { ...incoming };
  for (const field of providers[type].secretFields as string[]) {
    if (out[field] === MASK || out[field] === "" || out[field] === undefined) out[field] = previous[field];
  }
  return out;
}

export function shouldDeliver(channel: Pick<NotificationChannel, "enabled" | "eventTypes" | "minSeverity">, event: { type: string; severity: "info" | "warning" | "critical" }) {
  if (!channel.enabled) return false;
  if (channel.eventTypes.length > 0 && !channel.eventTypes.includes(event.type)) return false;
  return SEVERITY_RANK[event.severity] >= SEVERITY_RANK[channel.minSeverity];
}

export async function buildPayload(eventId: number): Promise<NotificationPayload | null> {
  const [row] = await db.select({ event: events, cameraName: cameras.name }).from(events).leftJoin(cameras, eq(cameras.id, events.cameraId)).where(eq(events.id, eventId));
  if (!row) return null;
  const e = row.event;
  let snapshot: Buffer | undefined;
  if (e.data?.snapshot) snapshot = await readFile(path.join(env.RECORDINGS_PATH, ".snapshots", `${e.id}.jpg`)).catch(() => undefined);
  const link = e.cameraId && e.type === "motion" ? `${env.PUBLIC_URL}/gravacoes?camera=${e.cameraId}&t=${encodeURIComponent(e.startedAt.toISOString())}` : `${env.PUBLIC_URL}/eventos`;
  return {
    eventId: e.id,
    type: e.type,
    typeLabel: EVENT_TYPES[e.type as EventType]?.label ?? e.type,
    severity: e.severity,
    message: e.message,
    cameraId: e.cameraId,
    cameraName: row.cameraName,
    startedAt: e.startedAt,
    data: e.data,
    snapshot,
    link,
  };
}

export async function sendToChannel(channel: NotificationChannel, payload: NotificationPayload, attempts = 3) {
  if (!isProviderType(channel.type)) throw new Error(`Tipo de canal não suportado: ${channel.type}`);
  const provider = providers[channel.type];
  const config = provider.schema.parse(decryptConfig(channel));
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await (provider.send as (c: unknown, p: NotificationPayload) => Promise<void>)(config, payload);
      return;
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
    }
  }
  throw lastError;
}

export async function dispatchEvent(eventId: number) {
  const payload = await buildPayload(eventId);
  if (!payload) return;
  const channels = await db.select().from(notificationChannels).where(eq(notificationChannels.enabled, true));
  const { cooldownSeconds } = await getSetting("notifications");

  for (const channel of channels) {
    if (!shouldDeliver(channel, payload)) continue;
    // Anti-flood: identical alerts for the same camera within the cooldown are collapsed.
    if (payload.type !== "motion" && cooldownSeconds > 0) {
      const key = `cv:notify:cooldown:${channel.id}:${payload.type}:${payload.cameraId ?? "system"}`;
      if (!(await redis.set(key, "1", "EX", cooldownSeconds, "NX"))) {
        await db.insert(notificationDeliveries).values({ channelId: channel.id, eventId, status: "skipped", error: "Agrupado (intervalo mínimo entre alertas)" });
        continue;
      }
    }
    try {
      await sendToChannel(channel, payload);
      await db.insert(notificationDeliveries).values({ channelId: channel.id, eventId, status: "sent" });
    } catch (err) {
      const message = (err as Error).message.slice(0, 480);
      logger.warn({ channel: channel.name, eventId, err: message }, "Falha ao enviar notificação");
      await db.insert(notificationDeliveries).values({ channelId: channel.id, eventId, status: "failed", error: message });
    }
  }
}
