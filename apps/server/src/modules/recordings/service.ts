import { mkdir, rm, statfs, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { events, recordingSegments } from "../../db/schema.js";
import { logger } from "../../lib/logger.js";
import { isInside, mergeSpans, type Span } from "./files.js";

export const KEEP_EVENT_TYPES = ["motion", "recording_manual"] as const;

export async function diskUsage(root = env.RECORDINGS_PATH) {
  const s = await statfs(root);
  const total = s.blocks * s.bsize;
  const free = s.bavail * s.bsize;
  const used = total - free;
  return { total, free, used, usedPercent: total ? Math.round((used / total) * 1000) / 10 : 0 };
}

/** Writes and removes a probe file: detects read-only mounts, full disks and disconnected NAS shares. */
export async function checkWritable(root = env.RECORDINGS_PATH): Promise<{ ok: true } | { ok: false; error: string }> {
  const probe = path.join(root, `.cv-write-test-${process.pid}`);
  try {
    await mkdir(root, { recursive: true });
    await writeFile(probe, String(Date.now()));
    await unlink(probe);
    return { ok: true };
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    const reason =
      e.code === "ENOSPC" ? "disco cheio" : e.code === "EROFS" ? "sistema de arquivos somente leitura" : e.code === "EACCES" || e.code === "EPERM" ? "sem permissão de escrita" : e.code === "ENOENT" ? "diretório inexistente (NAS desmontado?)" : e.code === "EIO" || e.code === "ESTALE" ? "erro de E/S (NAS indisponível?)" : e.message;
    return { ok: false, error: reason };
  }
}

/** Deletes segment files and rows. Protected segments are never deleted here. */
export async function deleteSegments(rows: { id: number; filePath: string }[]) {
  let deleted = 0;
  let bytesFreed = 0;
  const ids: number[] = [];
  for (const row of rows) {
    if (!isInside(env.RECORDINGS_PATH, row.filePath)) {
      logger.error({ filePath: row.filePath }, "Caminho de gravação fora do diretório configurado; ignorado");
      continue;
    }
    try {
      await rm(row.filePath, { force: true });
      ids.push(row.id);
      deleted++;
    } catch (err) {
      logger.warn({ err, filePath: row.filePath }, "Falha ao remover segmento");
    }
  }
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    const removed = await db
      .delete(recordingSegments)
      .where(and(inArray(recordingSegments.id, chunk), eq(recordingSegments.protected, false)))
      .returning({ size: recordingSegments.sizeBytes });
    bytesFreed += removed.reduce((a, r) => a + r.size, 0);
  }
  return { deleted, bytesFreed };
}

/** Time windows that must be kept for motion-only cameras (motion events with pre/post padding, manual recordings). */
export async function keepWindows(cameraId: string, since: Date, preSeconds: number, postSeconds: number): Promise<Span[]> {
  const rows = await db
    .select({ type: events.type, startedAt: events.startedAt, endedAt: events.endedAt })
    .from(events)
    .where(and(eq(events.cameraId, cameraId), inArray(events.type, [...KEEP_EVENT_TYPES]), gt(sql`coalesce(${events.endedAt}, now())`, since)));
  return mergeSpans(
    rows.map((r) => {
      const pad = r.type === "motion";
      const end = r.endedAt ?? new Date();
      return {
        start: new Date(r.startedAt.getTime() - (pad ? preSeconds * 1000 : 0)),
        end: new Date(end.getTime() + (pad ? postSeconds * 1000 : 0)),
      };
    }),
    0,
  );
}

export async function markMotionSegments(cameraId: string, window: Span) {
  await db
    .update(recordingSegments)
    .set({ hasMotion: true })
    .where(and(eq(recordingSegments.cameraId, cameraId), lt(recordingSegments.startAt, window.end), gt(recordingSegments.endAt, window.start)));
}

export async function oldestUnprotected(limit: number) {
  return db
    .select({ id: recordingSegments.id, filePath: recordingSegments.filePath })
    .from(recordingSegments)
    .where(eq(recordingSegments.protected, false))
    .orderBy(asc(recordingSegments.startAt))
    .limit(limit);
}
