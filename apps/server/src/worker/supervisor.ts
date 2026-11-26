import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { cameras, type Camera } from "../db/schema.js";
import { probeStream } from "../lib/ffmpeg.js";
import { logger } from "../lib/logger.js";
import { tcpProbe, withCredentials } from "../lib/net.js";
import { findCameraByProbe } from "../lib/rediscover.js";
import { publish } from "../lib/redis.js";
import { decryptOptional } from "../lib/secrets.js";
import { createEvent } from "../modules/events/service.js";
import { mediamtx, pathNames, type MtxPath } from "../modules/streaming/mediamtx.js";

type Status = Camera["status"];

type CamState = {
  notReadySince?: number;
  lastBytes?: number;
  lastBytesChangeAt?: number;
  diagnosing?: boolean;
  lastDiagAt?: number;
  diagDetail?: string;
  signalLostNotified?: boolean;
  everOnline?: boolean;
  offlineNotified?: boolean;
  lastSeenPersistedAt?: number;
  lastRelocateAt?: number;
};

export const OFFLINE_GRACE_MS = 15_000;
export const SIGNAL_LOST_MS = 20_000;
const DIAG_INTERVAL_MS = 60_000;
const LAST_SEEN_PERSIST_MS = 60_000;
const RELOCATE_INTERVAL_MS = 5 * 60_000;

/** Rewrites the host portion of a stored (credential-free) rtsp:// URL, keeping path/port intact. */
function replaceUrlHost(url: string, newHost: string): string {
  const u = new URL(url);
  u.hostname = newHost;
  return u.toString();
}

/**
 * When a camera stops answering on its stored IP, scans the LAN (minus the stale IP and every host already used
 * by another camera) for a device that accepts this camera's own credentials on its own stream path, and adopts
 * that IP. Stands in for MAC/ARP lookup, which Android blocks for unprivileged apps (confirmed on-device: both
 * /proc/net/arp and `ip neigh` return "Permission denied" on Termux without root).
 *
 * Caveat: two cameras of the same model sharing the same login/path can fool this — the exclude set only stops it
 * from stealing an IP already claimed by another *registered* camera, not from confusing two identical unregistered
 * ones. Always worth a visual sanity check after an automatic relocation.
 */
async function tryRediscoverByProbe(cam: Camera, state: CamState, otherHosts: Set<string>) {
  if (!cam.streamUrlMain) return;
  const now = Date.now();
  if (state.lastRelocateAt && now - state.lastRelocateAt < RELOCATE_INTERVAL_MS) return;
  state.lastRelocateAt = now;
  try {
    const newIp = await findCameraByProbe({
      host: cam.host,
      rtspPort: cam.rtspPort,
      streamUrl: cam.streamUrlMain,
      username: cam.username,
      password: decryptOptional(cam.passwordEnc),
      transport: cam.rtspTransport,
      exclude: otherHosts,
    });
    if (!newIp || newIp === cam.host) return;
    logger.info({ cameraId: cam.id, oldHost: cam.host, newHost: newIp }, "Câmera relocalizada automaticamente");
    await db
      .update(cameras)
      .set({
        host: newIp,
        streamUrlMain: cam.streamUrlMain ? replaceUrlHost(cam.streamUrlMain, newIp) : cam.streamUrlMain,
        streamUrlSub: cam.streamUrlSub ? replaceUrlHost(cam.streamUrlSub, newIp) : cam.streamUrlSub,
      })
      .where(eq(cameras.id, cam.id));
    await createEvent({
      type: "config_changed",
      cameraId: cam.id,
      message: `Câmera "${cam.name}" mudou de IP (${cam.host} → ${newIp}), atualizado automaticamente`,
    });
    cam.host = newIp;
    if (cam.streamUrlMain) cam.streamUrlMain = replaceUrlHost(cam.streamUrlMain, newIp);
    if (cam.streamUrlSub) cam.streamUrlSub = replaceUrlHost(cam.streamUrlSub, newIp);
  } catch (err) {
    logger.debug({ err, cameraId: cam.id }, "Falha ao tentar relocalizar câmera automaticamente");
  }
}

const states = new Map<string, CamState>();
let streamingDownNotified = false;

export type Evaluation = { status: Status; detail: string | null; online: boolean };

/** Pure status decision so the hysteresis rules can be unit-tested. */
export function evaluate(path: MtxPath | undefined, state: CamState, previous: Status, now: number): Evaluation {
  if (path?.ready) {
    state.notReadySince = undefined;
    if (state.lastBytes === undefined || path.bytesReceived !== state.lastBytes) {
      state.lastBytes = path.bytesReceived;
      state.lastBytesChangeAt = now;
    }
    if (now - (state.lastBytesChangeAt ?? now) > SIGNAL_LOST_MS) {
      return { status: "error", detail: "Conectada, mas sem receber vídeo (perda de sinal)", online: false };
    }
    const tracks = path.tracks?.length ? path.tracks.join(" · ") : null;
    return { status: "online", detail: tracks, online: true };
  }
  state.lastBytes = undefined;
  state.notReadySince ??= now;
  if (previous === "online" && now - state.notReadySince < OFFLINE_GRACE_MS) {
    return { status: "online", detail: "Reconectando…", online: true };
  }
  if ((previous === "unknown" || previous === "disabled") && now - state.notReadySince < OFFLINE_GRACE_MS) {
    return { status: "unknown", detail: "Conectando…", online: false };
  }
  return { status: "offline", detail: state.diagDetail ?? "Sem conexão com a câmera", online: false };
}

