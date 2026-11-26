import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { eq } from "drizzle-orm";
import { env } from "../config/env.js";
import { db } from "../db/client.js";
import { cameras, recordingPolicies } from "../db/schema.js";
import { FFMPEG } from "../lib/ffmpeg.js";
import { logger } from "../lib/logger.js";
import { SEGMENT_SECONDS } from "../modules/streaming/reconcile.js";
import { shouldRecord } from "../modules/recordings/policy.js";
import { pathNames } from "../modules/streaming/mediamtx.js";

const internalRtsp = (pathName: string) => {
  const base = new URL(env.MEDIAMTX_RTSP_URL);
  return `rtsp://${env.MEDIAMTX_INTERNAL_USER}:${env.MEDIAMTX_INTERNAL_PASSWORD}@${base.host}/${pathName}`;
};

type Runner = { stop: () => void };
const runners = new Map<string, Runner>();

/**
 * Records a camera via a plain ffmpeg process that the worker spawns and supervises directly, reading the
 * known-good internal live relay (`cam-<id>`) — used instead of MediaMTX's native recorder for cameras whose
 * recordings otherwise come out with undecodable video (seen with a UDP Yoosee source) even though live playback
 * of the exact same source works fine. Writes straight into the directory/filename convention `indexSegments()`
 * already scans, so no separate indexing path is needed.
 *
 * This replaced an earlier attempt that ran the same ffmpeg command through MediaMTX's own `runOnInit` hook on a
 * `source: "publisher"` path: MediaMTX killed and relaunched that process roughly every 5 seconds, apparently
 * because nothing ever actually published into the path (confirmed by reproducing the same loop by applying the
 * command directly through MediaMTX's own config API, and by confirming a plain `sleep` runOnInit on the same path
 * was left running indefinitely — so it wasn't the command, it was MediaMTX's handling of an unpublished
 * publisher-source path). Supervising the process ourselves sidesteps that entirely.
 */
function startRecorder(cameraId: string): () => void {
  let stopped = false;
  let child: ChildProcessByStdio<null, null, Readable> | null = null;
  let restartTimer: NodeJS.Timeout | undefined;
  let backoff = 2000;

  const launch = async () => {
    if (stopped) return;
    const startedAt = Date.now();
    const dir = path.join(env.RECORDINGS_PATH, pathNames.main(cameraId));
    await mkdir(dir, { recursive: true }).catch((err: Error) => logger.warn({ err: err.message, cameraId }, "Não foi possível criar o diretório de gravação"));
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-rtsp_transport",
      "tcp",
      "-i",
      internalRtsp(pathNames.main(cameraId)),
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "64k",
      "-ar",
      "44100",
      "-f",
      "segment",
      "-segment_time",
      String(SEGMENT_SECONDS),
      "-reset_timestamps",
      "1",
      "-strftime",
      "1",
      // MediaMTX's playback reader needs the moov atom at the front of each finished file ("moov box not found"
      // otherwise, and it fails to list recordings for the WHOLE path if even one file is like this). A bare
      // "-movflags" is silently ignored by the "-f segment" muxer; it only takes effect when passed through
      // "-segment_format_options", matching the fragmented-mp4 layout MediaMTX's own native recorder writes.
      "-segment_format",
      "mp4",
      "-segment_format_options",
      "movflags=+frag_keyframe+empty_moov+default_base_moof",
      path.join(dir, "%Y-%m-%d_%H-%M-%S-000000.mp4"),
    ];
    child = spawn(FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, TZ: "UTC" } });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    child.on("close", (code) => {
      child = null;
      if (stopped) return;
      if (code !== 0) logger.warn({ cameraId, code, stderr: stderr.trim().split("\n").pop()?.slice(0, 300) }, "Gravador alternativo terminou inesperadamente");
      backoff = Date.now() - startedAt > 60_000 ? 2000 : Math.min(backoff * 2, 30_000);
      restartTimer = setTimeout(() => void launch(), backoff);
    });
  };
  void launch();

  return () => {
    stopped = true;
    clearTimeout(restartTimer);
    child?.kill("SIGTERM");
  };
}

export async function syncCustomRecorders() {
  const rows = await db
    .select({ camera: cameras, policy: recordingPolicies })
    .from(cameras)
    .leftJoin(recordingPolicies, eq(recordingPolicies.cameraId, cameras.id));
  const now = new Date();
  const desired = new Set<string>();
  for (const { camera, policy } of rows) {
    if (!camera.enabled || !camera.customRecorder || !camera.streamUrlMain) continue;
    if (!shouldRecord(policy, now)) continue;
    desired.add(camera.id);
  }

  for (const [id, runner] of runners) {
    if (!desired.has(id)) {
      runner.stop();
      runners.delete(id);
    }
  }
  for (const id of desired) {
    if (runners.has(id)) continue;
    runners.set(id, { stop: startRecorder(id) });
    logger.info({ cameraId: id }, "Gravador alternativo iniciado");
  }
}

export function stopCustomRecorders() {
  for (const runner of runners.values()) runner.stop();
  runners.clear();
}
