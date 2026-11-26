import { sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import { redis } from "../../lib/redis.js";
import { mediamtx } from "../streaming/mediamtx.js";

export type HealthReport = { status: "ok" | "degraded" | "down"; checks: Record<string, { ok: boolean; latencyMs?: number; error?: string }> };

async function timed(fn: () => Promise<unknown>) {
  const started = Date.now();
  try {
    const result = await fn();
    if (result === false) return { ok: false, latencyMs: Date.now() - started, error: "indisponível" };
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: (err as Error).message.slice(0, 120) };
  }
}

export async function healthReport(): Promise<HealthReport> {
  const [database, cache, streaming, worker] = await Promise.all([
    timed(() => db.execute(sql`select 1`)),
    timed(() => redis.ping()),
    timed(() => mediamtx.health()),
    timed(async () => {
      const beat = await redis.get("cv:worker:heartbeat");
      return Boolean(beat && Date.now() - Number(beat) < 30_000);
    }),
  ]);
  const checks = { database, cache, streaming, worker };
  const status = !database.ok ? "down" : Object.values(checks).every((c) => c.ok) ? "ok" : "degraded";
  return { status, checks };
}
