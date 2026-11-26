import type { FastifyInstance } from "fastify";
import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { cameraGroups, cameras } from "../../db/schema.js";
import { captureJpeg, probeStream } from "../../lib/ffmpeg.js";
import { AppError, badRequest, notFound, parse, parsePartial } from "../../lib/errors.js";
import { redactUrl, tcpProbe, withCredentials } from "../../lib/net.js";
import { decryptOptional } from "../../lib/secrets.js";
import { currentUser, requireAuth, requireRole } from "../auth/guard.js";
import { detectStreams } from "../drivers/detect.js";
import { getDriver, listDrivers } from "../drivers/registry.js";
import { createEvent } from "../events/service.js";
import { getOnvifInfo, translateOnvifError } from "../onvif/client.js";
import { pathNames } from "../streaming/mediamtx.js";
import { forgetCameraHashes, restartCameraStreams } from "../streaming/reconcile.js";
import { audit } from "../system/audit.js";
import { assertCameraPermission, getCameraAccess } from "../users/permissions.js";
import { cameraInput, connectionInput } from "./schemas.js";
import {
  applyDriverDefaults,
  encryptPasswordField,
  ensureCameraDefaults,
  getCameraOrThrow,
  normalizeCredentials,
  recordingSummary,
  scheduleReconcile,
  serializeCamera,
} from "./service.js";

const idParam = z.object({ id: z.uuid("ID inválido") });

async function resolvePassword(input: { cameraId?: string; password?: string }) {
  if (input.password) return input.password;
  if (!input.cameraId) return null;
  const cam = await getCameraOrThrow(input.cameraId);
  return cam ? decryptOptional(cam.passwordEnc) : null;
}

