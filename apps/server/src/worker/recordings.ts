import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { env } from "../config/env.js";
import { db } from "../db/client.js";
import { auditLogs, cameras, events, recordingPolicies, recordingSegments } from "../db/schema.js";
import { logger } from "../lib/logger.js";
import { redis } from "../lib/redis.js";
import { createEvent } from "../modules/events/service.js";
import { cameraIdFromDir, overlaps, parseSegmentStart } from "../modules/recordings/files.js";
import { MOTION_BUFFER_MINUTES, isManualActive } from "../modules/recordings/policy.js";
import { checkWritable, deleteSegments, diskUsage, keepWindows, oldestUnprotected } from "../modules/recordings/service.js";
import { getSetting } from "../modules/system/settings.js";

const FINALIZED_AFTER_MS = 3 * 60_000;
const finalized = new Set<string>();
let finalizedLoaded = false;

/** Scans the recordings directory and upserts segment metadata. Files are the source of truth. */
export async function indexSegments() {
  if (!finalizedLoaded) {
    const rows = await db
      .select({ filePath: recordingSegments.filePath })
      .from(recordingSegments)
      .where(lt(recordingSegments.endAt, new Date(Date.now() - FINALIZED_AFTER_MS)));
    rows.forEach((r) => finalized.add(r.filePath));
    finalizedLoaded = true;
  }

  const root = env.RECORDINGS_PATH;
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  const known = new Set((await db.select({ id: cameras.id }).from(cameras)).map((c) => c.id));
  let indexed = 0;

  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const cameraId = cameraIdFromDir(dir.name);
    if (!cameraId || !known.has(cameraId)) continue;
    const dirPath = path.join(root, dir.name);
    const files = await readdir(dirPath).catch(() => [] as string[]);
    const batch: (typeof recordingSegments.$inferInsert)[] = [];
    for (const file of files) {
      const full = path.join(dirPath, file);
      if (finalized.has(full)) continue;
      const start = parseSegmentStart(file);
      if (!start) continue;
      const st = await stat(full).catch(() => null);
      if (!st || st.size === 0) continue;
      const end = st.mtime > start ? st.mtime : start;
      batch.push({ cameraId, filePath: full, startAt: start, endAt: end, durationMs: end.getTime() - start.getTime(), sizeBytes: st.size });
      if (Date.now() - st.mtimeMs > FINALIZED_AFTER_MS) finalized.add(full);
    }
    for (let i = 0; i < batch.length; i += 500) {
      await db
        .insert(recordingSegments)
        .values(batch.slice(i, i + 500))
        .onConflictDoUpdate({
          target: recordingSegments.filePath,
          set: { endAt: sql`excluded.end_at`, durationMs: sql`excluded.duration_ms`, sizeBytes: sql`excluded.size_bytes` },
        });
    }
    indexed += batch.length;
  }
  return indexed;
}

async function throttled(key: string, seconds: number) {
  return Boolean(await redis.set(`cv:alert:${key}`, "1", "EX", seconds, "NX"));
}

export async function checkStorage() {
  const result = await checkWritable();
  const previous = await redis.get("cv:storage:status");
  if (!result.ok) {
    await redis.set("cv:storage:status", `error:${result.error}`);
    if (await throttled("storage_failure", 3600)) {
      await createEvent({ type: "storage_failure", message: `Falha no armazenamento de gravações: ${result.error}`, data: { path: env.RECORDINGS_PATH } });
    }
    return;
  }
  await redis.set("cv:storage:status", "ok");
  if (previous?.startsWith("error")) {
    await redis.del("cv:alert:storage_failure");
    await createEvent({ type: "system", message: "Armazenamento de gravações voltou a aceitar escrita" });
  }

  const storage = await getSetting("storage");
  const disk = await diskUsage();
  if (disk.usedPercent >= storage.lowDiskAlertPercent && (await throttled("disk_low", 6 * 3600))) {
    await createEvent({
      type: "disk_low",
      message: `Espaço em disco baixo: ${disk.usedPercent}% usado (${(disk.free / 1024 ** 3).toFixed(1)} GB livres)`,
      data: disk,
    });
  }
}

async function removeFinalized(rows: { filePath: string }[]) {
  rows.forEach((r) => finalized.delete(r.filePath));
}

