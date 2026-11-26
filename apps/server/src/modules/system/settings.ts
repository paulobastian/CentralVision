import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client.js";
import { settings } from "../../db/schema.js";

export const settingSchemas = {
  storage: z.object({
    kind: z.enum(["local", "nas", "custom"]).default("local"),
    description: z.string().max(200).default(""),
    maxUsagePercent: z.number().int().min(50).max(99).default(90),
    minFreeGb: z.number().min(1).max(10_000).default(10),
    maxTotalGb: z.number().min(0).max(1_000_000).default(0),
    lowDiskAlertPercent: z.number().int().min(50).max(99).default(85),
  }),
  retention: z.object({
    orphanDays: z.number().int().min(1).max(3650).default(7),
    eventDays: z.number().int().min(7).max(3650).default(90),
    auditDays: z.number().int().min(30).max(3650).default(365),
  }),
  notifications: z.object({
    cooldownSeconds: z.number().int().min(0).max(3600).default(60),
    motionCooldownSeconds: z.number().int().min(0).max(3600).default(120),
  }),
  system: z.object({
    siteName: z.string().max(80).default("Central Vision"),
  }),
} as const;

export type SettingKey = keyof typeof settingSchemas;
export type SettingValue<K extends SettingKey> = z.infer<(typeof settingSchemas)[K]>;

const cache = new Map<string, { value: unknown; at: number }>();

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 15_000) return hit.value as SettingValue<K>;
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  const value = settingSchemas[key].parse(row?.value ?? {}) as SettingValue<K>;
  cache.set(key, { value, at: Date.now() });
  return value;
}

export async function setSetting<K extends SettingKey>(key: K, value: unknown, userId?: string): Promise<SettingValue<K>> {
  const parsed = settingSchemas[key].parse(value) as SettingValue<K>;
  await db
    .insert(settings)
    .values({ key, value: parsed, updatedBy: userId })
    .onConflictDoUpdate({ target: settings.key, set: { value: parsed, updatedBy: userId, updatedAt: new Date() } });
  cache.delete(key);
  return parsed;
}