export async function cameraRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  app.get("/drivers", { schema: { tags: ["Câmeras"], summary: "Fabricantes suportados (drivers)" } }, async () =>
    listDrivers().map((d) => ({ id: d.id, label: d.label, defaults: d.defaults, capabilities: d.capabilities, notes: d.notes, candidates: d.streamCandidates })),
  );

  app.get("/", { schema: { tags: ["Câmeras"], summary: "Listar câmeras acessíveis ao usuário" } }, async (req) => {
    const user = currentUser(req);
    const access = await getCameraAccess(user);
    const ids = [...access.keys()];
    if (ids.length === 0) return [];
    const rows = await db.select().from(cameras).where(inArray(cameras.id, ids)).orderBy(asc(cameras.sortOrder), asc(cameras.name));
    const recording = await recordingSummary(ids);
    return rows.map((c) => serializeCamera(c, { admin: user.role === "admin", perms: access.get(c.id)!, recording: recording.get(c.id) }));
  });

  app.get("/:id", { schema: { tags: ["Câmeras"], summary: "Detalhes de uma câmera" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const user = currentUser(req);
    const perms = await assertCameraPermission(user, id, "view");
    const cam = await getCameraOrThrow(id);
    if (!cam) throw notFound("Câmera não encontrada");
    const recording = await recordingSummary([id]);
    return serializeCamera(cam, { admin: user.role === "admin", perms, recording: recording.get(id) });
  });

  app.post("/", { preHandler: requireRole("admin"), schema: { tags: ["Câmeras"], summary: "Cadastrar câmera" } }, async (req, reply) => {
    const input = applyDriverDefaults(normalizeCredentials(parse(cameraInput, req.body)));
    if (input.groupId) {
      const [g] = await db.select({ id: cameraGroups.id }).from(cameraGroups).where(eq(cameraGroups.id, input.groupId));
      if (!g) throw badRequest("Grupo informado não existe");
    }
    const { password: _p, clearPassword: _c, ...data } = input;
    const [cam] = await db
      .insert(cameras)
      .values({ ...data, ...encryptPasswordField(input), onvifPort: input.onvifPort ?? getDriver(input.vendor).defaults.onvifPort ?? null, status: "unknown" })
      .returning();
    await ensureCameraDefaults(cam!.id);
    await audit(req, { action: "camera.create", targetType: "camera", targetId: cam!.id, details: { name: cam!.name, host: cam!.host, vendor: cam!.vendor } });
    await createEvent({ type: "config_changed", cameraId: cam!.id, message: `Câmera "${cam!.name}" cadastrada por ${currentUser(req).username}`, notify: false });
    scheduleReconcile();
    reply.code(201);
    return serializeCamera(cam!, { admin: true, perms: { view: true, playback: true, ptz: true, record: true } });
  });

  app.patch("/:id", { preHandler: requireRole("admin"), schema: { tags: ["Câmeras"], summary: "Editar câmera" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const existing = await getCameraOrThrow(id);
    if (!existing) throw notFound("Câmera não encontrada");
    const input = normalizeCredentials(parsePartial(cameraInput, req.body));
    const { password: _p, clearPassword: _c, ...data } = input;
    const [cam] = await db
      .update(cameras)
      .set({ ...data, ...encryptPasswordField(input), ...(data.enabled === false ? { status: "disabled" as const } : data.enabled && !existing.enabled ? { status: "unknown" as const } : {}) })
      .where(eq(cameras.id, id))
      .returning();
    const changed = Object.keys(data).filter((k) => JSON.stringify((existing as Record<string, unknown>)[k]) !== JSON.stringify((data as Record<string, unknown>)[k]));
    if (input.password || input.clearPassword) changed.push("password");
    await audit(req, { action: "camera.update", targetType: "camera", targetId: id, details: { changed } });
    if (changed.length) {
      await createEvent({ type: "config_changed", cameraId: id, message: `Configuração da câmera "${cam!.name}" alterada por ${currentUser(req).username} (${changed.join(", ")})`, data: { changed } });
    }
    scheduleReconcile();
    return serializeCamera(cam!, { admin: true, perms: { view: true, playback: true, ptz: true, record: true } });
  });

  app.put("/order", { preHandler: requireRole("admin"), schema: { tags: ["Câmeras"], summary: "Reordenar câmeras" } }, async (req) => {
    const { ids } = parse(z.object({ ids: z.array(z.uuid()).max(1000) }), req.body);
    await db.transaction(async (tx) => {
      for (const [index, id] of ids.entries()) await tx.update(cameras).set({ sortOrder: index }).where(eq(cameras.id, id));
    });
    return { ok: true };
  });

  app.delete("/:id", { preHandler: requireRole("admin"), schema: { tags: ["Câmeras"], summary: "Remover câmera (exige confirmar o nome)" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { confirmName } = parse(z.object({ confirmName: z.string() }), req.body ?? {});
    const cam = await getCameraOrThrow(id);
    if (!cam) throw notFound("Câmera não encontrada");
    if (confirmName.trim() !== cam.name) throw badRequest("Para remover, digite exatamente o nome da câmera");
    await db.delete(cameras).where(eq(cameras.id, id));
    await forgetCameraHashes(id);
    await audit(req, { action: "camera.delete", targetType: "camera", targetId: id, details: { name: cam.name } });
    await createEvent({ type: "config_changed", message: `Câmera "${cam.name}" removida por ${currentUser(req).username}` });
    scheduleReconcile();
    return { ok: true };
  });

  app.post(
    "/detect",
    { preHandler: requireRole("admin"), config: { rateLimit: { max: 10, timeWindow: "1 minute" } }, schema: { tags: ["Câmeras"], summary: "Detectar URLs de stream (ONVIF + caminhos conhecidos do fabricante)" } },
    async (req) => {
      const input = parse(connectionInput, req.body);
      const password = await resolvePassword(input);
      const driver = getDriver(input.vendor);
      const result = await detectStreams({ host: input.host, rtspPort: input.rtspPort, onvifPort: input.onvifPort, username: input.username, password, rtspTransport: input.rtspTransport }, driver);
      await audit(req, { action: "camera.detect", details: { host: input.host, vendor: input.vendor, ok: result.ok } });
      return result;
    },
  );

  app.post(
    "/test",
    { preHandler: requireRole("admin"), config: { rateLimit: { max: 20, timeWindow: "1 minute" } }, schema: { tags: ["Câmeras"], summary: "Testar conexão, vídeo e áudio" } },
    async (req) => {
      const input = parse(connectionInput, req.body);
      const password = await resolvePassword(input);
      const [http, rtsp] = await Promise.all([tcpProbe(input.host, input.httpPort), tcpProbe(input.host, input.rtspPort)]);
      const onvif = input.onvifPort ? await tcpProbe(input.host, input.onvifPort) : undefined;

      let video: Awaited<ReturnType<typeof probeStream>> | { ok: false; kind: "skipped"; message: string } = { ok: false, kind: "skipped", message: "URL de vídeo não informada" };
      if (input.streamUrlMain) video = await probeStream(withCredentials(input.streamUrlMain, input.username, password), 12_000, input.rtspTransport);
      else if (!rtsp.ok) video = { ok: false, kind: "skipped", message: "Porta RTSP inacessível" };

      let audio: { ok: boolean; message: string; codec?: string } = { ok: false, message: "Câmera sem áudio detectado" };
      if (input.audioUrl?.startsWith("rtsp")) {
        const a = await probeStream(withCredentials(input.audioUrl, input.username, password), 12_000, input.rtspTransport);
        audio = a.ok ? { ok: Boolean(a.audio), codec: a.audio?.codec, message: a.audio ? `Áudio ${a.audio.codec}` : "Sem faixa de áudio" } : { ok: false, message: a.message };
      } else if (video.ok && "audio" in video && video.audio) {
        audio = { ok: true, codec: video.audio.codec, message: `Áudio ${video.audio.codec} ${video.audio.sampleRate ?? ""}Hz`.trim() };
      }

      const browserCompatible = video.ok && "video" in video ? ["h264"].includes(video.video?.codec ?? "") : undefined;
      return {
        network: { http, rtsp, onvif },
        transport: video.ok && "transport" in video ? video.transport : null,
        video,
        audio,
        browserCompatible,
        hint:
          browserCompatible === false
            ? "O vídeo usa um codec (ex.: H.265) que nem todos os navegadores reproduzem. Ative \"Transcodificar para H.264\" se o vídeo não aparecer."
            : undefined,
      };
    },
  );

  app.post("/:id/restart-stream", { preHandler: requireRole("admin", "operator"), schema: { tags: ["Câmeras"], summary: "Reiniciar o stream de uma câmera" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    await assertCameraPermission(currentUser(req), id, "view");
    const cam = await getCameraOrThrow(id);
    if (!cam) throw notFound("Câmera não encontrada");
    await restartCameraStreams(id);
    await db.update(cameras).set({ status: "unknown", statusDetail: "Reiniciando stream…" }).where(eq(cameras.id, id));
    await audit(req, { action: "camera.restart_stream", targetType: "camera", targetId: id });
    return { ok: true };
  });

  app.get(
    "/:id/snapshot",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } }, schema: { tags: ["Câmeras"], summary: "Capturar imagem JPEG (via servidor de streaming)" } },
    async (req, reply) => {
      const { id } = parse(idParam, req.params);
      await assertCameraPermission(currentUser(req), id, "view");
      const cam = await getCameraOrThrow(id);
      if (!cam) throw notFound("Câmera não encontrada");
      if (cam.status !== "online") throw new AppError(409, "CAMERA_OFFLINE", "A câmera está offline; não é possível capturar imagem");
      const base = new URL(env.MEDIAMTX_RTSP_URL);
      const url = `rtsp://${env.MEDIAMTX_INTERNAL_USER}:${env.MEDIAMTX_INTERNAL_PASSWORD}@${base.host}/${pathNames.main(id)}`;
      try {
        const jpeg = await captureJpeg(url);
        await audit(req, { action: "camera.snapshot", targetType: "camera", targetId: id });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        reply.header("Content-Type", "image/jpeg").header("Content-Disposition", `attachment; filename="${cam.name.replace(/[^\w-]+/g, "_")}_${stamp}.jpg"`).header("Cache-Control", "no-store");
        return reply.send(jpeg);
      } catch (err) {
        throw new AppError(502, "SNAPSHOT_FAILED", redactUrl((err as Error).message));
      }
    },
  );

  app.get("/:id/onvif", { preHandler: requireRole("admin"), schema: { tags: ["Câmeras"], summary: "Informações ONVIF da câmera" } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const cam = await getCameraOrThrow(id);
    if (!cam) throw notFound("Câmera não encontrada");
    const port = cam.onvifPort ?? getDriver(cam.vendor).defaults.onvifPort ?? cam.httpPort;
    try {
      const info = await getOnvifInfo({ host: cam.host, port, username: cam.username, password: decryptOptional(cam.passwordEnc) });
      return { ...info, port, profiles: info.profiles.map((p) => ({ ...p, streamUri: p.streamUri ? redactUrl(p.streamUri) : undefined })) };
    } catch (err) {
      throw new AppError(502, "ONVIF_FAILED", translateOnvifError(err));
    }
  });
}
