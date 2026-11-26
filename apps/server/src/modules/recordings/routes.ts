import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, gt, inArray, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { cameras, events, recordingPolicies, recordingSegments, type WeeklySchedule } from "../../db/schema.js";
import { AppError, badRequest, notFound, parse } from "../../lib/errors.js";
import { remuxAudioForPlayback } from "../../lib/ffmpeg.js";
import { logger } from "../../lib/logger.js";
import { publish, redis } from "../../lib/redis.js";
import { currentUser, requireAuth, requireRole } from "../auth/guard.js";
import { signPlaybackToken, verifyPlaybackToken } from "../auth/tokens.js";
import { getCameraOrThrow, scheduleReconcile } from "../cameras/service.js";
import { createEvent } from "../events/service.js";
import { mediamtx, pathNames } from "../streaming/mediamtx.js";
import { audit } from "../system/audit.js";
import { getSetting, setSetting, settingSchemas } from "../system/settings.js";
import { assertCameraPermission, getCameraAccess } from "../users/permissions.js";
import { mergeSpans } from "./files.js";
import { isManualActive } from "./policy.js";
import { deleteSegments, diskUsage } from "./service.js";

const MAX_EXPORT_SECONDS = 4 * 3600;

const range = z
  .object({ from: z.coerce.date(), to: z.coerce.date() })
  .refine((r) => r.to > r.from, "O horário final deve ser depois do inicial")
  .refine((r) => r.to.getTime() - r.from.getTime() <= 31 * 86400_000, "Intervalo máximo de 31 dias");

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Horário no formato HH:MM");
const scheduleSchema = z.partialRecord(z.enum(["0", "1", "2", "3", "4", "5", "6"]), z.array(z.object({ start: hhmm, end: hhmm })).max(6));

const policySchema = z.object({
  mode: z.enum(["off", "continuous", "motion", "scheduled"]),
  schedule: scheduleSchema.nullable().optional(),
  retentionDays: z.number().int().min(1, "Mínimo de 1 dia").max(3650),
  preSeconds: z.number().int().min(0).max(120),
  postSeconds: z.number().int().min(0).max(600),
});

async function playbackCameraIds(user: ReturnType<typeof currentUser>, cameraId?: string) {
  if (cameraId) {
    await assertCameraPermission(user, cameraId, "playback");
    return [cameraId];
  }
  const access = await getCameraAccess(user);
  return [...access.entries()].filter(([, p]) => p.playback).map(([id]) => id);
}

