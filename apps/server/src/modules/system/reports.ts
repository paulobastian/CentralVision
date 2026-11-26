import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import { cameras, events, recordingSegments } from "../../db/schema.js";

type Interval = { start: number; end: number };

/** Offline time inside [from, to] from the offline/online event sequence of one camera. */
export function offlineDuration(sequence: { type: string; at: number }[], from: number, to: number, initiallyOffline: boolean): number {
  let offlineSince: number | null = initiallyOffline ? from : null;
  const intervals: Interval[] = [];
  for (const e of sequence) {
    if (e.type === "camera_offline" && offlineSince === null) offlineSince = Math.max(e.at, from);
    if (e.type === "camera_online" && offlineSince !== null) {
      intervals.push({ start: offlineSince, end: Math.min(e.at, to) });
      offlineSince = null;
    }
  }
  if (offlineSince !== null) intervals.push({ start: offlineSince, end: to });
  return intervals.reduce((acc, i) => acc + Math.max(0, i.end - i.start), 0);
}

export async function buildReport(from: Date, to: Date, cameraIds: string[]) {
  if (cameraIds.length === 0) return { from, to, cameras: [], eventsByDay: [], eventsByType: [] };
  const period = to.getTime() - from.getTime();

  const [cams, availabilityEvents, before, motion, recordings, byDay, byType] = await Promise.all([
    db.select({ id: cameras.id, name: cameras.name, status: cameras.status }).from(cameras).where(inArray(cameras.id, cameraIds)).orderBy(asc(cameras.name)),
    db
      .select({ cameraId: events.cameraId, type: events.type, startedAt: events.startedAt })
      .from(events)
      .where(and(inArray(events.cameraId, cameraIds), inArray(events.type, ["camera_offline", "camera_online"]), gte(events.startedAt, from), lt(events.startedAt, to)))
      .orderBy(asc(events.startedAt)),
    // Last availability event before the period tells whether a camera started it offline.
    db.execute<{ camera_id: string; type: string }>(sql`
      select distinct on (camera_id) camera_id, type from events
      where camera_id in ${cameraIds} and type in ('camera_offline','camera_online') and started_at < ${from}
      order by camera_id, started_at desc`),
    db
      .select({ cameraId: events.cameraId, total: sql<number>`count(*)::int` })
      .from(events)
      .where(and(inArray(events.cameraId, cameraIds), eq(events.type, "motion"), gte(events.startedAt, from), lt(events.startedAt, to)))
      .groupBy(events.cameraId),
    db
      .select({ cameraId: recordingSegments.cameraId, ms: sql<number>`coalesce(sum(${recordingSegments.durationMs}),0)::float8`, bytes: sql<number>`coalesce(sum(${recordingSegments.sizeBytes}),0)::float8` })
      .from(recordingSegments)
      .where(and(inArray(recordingSegments.cameraId, cameraIds), lt(recordingSegments.startAt, to), gte(recordingSegments.endAt, from)))
      .groupBy(recordingSegments.cameraId),
    db
      .select({ day: sql<string>`to_char(date_trunc('day', ${events.startedAt}), 'YYYY-MM-DD')`, severity: events.severity, total: sql<number>`count(*)::int` })
      .from(events)
      .where(and(gte(events.startedAt, from), lt(events.startedAt, to), inArray(events.cameraId, cameraIds)))
      .groupBy(sql`1`, events.severity)
      .orderBy(sql`1`),
    db
      .select({ type: events.type, total: sql<number>`count(*)::int` })
      .from(events)
      .where(and(gte(events.startedAt, from), lt(events.startedAt, to), inArray(events.cameraId, cameraIds)))
      .groupBy(events.type),
  ]);

  const beforeRows = ("rows" in before ? before.rows : before) as { camera_id: string; type: string }[];
  return {
    from,
    to,
    cameras: cams.map((c) => {
      const seq = availabilityEvents.filter((e) => e.cameraId === c.id).map((e) => ({ type: e.type, at: e.startedAt.getTime() }));
      const startedOffline = beforeRows.find((r) => r.camera_id === c.id)?.type === "camera_offline";
      const offlineMs = offlineDuration(seq, from.getTime(), Math.min(to.getTime(), Date.now()), startedOffline);
      const effectivePeriod = Math.max(1, Math.min(to.getTime(), Date.now()) - from.getTime());
      const rec = recordings.find((r) => r.cameraId === c.id);
      return {
        cameraId: c.id,
        name: c.name,
        availabilityPercent: Math.round((1 - offlineMs / effectivePeriod) * 10000) / 100,
        offlineMinutes: Math.round(offlineMs / 60_000),
        disconnections: seq.filter((e) => e.type === "camera_offline").length,
        motionEvents: motion.find((m) => m.cameraId === c.id)?.total ?? 0,
        recordedHours: Math.round(((rec?.ms ?? 0) / 3_600_000) * 10) / 10,
        recordedBytes: rec?.bytes ?? 0,
      };
    }),
    eventsByDay: byDay,
    eventsByType: byType,
    periodHours: Math.round(period / 3_600_000),
  };
}

export function reportToCsv(report: Awaited<ReturnType<typeof buildReport>>) {
  const header = ["Câmera", "Disponibilidade (%)", "Minutos offline", "Desconexões", "Eventos de movimento", "Horas gravadas", "Tamanho gravado (GB)"];
  const escape = (v: unknown) => {
    const s = String(v ?? "");
    // Leading =,+,-,@ would be interpreted as formulas by spreadsheet software.
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows = report.cameras.map((c) => [c.name, c.availabilityPercent.toString().replace(".", ","), c.offlineMinutes, c.disconnections, c.motionEvents, c.recordedHours.toString().replace(".", ","), (c.recordedBytes / 1024 ** 3).toFixed(2).replace(".", ",")]);
  return "﻿" + [header, ...rows].map((r) => r.map(escape).join(";")).join("\r\n");
}