/** Retention per camera, motion-only buffer cleanup and global storage limits. */
export async function enforceRetention() {
  const now = Date.now();
  const report = { retention: 0, motionBuffer: 0, storageLimit: 0, missing: 0, orphans: 0, bytesFreed: 0 };

  const rows = await db.select({ camera: cameras, policy: recordingPolicies }).from(cameras).leftJoin(recordingPolicies, eq(recordingPolicies.cameraId, cameras.id));

  for (const { camera, policy } of rows) {
    const retentionDays = policy?.retentionDays ?? 7;
    const expired = await db
      .select({ id: recordingSegments.id, filePath: recordingSegments.filePath })
      .from(recordingSegments)
      .where(and(eq(recordingSegments.cameraId, camera.id), eq(recordingSegments.protected, false), lt(recordingSegments.endAt, new Date(now - retentionDays * 86400_000))))
      .limit(5000);
    if (expired.length) {
      const r = await deleteSegments(expired);
      await removeFinalized(expired);
      report.retention += r.deleted;
      report.bytesFreed += r.bytesFreed;
    }

    if (policy?.mode === "motion" && !isManualActive(policy)) {
      // Only segments recorded after the policy last changed, so switching from continuous never wipes older footage.
      const bufferCutoff = new Date(now - MOTION_BUFFER_MINUTES * 60_000);
      const candidates = await db
        .select({ id: recordingSegments.id, filePath: recordingSegments.filePath, startAt: recordingSegments.startAt, endAt: recordingSegments.endAt })
        .from(recordingSegments)
        .where(
          and(
            eq(recordingSegments.cameraId, camera.id),
            eq(recordingSegments.protected, false),
            eq(recordingSegments.hasMotion, false),
            lt(recordingSegments.endAt, bufferCutoff),
            sql`${recordingSegments.startAt} >= ${policy.updatedAt}`,
          ),
        )
        .limit(2000);
      if (candidates.length) {
        const since = new Date(Math.min(...candidates.map((c) => c.startAt.getTime())) - 3600_000);
        const windows = await keepWindows(camera.id, since, policy.preSeconds, policy.postSeconds);
        const disposable = candidates.filter((c) => !windows.some((w) => overlaps(w, { start: c.startAt, end: c.endAt })));
        if (disposable.length) {
          const r = await deleteSegments(disposable);
          await removeFinalized(disposable);
          report.motionBuffer += r.deleted;
          report.bytesFreed += r.bytesFreed;
        }
      }
    }
  }

  const storage = await getSetting("storage");
  for (let round = 0; round < 50; round++) {
    const disk = await diskUsage().catch(() => null);
    if (!disk) break;
    const [{ total } = { total: 0 }] = await db.select({ total: sql<number>`coalesce(sum(${recordingSegments.sizeBytes}), 0)::float8` }).from(recordingSegments);
    const over =
      disk.usedPercent > storage.maxUsagePercent || disk.free < storage.minFreeGb * 1024 ** 3 || (storage.maxTotalGb > 0 && total > storage.maxTotalGb * 1024 ** 3);
    if (!over) break;
    const oldest = await oldestUnprotected(200);
    if (oldest.length === 0) {
      if (await throttled("storage_full_protected", 6 * 3600)) {
        await createEvent({
          type: "storage_failure",
          message: "Limite de armazenamento atingido e só restam gravações protegidas. Libere espaço ou remova proteções.",
          data: disk,
        });
      }
      break;
    }
    const r = await deleteSegments(oldest);
    await removeFinalized(oldest);
    report.storageLimit += r.deleted;
    report.bytesFreed += r.bytesFreed;
  }

  // Rows whose file disappeared (manual deletion, NAS restore).
  const stale = await db
    .select({ id: recordingSegments.id, filePath: recordingSegments.filePath })
    .from(recordingSegments)
    .where(lt(recordingSegments.endAt, new Date(now - 10 * 60_000)))
    .orderBy(sql`random()`)
    .limit(500);
  const missing: number[] = [];
  for (const s of stale) if (!(await stat(s.filePath).catch(() => null))) missing.push(s.id);
  if (missing.length) {
    await db.delete(recordingSegments).where(inArray(recordingSegments.id, missing));
    report.missing = missing.length;
  }

  // Files of removed cameras.
  const retention = await getSetting("retention");
  const known = new Set(rows.map((r) => r.camera.id));
  const dirs = await readdir(env.RECORDINGS_PATH, { withFileTypes: true }).catch(() => []);
  for (const dir of dirs) {
    const cameraId = dir.isDirectory() ? cameraIdFromDir(dir.name) : null;
    if (!cameraId || known.has(cameraId)) continue;
    const dirPath = path.join(env.RECORDINGS_PATH, dir.name);
    for (const file of await readdir(dirPath).catch(() => [] as string[])) {
      const start = parseSegmentStart(file);
      if (start && now - start.getTime() > retention.orphanDays * 86400_000) {
        await rm(path.join(dirPath, file), { force: true });
        report.orphans++;
      }
    }
    if ((await readdir(dirPath).catch(() => ["x"])).length === 0) await rm(dirPath, { recursive: true, force: true });
  }

  const oldEvents = await db
    .delete(events)
    .where(and(eq(events.protected, false), lt(events.startedAt, new Date(now - retention.eventDays * 86400_000))))
    .returning({ id: events.id });
  for (const e of oldEvents) await rm(path.join(env.RECORDINGS_PATH, ".snapshots", `${e.id}.jpg`), { force: true });
  await db.delete(auditLogs).where(lt(auditLogs.createdAt, new Date(now - retention.auditDays * 86400_000)));

  if (Object.entries(report).some(([k, v]) => k !== "bytesFreed" && v > 0)) logger.info(report, "Retenção de gravações aplicada");
  return report;
}