export async function recordingRoutes(app: FastifyInstance) {
  app.get("/recordings", { preHandler: requireAuth, schema: { tags: ["Gravações"], summary: "Pesquisar segmentos gravados por câmera e período" } }, async (req) => {
    const q = parse(
      z.object({
        cameraId: z.uuid().optional(),
        from: z.coerce.date(),
        to: z.coerce.date(),
        protected: z.enum(["true", "false"]).optional(),
        limit: z.coerce.number().int().min(1).max(1000).default(200),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    parse(range, q);
    const ids = await playbackCameraIds(currentUser(req), q.cameraId);
    if (ids.length === 0) return { total: 0, items: [] };
    const conds: SQL[] = [inArray(recordingSegments.cameraId, ids), lt(recordingSegments.startAt, q.to), gt(recordingSegments.endAt, q.from)];
    if (q.protected) conds.push(eq(recordingSegments.protected, q.protected === "true"));
    const where = and(...conds);
    const [items, [count]] = await Promise.all([
      db
        .select({
          id: recordingSegments.id,
          cameraId: recordingSegments.cameraId,
          cameraName: cameras.name,
          startAt: recordingSegments.startAt,
          endAt: recordingSegments.endAt,
          durationMs: recordingSegments.durationMs,
          sizeBytes: recordingSegments.sizeBytes,
          hasMotion: recordingSegments.hasMotion,
          protected: recordingSegments.protected,
        })
        .from(recordingSegments)
        .innerJoin(cameras, eq(cameras.id, recordingSegments.cameraId))
        .where(where)
        .orderBy(desc(recordingSegments.startAt))
        .limit(q.limit)
        .offset(q.offset),
      db.select({ total: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${recordingSegments.sizeBytes}),0)::float8` }).from(recordingSegments).where(where),
    ]);
    return { total: count?.total ?? 0, totalBytes: count?.bytes ?? 0, items };
  });

  app.get("/recordings/timeline", { preHandler: requireAuth, schema: { tags: ["Gravações"], summary: "Linha do tempo: trechos gravados e eventos de uma câmera" } }, async (req) => {
    const q = parse(z.object({ cameraId: z.uuid(), from: z.coerce.date(), to: z.coerce.date() }), req.query);
    parse(range, q);
    await assertCameraPermission(currentUser(req), q.cameraId, "playback");
    const [segments, evts] = await Promise.all([
      db
        .select({ start: recordingSegments.startAt, end: recordingSegments.endAt, protected: recordingSegments.protected })
        .from(recordingSegments)
        .where(and(eq(recordingSegments.cameraId, q.cameraId), lt(recordingSegments.startAt, q.to), gt(recordingSegments.endAt, q.from)))
        .orderBy(asc(recordingSegments.startAt)),
      db
        .select({ id: events.id, type: events.type, severity: events.severity, message: events.message, startedAt: events.startedAt, endedAt: events.endedAt })
        .from(events)
        .where(and(eq(events.cameraId, q.cameraId), lt(events.startedAt, q.to), gt(sql`coalesce(${events.endedAt}, ${events.startedAt})`, q.from)))
        .orderBy(asc(events.startedAt))
        .limit(2000),
    ]);
    return {
      spans: mergeSpans(segments),
      protectedSpans: mergeSpans(segments.filter((s) => s.protected)),
      events: evts,
    };
  });

  app.post(
    "/recordings/playback-url",
    { preHandler: requireAuth, schema: { tags: ["Gravações"], summary: "Gerar URL temporária para reproduzir ou baixar um trecho em MP4" } },
    async (req) => {
      const body = parse(
        z.object({
          cameraId: z.uuid(),
          start: z.coerce.date(),
          durationSeconds: z.number().int().min(1).max(MAX_EXPORT_SECONDS, "Exportação limitada a 4 horas por arquivo"),
          download: z.boolean().default(false),
        }),
        req.body,
      );
      const user = currentUser(req);
      await assertCameraPermission(user, body.cameraId, "playback");
      // Clicking inside a gap (camera offline, server restart) starts at the next recorded moment instead of failing.
      const [next] = await db
        .select({ startAt: recordingSegments.startAt })
        .from(recordingSegments)
        .where(and(eq(recordingSegments.cameraId, body.cameraId), gt(recordingSegments.endAt, body.start)))
        .orderBy(asc(recordingSegments.startAt))
        .limit(1);
      if (!next) throw notFound("Não há gravação a partir deste horário");
      // Segment rows keep milliseconds while files start at microsecond precision: step slightly inside the segment.
      const start = next.startAt > body.start ? new Date(next.startAt.getTime() + 50) : body.start;
      const token = await signPlaybackToken({ sub: user.id, cam: body.cameraId, start: start.toISOString(), dur: body.durationSeconds, dl: body.download });
      if (body.download) {
        await audit(req, { action: "recording.export", targetType: "camera", targetId: body.cameraId, details: { start: body.start, durationSeconds: body.durationSeconds } });
      } else {
        await audit(req, { action: "recording.view", targetType: "camera", targetId: body.cameraId, details: { start: body.start } });
      }
      return { url: `/api/recordings/media?token=${encodeURIComponent(token)}`, start };
    },
  );

  app.get("/recordings/media", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { tags: ["Gravações"], summary: "Conteúdo MP4 de um trecho (autorizado por token temporário)" } }, async (req, reply) => {
    const { token } = parse(z.object({ token: z.string().min(20) }), req.query);
    let claims;
    try {
      claims = await verifyPlaybackToken(token);
    } catch {
      throw new AppError(401, "PLAYBACK_TOKEN_INVALID", "Link de reprodução expirado. Abra a gravação novamente.");
    }
    const cam = await getCameraOrThrow(claims.cam);
    if (!cam) throw notFound("Câmera não encontrada");

    const upstream = await fetch(mediamtx.playbackUrl(pathNames.main(claims.cam), new Date(claims.start), claims.dur, "fmp4"), {
      headers: { Authorization: mediamtx.authHeader },
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    if (!upstream) throw new AppError(502, "PLAYBACK_UNAVAILABLE", "Servidor de gravações indisponível");
    if (upstream.status === 404 || upstream.status === 400) throw notFound("Não há gravação neste intervalo");
    if (!upstream.ok || !upstream.body) throw new AppError(502, "PLAYBACK_FAILED", `Falha ao ler a gravação (${upstream.status})`);

    const stamp = claims.start.replace(/[:]/g, "-").replace(/\.\d+Z$/, "");
    const safeName = cam.name.normalize("NFD").replace(/[^\w-]+/g, "_");
    reply.header("Content-Type", "video/mp4").header("Cache-Control", "private, no-store");
    if (claims.dl) reply.header("Content-Disposition", `attachment; filename="${safeName}_${stamp}.mp4"`);

    // Re-muxes audio to AAC: several cameras record raw PCM, which browsers refuse to play back inside MP4 —
    // without this the whole file fails to load, video included.
    const child = remuxAudioForPlayback(Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream));
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    child.on("error", (err) => logger.warn({ err: err.message, cameraId: claims.cam }, "Falha ao iniciar o remux de áudio da gravação"));
    child.on("close", (code) => {
      if (code !== 0 && code !== null) logger.warn({ code, stderr: stderr.slice(-500), cameraId: claims.cam }, "Remux de áudio da gravação terminou com erro");
    });
    req.raw.on("close", () => child.kill("SIGKILL"));
    return reply.send(child.stdout);
  });

  app.post(
    "/recordings/protect",
    { preHandler: [requireAuth, requireRole("admin", "operator")], schema: { tags: ["Gravações"], summary: "Proteger (ou desproteger) gravações de um intervalo contra exclusão" } },
    async (req) => {
      const body = parse(z.object({ cameraId: z.uuid(), from: z.coerce.date(), to: z.coerce.date(), protected: z.boolean() }), req.body);
      parse(range, body);
      await assertCameraPermission(currentUser(req), body.cameraId, "playback");
      const updated = await db
        .update(recordingSegments)
        .set({ protected: body.protected })
        .where(and(eq(recordingSegments.cameraId, body.cameraId), lt(recordingSegments.startAt, body.to), gt(recordingSegments.endAt, body.from)))
        .returning({ id: recordingSegments.id });
      await audit(req, { action: body.protected ? "recording.protect" : "recording.unprotect", targetType: "camera", targetId: body.cameraId, details: { from: body.from, to: body.to, segments: updated.length } });
      return { segments: updated.length };
    },
  );

  app.post(
    "/recordings/delete",
    { preHandler: [requireAuth, requireRole("admin")], schema: { tags: ["Gravações"], summary: "Excluir gravações de um intervalo (protegidas são mantidas)" } },
    async (req) => {
      const body = parse(z.object({ cameraId: z.uuid(), from: z.coerce.date(), to: z.coerce.date(), confirm: z.literal("EXCLUIR", { error: 'Digite "EXCLUIR" para confirmar' }) }), req.body);
      parse(range, body);
      const where = and(eq(recordingSegments.cameraId, body.cameraId), lt(recordingSegments.startAt, body.to), gt(recordingSegments.endAt, body.from), lt(recordingSegments.endAt, new Date(Date.now() - 120_000)));
      const [targets, [kept]] = await Promise.all([
        db.select({ id: recordingSegments.id, filePath: recordingSegments.filePath }).from(recordingSegments).where(and(where, eq(recordingSegments.protected, false))),
        db.select({ total: sql<number>`count(*)::int` }).from(recordingSegments).where(and(where, eq(recordingSegments.protected, true))),
      ]);
      const result = await deleteSegments(targets);
      await audit(req, { action: "recording.delete", targetType: "camera", targetId: body.cameraId, details: { from: body.from, to: body.to, deleted: result.deleted, keptProtected: kept?.total ?? 0 } });
      return { deleted: result.deleted, bytesFreed: result.bytesFreed, keptProtected: kept?.total ?? 0 };
    },
  );

  app.get("/cameras/:id/recording-policy", { preHandler: requireAuth, schema: { tags: ["Gravações"], summary: "Política de gravação da câmera" } }, async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await assertCameraPermission(currentUser(req), id, "view");
    const [policy] = await db.select().from(recordingPolicies).where(eq(recordingPolicies.cameraId, id));
    if (!policy) throw notFound("Câmera não encontrada");
    return { ...policy, manualActive: isManualActive(policy) };
  });

  app.put(
    "/cameras/:id/recording-policy",
    { preHandler: [requireAuth, requireRole("admin")], schema: { tags: ["Gravações"], summary: "Alterar política de gravação (modo, agenda, retenção, pré/pós-evento)" } },
    async (req) => {
      const { id } = parse(z.object({ id: z.uuid() }), req.params);
      const body = parse(policySchema, req.body);
      if (body.mode === "scheduled" && !Object.values(body.schedule ?? {}).some((r) => r.length > 0)) throw badRequest("Defina ao menos um horário na agenda");
      const cam = await getCameraOrThrow(id);
      if (!cam) throw notFound("Câmera não encontrada");
      const values = { ...body, schedule: (body.schedule ?? null) as WeeklySchedule | null };
      const [policy] = await db
        .insert(recordingPolicies)
        .values({ cameraId: id, ...values })
        .onConflictDoUpdate({ target: recordingPolicies.cameraId, set: values })
        .returning();
      await audit(req, { action: "recording.policy", targetType: "camera", targetId: id, details: body });
      await createEvent({ type: "config_changed", cameraId: id, message: `Política de gravação de "${cam.name}" alterada por ${currentUser(req).username}`, data: { mode: body.mode, retentionDays: body.retentionDays }, notify: false });
      scheduleReconcile();
      return policy;
    },
  );

  app.post(
    "/cameras/:id/recording/manual",
    { preHandler: requireAuth, schema: { tags: ["Gravações"], summary: "Iniciar ou parar gravação manual" } },
    async (req) => {
      const { id } = parse(z.object({ id: z.uuid() }), req.params);
      const body = parse(z.union([z.object({ minutes: z.number().int().min(1).max(240) }), z.object({ stop: z.literal(true) })]), req.body);
      const user = currentUser(req);
      await assertCameraPermission(user, id, "record");
      const cam = await getCameraOrThrow(id);
      if (!cam) throw notFound("Câmera não encontrada");
      const now = new Date();

      if ("stop" in body) {
        await db.update(recordingPolicies).set({ manualUntil: null }).where(eq(recordingPolicies.cameraId, id));
        await db
          .update(events)
          .set({ endedAt: now })
          .where(and(eq(events.cameraId, id), eq(events.type, "recording_manual"), gt(sql`coalesce(${events.endedAt}, now())`, now)));
        await audit(req, { action: "recording.manual_stop", targetType: "camera", targetId: id });
      } else {
        const until = new Date(now.getTime() + body.minutes * 60_000);
        await db.insert(recordingPolicies).values({ cameraId: id, manualUntil: until }).onConflictDoUpdate({ target: recordingPolicies.cameraId, set: { manualUntil: until } });
        const [open] = await db
          .select({ id: events.id })
          .from(events)
          .where(and(eq(events.cameraId, id), eq(events.type, "recording_manual"), gt(sql`coalesce(${events.endedAt}, now())`, now)))
          .limit(1);
        if (open) await db.update(events).set({ endedAt: until }).where(eq(events.id, open.id));
        else await createEvent({ type: "recording_manual", cameraId: id, message: `Gravação manual iniciada por ${user.username} em "${cam.name}" (${body.minutes} min)`, startedAt: now, endedAt: until, notify: false });
        await audit(req, { action: "recording.manual_start", targetType: "camera", targetId: id, details: { minutes: body.minutes } });
      }
      scheduleReconcile(0);
      const [policy] = await db.select().from(recordingPolicies).where(eq(recordingPolicies.cameraId, id));
      const active = Boolean(policy && (isManualActive(policy) || policy.mode === "continuous" || policy.mode === "motion"));
      await redis.set(`cv:recording:active:${id}`, active ? "1" : "0");
      await publish({ type: "recording.state", cameraId: id, recording: active });
      return { manualUntil: policy?.manualUntil ?? null, recording: active };
    },
  );

  app.get("/recordings/storage", { preHandler: [requireAuth, requireRole("admin")], schema: { tags: ["Gravações"], summary: "Uso de armazenamento e limites" } }, async () => {
    const [disk, settings, perCamera, status] = await Promise.all([
      diskUsage().catch(() => null),
      getSetting("storage"),
      db
        .select({
          cameraId: recordingSegments.cameraId,
          name: cameras.name,
          bytes: sql<number>`sum(${recordingSegments.sizeBytes})::float8`,
          segments: sql<number>`count(*)::int`,
          protectedSegments: sql<number>`count(*) filter (where ${recordingSegments.protected})::int`,
          oldest: sql<string>`min(${recordingSegments.startAt})`,
          newest: sql<string>`max(${recordingSegments.endAt})`,
        })
        .from(recordingSegments)
        .innerJoin(cameras, eq(cameras.id, recordingSegments.cameraId))
        .groupBy(recordingSegments.cameraId, cameras.name),
      redis.get("cv:storage:status"),
    ]);
    return {
      path: env.RECORDINGS_PATH,
      settings,
      disk,
      writable: status ? status === "ok" : null,
      error: status?.startsWith("error:") ? status.slice(6) : null,
      recordingsBytes: perCamera.reduce((a, c) => a + c.bytes, 0),
      perCamera,
    };
  });

  app.put("/recordings/storage", { preHandler: [requireAuth, requireRole("admin")], schema: { tags: ["Gravações"], summary: "Alterar limites de armazenamento" } }, async (req) => {
    const body = parse(settingSchemas.storage, req.body);
    const saved = await setSetting("storage", body, currentUser(req).id);
    await audit(req, { action: "settings.storage", details: body });
    await createEvent({ type: "config_changed", message: `Limites de armazenamento alterados por ${currentUser(req).username}`, data: body, notify: false });
    return saved;
  });
}
