import { eq } from "drizzle-orm";
import { env } from "../../config/env.js";
import { db } from "../../db/client.js";
import { cameras, motionSettings, recordingPolicies, type Camera } from "../../db/schema.js";
import { sha256 } from "../../lib/crypto.js";
import { logger } from "../../lib/logger.js";
import { withCredentials } from "../../lib/net.js";
import { redis, withLock } from "../../lib/redis.js";
import { decryptOptional } from "../../lib/secrets.js";
import { shouldRecord, type PolicyLike } from "../recordings/policy.js";
import { MediaMtxError, mediamtx, pathNames, type MtxPathConf } from "./mediamtx.js";

type CameraRow = Camera & { policy: PolicyLike | null; motionEnabled: boolean };

export const SEGMENT_SECONDS = 60;

export const mediamtxTransport = (t: Camera["rtspTransport"]) => (t === "auto" ? "automatic" : t);

function transcodeCommand(cameraId: string) {
  const creds = `${env.MEDIAMTX_INTERNAL_USER}:${env.MEDIAMTX_INTERNAL_PASSWORD}`;
  return [
    "ffmpeg -hide_banner -loglevel error -rtsp_transport tcp",
    `-i rtsp://${creds}@localhost:$RTSP_PORT/${pathNames.main(cameraId)}`,
    "-map 0:v:0 -map 0:a:0? -c:v libx264 -preset veryfast -tune zerolatency -profile:v main -pix_fmt yuv420p -g 50",
    "-c:a libopus -b:a 48k -ar 48000",
    `-f rtsp -rtsp_transport tcp rtsp://${creds}@localhost:$RTSP_PORT/$MTX_PATH`,
  ].join(" ");
}

/** Builds the MediaMTX path configuration that a camera row should have. Credentials are decrypted only here. */
export function desiredPaths(cam: CameraRow, now = new Date()): Map<string, MtxPathConf> {
  const out = new Map<string, MtxPathConf>();
  if (!cam.enabled || !cam.streamUrlMain) return out;
  const password = decryptOptional(cam.passwordEnc);

  out.set(pathNames.main(cam.id), {
    source: withCredentials(cam.streamUrlMain, cam.username, password),
    rtspTransport: mediamtxTransport(cam.rtspTransport),
    sourceOnDemand: false,
    // customRecorder cameras record via a dedicated process supervised by the worker (see worker/customRecording.ts)
    // instead of MediaMTX's native recorder — some sources (seen with a UDP Yoosee camera) come out with
    // undecodable video via MediaMTX's own recorder even though live playback of the same source is fine.
    record: cam.customRecorder ? false : shouldRecord(cam.policy, now),
    recordPath: `${env.RECORDINGS_PATH_IN_MEDIAMTX}/%path/%Y-%m-%d_%H-%M-%S-%f`,
    recordFormat: "fmp4",
    recordSegmentDuration: `${SEGMENT_SECONDS}s`,
    recordDeleteAfter: "0s",
  });

  if (cam.streamUrlSub) {
    out.set(pathNames.sub(cam.id), {
      source: withCredentials(cam.streamUrlSub, cam.username, password),
      rtspTransport: mediamtxTransport(cam.rtspTransport),
      // The motion detector reads the sub stream continuously; otherwise only open it while someone watches.
      sourceOnDemand: !cam.motionEnabled,
      sourceOnDemandStartTimeout: "15s",
      sourceOnDemandCloseAfter: "30s",
      record: false,
    });
  }

  if (cam.transcode) {
    out.set(pathNames.transcoded(cam.id), {
      source: "publisher",
      runOnInit: transcodeCommand(cam.id),
      runOnInitRestart: true,
      record: false,
    });
  }
  return out;
}

export async function loadCameraRows(cameraId?: string): Promise<CameraRow[]> {
  const rows = await db
    .select({ camera: cameras, policy: recordingPolicies, motion: motionSettings })
    .from(cameras)
    .leftJoin(recordingPolicies, eq(recordingPolicies.cameraId, cameras.id))
    .leftJoin(motionSettings, eq(motionSettings.cameraId, cameras.id))
    .where(cameraId ? eq(cameras.id, cameraId) : undefined);
  return rows.map((r) => ({
    ...r.camera,
    policy: r.policy,
    motionEnabled: Boolean(r.motion?.enabled && r.motion.source === "server"),
  }));
}

const hashKey = (name: string) => `cv:mtx:hash:${name}`;

async function apply(name: string, conf: MtxPathConf, exists: boolean) {
  const hash = sha256(JSON.stringify(conf));
  if (exists && (await redis.get(hashKey(name))) === hash) return false;
  try {
    if (exists) await mediamtx.replacePath(name, conf);
    else await mediamtx.addPath(name, conf);
  } catch (err) {
    // Another process may have added the path between list and add.
    if (err instanceof MediaMtxError && err.status === 400 && !exists) await mediamtx.replacePath(name, conf);
    else throw err;
  }
  await redis.set(hashKey(name), hash);
  return true;
}

export type ReconcileReport = { added: number; updated: number; removed: number; errors: string[] };

export async function reconcileAll(): Promise<ReconcileReport | undefined> {
  return withLock("reconcile", 30_000, async () => {
    const report: ReconcileReport = { added: 0, updated: 0, removed: 0, errors: [] };
    const [rows, existing] = await Promise.all([loadCameraRows(), mediamtx.listConfigPaths()]);
    const existingNames = new Set(existing.map((p) => String(p.name)));
    const desired = new Map<string, MtxPathConf>();
    for (const row of rows) for (const [name, conf] of desiredPaths(row)) desired.set(name, conf);

    for (const [name, conf] of desired) {
      try {
        const exists = existingNames.has(name);
        if (await apply(name, conf, exists)) exists ? report.updated++ : report.added++;
      } catch (err) {
        report.errors.push(`${name}: ${(err as Error).message}`);
      }
    }
    for (const name of existingNames) {
      if (pathNames.parse(name) && !desired.has(name)) {
        try {
          await mediamtx.deletePath(name);
          await redis.del(hashKey(name));
          report.removed++;
        } catch (err) {
          report.errors.push(`${name}: ${(err as Error).message}`);
        }
      }
    }
    if (report.added || report.updated || report.removed || report.errors.length) logger.info(report, "Reconciliação de streams concluída");
    return report;
  });
}

/** Forces MediaMTX to drop and reopen the camera connections (per-camera restart). */
export async function restartCameraStreams(cameraId: string) {
  const [row] = await loadCameraRows(cameraId);
  const names = [pathNames.main(cameraId), pathNames.sub(cameraId), pathNames.transcoded(cameraId)];
  for (const name of names) {
    await mediamtx.deletePath(name).catch(() => undefined);
    await redis.del(hashKey(name));
  }
  if (!row) return;
  for (const [name, conf] of desiredPaths(row)) await apply(name, conf, false);
}

export async function forgetCameraHashes(cameraId: string) {
  await redis.del(hashKey(pathNames.main(cameraId)), hashKey(pathNames.sub(cameraId)), hashKey(pathNames.transcoded(cameraId)));
}
