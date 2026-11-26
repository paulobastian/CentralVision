import { eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { cameras, ptzPatrols, ptzPresets } from "../db/schema.js";
import { logger } from "../lib/logger.js";
import { redis } from "../lib/redis.js";
import { ptz } from "../modules/ptz/service.js";

const state = new Map<string, { index: number; nextAt: number; failures: number }>();

/** Cycles enabled patrols through their presets; paused while an operator controls the camera manually. */
export async function runPatrols() {
  const patrols = await db
    .select({ patrol: ptzPatrols, online: cameras.status, hasPtz: cameras.hasPtz, enabled: cameras.enabled })
    .from(ptzPatrols)
    .innerJoin(cameras, eq(cameras.id, ptzPatrols.cameraId))
    .where(eq(ptzPatrols.enabled, true));

  const active = new Set(patrols.map((p) => p.patrol.id));
  for (const id of state.keys()) if (!active.has(id)) state.delete(id);

  for (const { patrol, online, hasPtz, enabled } of patrols) {
    if (!hasPtz || !enabled || online !== "online") continue;
    if (await redis.exists(`cv:ptz:manual:${patrol.cameraId}`)) continue;
    const s = state.get(patrol.id) ?? { index: 0, nextAt: 0, failures: 0 };
    state.set(patrol.id, s);
    if (Date.now() < s.nextAt) continue;

    const presets = await db.select().from(ptzPresets).where(inArray(ptzPresets.id, patrol.presetIds));
    const ordered = patrol.presetIds.map((id) => presets.find((p) => p.id === id)).filter((p): p is (typeof presets)[number] => Boolean(p?.token));
    if (ordered.length < 2) continue;
    const preset = ordered[s.index % ordered.length]!;
    try {
      await ptz.gotoPreset(patrol.cameraId, preset.token!, 0.8);
      s.failures = 0;
      s.index = (s.index + 1) % ordered.length;
      s.nextAt = Date.now() + patrol.dwellSeconds * 1000;
    } catch (err) {
      s.failures++;
      s.nextAt = Date.now() + Math.min(300_000, 10_000 * s.failures);
      if (s.failures <= 3) logger.warn({ err: (err as Error).message, patrol: patrol.name }, "Falha ao executar patrulha PTZ");
    }
  }
}
