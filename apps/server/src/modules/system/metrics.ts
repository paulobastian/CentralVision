import os from "node:os";
import { sql } from "drizzle-orm";
import si from "systeminformation";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { redis } from "../../lib/redis.js";
import { diskUsage } from "../recordings/service.js";
import { mediamtx } from "../streaming/mediamtx.js";

let lastBytes: { at: number; total: number } | null = null;

export async function systemMetrics() {
  const [load, mem, cpu, osInfo, disk, dbSize, redisInfo, paths, motionKeys] = await Promise.all([
    si.currentLoad().catch(() => null),
    si.mem().catch(() => null),
    si.cpu().catch(() => null),
    si.osInfo().catch(() => null),
    diskUsage().catch(() => null),
    db.execute<{ size: string }>(sql`select pg_database_size(current_database())::text as size`).catch(() => null),
    redis.info("memory").catch(() => ""),
    mediamtx.listPaths().catch(() => null),
    redis.keys("cv:motion:status:*").catch(() => [] as string[]),
  ]);

  const received = paths?.reduce((a, p) => a + (p.bytesReceived ?? 0), 0) ?? 0;
  const now = Date.now();
  const ingestBps = lastBytes && now > lastBytes.at ? Math.max(0, ((received - lastBytes.total) * 8) / ((now - lastBytes.at) / 1000)) : null;
  lastBytes = { at: now, total: received };

  const dbRow = dbSize && "rows" in dbSize ? (dbSize.rows as { size: string }[])[0] : undefined;

  return {
    time: new Date().toISOString(),
    version: env.APP_VERSION,
    host: {
      hostname: os.hostname(),
      platform: osInfo ? `${osInfo.distro} ${osInfo.release}` : os.platform(),
      cpuModel: cpu ? `${cpu.manufacturer} ${cpu.brand}` : os.cpus()[0]?.model,
      cores: cpu?.cores ?? os.cpus().length,
      uptimeSeconds: os.uptime(),
    },
    cpu: { usagePercent: load ? Math.round(load.currentLoad * 10) / 10 : null, loadAverage: os.loadavg() },
    memory: mem ? { total: mem.total, used: mem.active, available: mem.available, usedPercent: Math.round((mem.active / mem.total) * 1000) / 10 } : null,
    storage: disk ? { path: env.RECORDINGS_PATH, ...disk } : null,
    database: { sizeBytes: dbRow ? Number(dbRow.size) : null },
    redis: { usedMemoryBytes: Number(/used_memory:(\d+)/.exec(redisInfo)?.[1] ?? 0) || null },
    streaming: paths
      ? {
          paths: paths.length,
          ready: paths.filter((p) => p.ready).length,
          readers: paths.reduce((a, p) => a + (p.readers?.length ?? 0), 0),
          ingestMbps: ingestBps === null ? null : Math.round((ingestBps / 1_000_000) * 100) / 100,
        }
      : null,
    motion: { detectors: motionKeys.length },
    process: { rssBytes: process.memoryUsage().rss, uptimeSeconds: Math.round(process.uptime()) },
  };
}

const semverParts = (v: string) => v.replace(/^v/, "").split(/[.-]/).slice(0, 3).map((n) => Number(n) || 0);

export function isNewer(candidate: string, current: string) {
  const a = semverParts(candidate);
  const b = semverParts(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export async function checkForUpdates() {
  if (!env.UPDATE_CHECK_URL) {
    return { configured: false, current: env.APP_VERSION, message: "Verificação automática não configurada (defina UPDATE_CHECK_URL no .env)." };
  }
  const cached = await redis.get("cv:update-check");
  if (cached) return JSON.parse(cached) as Record<string, unknown>;
  try {
    const res = await fetch(env.UPDATE_CHECK_URL, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { version?: string; url?: string; notes?: string };
    if (!body.version) throw new Error("resposta sem campo version");
    const result = {
      configured: true,
      current: env.APP_VERSION,
      latest: body.version,
      updateAvailable: isNewer(body.version, env.APP_VERSION),
      url: body.url ?? null,
      notes: body.notes ?? null,
      checkedAt: new Date().toISOString(),
    };
    await redis.set("cv:update-check", JSON.stringify(result), "EX", 6 * 3600);
    return result;
  } catch (err) {
    return { configured: true, current: env.APP_VERSION, error: `Não foi possível verificar atualizações: ${(err as Error).message}` };
  }
}