async function diagnose(cam: Camera, state: CamState, otherHosts: Set<string>) {
  if (state.diagnosing || (state.lastDiagAt && Date.now() - state.lastDiagAt < DIAG_INTERVAL_MS)) return;
  state.diagnosing = true;
  state.lastDiagAt = Date.now();
  try {
    const tcp = await tcpProbe(cam.host, cam.rtspPort, 3000);
    if (!tcp.ok) {
      state.diagDetail = `Rede: ${tcp.message}`;
      if (tcp.reason === "unreachable" || tcp.reason === "timeout") void tryRediscoverByProbe(cam, state, otherHosts);
      return;
    }
    if (!cam.streamUrlMain) return;
    const probe = await probeStream(withCredentials(cam.streamUrlMain, cam.username, decryptOptional(cam.passwordEnc)), 10_000, cam.rtspTransport);
    if (probe.ok) state.diagDetail = "A câmera responde; aguardando o servidor de streaming reconectar";
    else {
      const prefix =
        probe.kind === "auth" ? "Autenticação" : probe.kind === "unsupported" || probe.kind === "not_found" || probe.kind === "transport" ? "Compatibilidade" : "Rede";
      state.diagDetail = `${prefix}: ${probe.message}`;
    }
  } catch (err) {
    logger.debug({ err, cameraId: cam.id }, "Falha no diagnóstico da câmera");
  } finally {
    state.diagnosing = false;
  }
}

export async function superviseOnce() {
  const rows = await db.select().from(cameras);
  let paths: MtxPath[];
  try {
    paths = await mediamtx.listPaths();
    if (streamingDownNotified) {
      streamingDownNotified = false;
      await createEvent({ type: "system", message: "Servidor de streaming voltou a responder" });
    }
  } catch (err) {
    if (!streamingDownNotified) {
      streamingDownNotified = true;
      logger.error({ err: (err as Error).message }, "Servidor de streaming indisponível");
      await createEvent({ type: "system", severity: "critical", message: "Servidor de streaming (MediaMTX) indisponível — as câmeras não podem ser exibidas nem gravadas" });
    }
    return;
  }
  const byName = new Map(paths.map((p) => [p.name, p]));
  const now = Date.now();

  for (const cam of rows) {
    try {
      const otherHosts = new Set(rows.filter((r) => r.id !== cam.id).map((r) => r.host));
      await superviseCamera(cam, byName.get(pathNames.main(cam.id)), now, otherHosts);
    } catch (err) {
      logger.error({ err, cameraId: cam.id }, "Erro ao supervisionar câmera");
    }
  }
  for (const id of states.keys()) if (!rows.some((r) => r.id === id)) states.delete(id);
}

async function superviseCamera(cam: Camera, path: MtxPath | undefined, now: number, otherHosts: Set<string>) {
  const state = states.get(cam.id) ?? {};
  states.set(cam.id, state);

  let next: Evaluation;
  if (!cam.enabled) next = { status: "disabled", detail: "Câmera desativada", online: false };
  else if (!cam.streamUrlMain) next = { status: "error", detail: "URL de stream não configurada", online: false };
  else next = evaluate(path, state, cam.status, now);

  if (cam.enabled && cam.streamUrlMain && !next.online && next.status === "offline") void diagnose(cam, state, otherHosts);

  const changed = next.status !== cam.status || next.detail !== cam.statusDetail;
  const persistSeen = next.online && (!state.lastSeenPersistedAt || now - state.lastSeenPersistedAt > LAST_SEEN_PERSIST_MS);
  if (!changed && !persistSeen) return;

  const lastSeenAt = next.online ? new Date(now) : cam.lastSeenAt;
  await db.update(cameras).set({ status: next.status, statusDetail: next.detail, lastSeenAt }).where(eq(cameras.id, cam.id));
  if (persistSeen) state.lastSeenPersistedAt = now;
  if (changed) {
    await publish({ type: "camera.status", cameraId: cam.id, status: next.status, detail: next.detail, lastSeenAt: lastSeenAt?.toISOString() ?? null });
  }

  if (next.status === "online" && cam.status !== "online") {
    state.signalLostNotified = false;
    if (state.offlineNotified || cam.status === "offline" || cam.status === "error") await createEvent({ type: "camera_online", cameraId: cam.id, message: `Câmera "${cam.name}" reconectada` });
    state.offlineNotified = false;
    state.everOnline = true;
  }
  if (next.status === "offline" && cam.status !== "offline" && !state.offlineNotified) {
    state.offlineNotified = true;
    await createEvent({
      type: "camera_offline",
      cameraId: cam.id,
      message: `Câmera "${cam.name}" desconectada${next.detail ? ` — ${next.detail}` : ""}`,
      data: { detail: next.detail },
    });
  }
  if (next.status === "error" && next.detail?.includes("perda de sinal") && !state.signalLostNotified) {
    state.signalLostNotified = true;
    await createEvent({ type: "signal_lost", cameraId: cam.id, message: `Perda de sinal na câmera "${cam.name}"` });
  }
}
