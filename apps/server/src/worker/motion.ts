import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { env } from "../config/env.js";
import { db } from "../db/client.js";
import { cameras, events, motionSettings, recordingPolicies } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import { captureJpeg, FFMPEG } from "../lib/ffmpeg.js";
import { logger } from "../lib/logger.js";
import { publish, redis } from "../lib/redis.js";
import { decryptOptional } from "../lib/secrets.js";
import { createEvent, NOTIFY_QUEUE } from "../modules/events/service.js";
import { FRAME_SIZE, MotionAnalyzer, MotionTracker, type TrackerEvent } from "../modules/motion/analyzer.js";
import { connectOnvif } from "../modules/onvif/client.js";
import { getDriver } from "../modules/drivers/registry.js";
import { markMotionSegments } from "../modules/recordings/service.js";
import { pathNames } from "../modules/streaming/mediamtx.js";
import { getSetting } from "../modules/system/settings.js";

export const SNAPSHOT_DIR = () => path.join(env.RECORDINGS_PATH, ".snapshots");

type MotionConfig = {
  cameraId: string;
  cameraName: string;
  source: "server" | "onvif";
  sensitivity: number;
  minAreaPercent: number;
  cooldownSeconds: number;
  zones: (typeof motionSettings.$inferSelect)["zones"];
  notify: boolean;
  preSeconds: number;
  postSeconds: number;
  pathName: string;
  onvif: { host: string; port: number; username: string | null; password: string | null };
};

type Runner = { key: string; stop: () => void };
const runners = new Map<string, Runner>();

const internalRtsp = (pathName: string) => {
  const base = new URL(env.MEDIAMTX_RTSP_URL);
  return `rtsp://${env.MEDIAMTX_INTERNAL_USER}:${env.MEDIAMTX_INTERNAL_PASSWORD}@${base.host}/${pathName}`;
};

async function onTrackerEvent(cfg: MotionConfig, ev: TrackerEvent, state: { eventId: number | null }, source: string) {
  if (ev.type === "start") {
    const row = await createEvent({
      type: "motion",
      cameraId: cfg.cameraId,
      message: `Movimento detectado em "${cfg.cameraName}"`,
      startedAt: new Date(ev.at),
      data: { score: Math.round(ev.score * 10) / 10, source },
      notify: false,
    });
    state.eventId = row?.id ?? null;
    await publish({ type: "motion.state", cameraId: cfg.cameraId, active: true });
    if (!row) return;

    let snapshot = false;
    try {
      const jpeg = await captureJpeg(internalRtsp(pathNames.main(cfg.cameraId)), 10_000);
      await mkdir(SNAPSHOT_DIR(), { recursive: true });
      await writeFile(path.join(SNAPSHOT_DIR(), `${row.id}.jpg`), jpeg);
      snapshot = true;
      await db
        .update(events)
        .set({ data: sql`coalesce(${events.data}, '{}'::jsonb) || '{"snapshot": true}'::jsonb` })
        .where(eq(events.id, row.id));
    } catch (err) {
      logger.debug({ err: (err as Error).message, cameraId: cfg.cameraId }, "Sem imagem para o evento de movimento");
    }

    if (cfg.notify) {
      const { motionCooldownSeconds } = await getSetting("notifications");
      const allowed = motionCooldownSeconds === 0 || (await redis.set(`cv:motion:notified:${cfg.cameraId}`, "1", "EX", motionCooldownSeconds, "NX"));
      if (allowed) await redis.lpush(NOTIFY_QUEUE, String(row.id));
    }
    logger.info({ cameraId: cfg.cameraId, eventId: row.id, snapshot }, "Movimento detectado");
    return;
  }

  const eventId = state.eventId;
  state.eventId = null;
  await publish({ type: "motion.state", cameraId: cfg.cameraId, active: false });
  if (eventId) {
    await db
      .update(events)
      .set({
        endedAt: new Date(ev.endedAt),
        data: sql`coalesce(${events.data}, '{}'::jsonb) || ${JSON.stringify({ peakScore: Math.round(ev.peakScore * 10) / 10 })}::jsonb`,
      })
      .where(eq(events.id, eventId));
  }
  const window = { start: new Date(ev.startedAt - cfg.preSeconds * 1000), end: new Date(ev.endedAt + cfg.postSeconds * 1000) };
  await markMotionSegments(cfg.cameraId, window);
  // Post-event segments are indexed later; mark again once they exist.
  setTimeout(() => void markMotionSegments(cfg.cameraId, window).catch(() => undefined), (cfg.postSeconds + 120) * 1000).unref();
}

function statusWriter(cameraId: string) {
  let peak = 0;
  let active = false;
  let running = false;
  let error: string | null = null;
  const timer = setInterval(() => {
    void redis
      .set(`cv:motion:status:${cameraId}`, JSON.stringify({ score: Math.round(peak * 10) / 10, active, running, error, at: Date.now() }), "EX", 10)
      .catch(() => undefined);
    peak = 0;
  }, 1000);
  return {
    score: (s: number) => (peak = Math.max(peak, s)),
    set: (patch: { active?: boolean; running?: boolean; error?: string | null }) => {
      if (patch.active !== undefined) active = patch.active;
      if (patch.running !== undefined) running = patch.running;
      if (patch.error !== undefined) error = patch.error;
    },
    stop: () => clearInterval(timer),
  };
}

/** One isolated ffmpeg process per camera: a crash or offline camera never affects the others. */
function startServerRunner(cfg: MotionConfig): () => void {
  let stopped = false;
  let child: ChildProcessWithoutNullStreams | null = null;
  let restartTimer: NodeJS.Timeout | undefined;
  let backoff = 2000;
  const analyzer = () => new MotionAnalyzer({ sensitivity: cfg.sensitivity, minAreaPercent: cfg.minAreaPercent, zones: cfg.zones });
  let current = analyzer();
  const tracker = new MotionTracker(cfg.cooldownSeconds * 1000);
  const state = { eventId: null as number | null };
  const status = statusWriter(cfg.cameraId);
  let lastFrameAt = 0;

  const handle = (ev: TrackerEvent | null) => {
    if (!ev) return;
    status.set({ active: ev.type === "start" });
    void onTrackerEvent(cfg, ev, state, "server").catch((err) => logger.error({ err, cameraId: cfg.cameraId }, "Falha ao registrar evento de movimento"));
  };

  const idle = setInterval(() => {
    if (Date.now() - lastFrameAt > 2000) handle(tracker.update(false, 0, Date.now()));
  }, 1000);

  const launch = () => {
    if (stopped) return;
    const startedAt = Date.now();
    current = analyzer();
    const args = ["-hide_banner", "-loglevel", "error", "-rtsp_transport", "tcp", "-i", internalRtsp(cfg.pathName), "-an", "-vf", "fps=4,scale=160:90:flags=area,format=gray", "-f", "rawvideo", "pipe:1"];
    child = spawn(FFMPEG, args, { stdio: ["pipe", "pipe", "pipe"] });
    status.set({ running: true, error: null });
    let pending: Buffer = Buffer.alloc(0);
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= FRAME_SIZE) {
        const frame = pending.subarray(0, FRAME_SIZE);
        pending = pending.subarray(FRAME_SIZE);
        lastFrameAt = Date.now();
        const r = current.push(frame);
        status.score(r.score);
        handle(tracker.update(r.motion, r.score, lastFrameAt));
      }
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    child.on("close", (code) => {
      child = null;
      status.set({ running: false, error: stopped ? null : stderr.trim().split("\n").pop()?.slice(0, 200) ?? `ffmpeg saiu com código ${code}` });
      handle(tracker.flush(Date.now()));
      if (stopped) return;
      backoff = Date.now() - startedAt > 60_000 ? 2000 : Math.min(backoff * 2, 60_000);
      restartTimer = setTimeout(launch, backoff);
    });
  };
  launch();

  return () => {
    stopped = true;
    clearTimeout(restartTimer);
    clearInterval(idle);
    child?.kill("SIGTERM");
    handle(tracker.flush(Date.now()));
    status.stop();
  };
}

function isMotionMessage(message: unknown): boolean | null {
  const json = JSON.stringify(message);
  const topic = /"topic":\{"_":"([^"]+)"/.exec(json)?.[1] ?? "";
  if (!/motion|MotionAlarm|CellMotionDetector/i.test(topic) && !/IsMotion|MotionActive/i.test(json)) return null;
  const m = /"Name":"(IsMotion|State|MotionActive|Motion)","Value":(true|false|"true"|"false"|1|0)/i.exec(json);
  if (!m) return null;
  return /true|1/.test(m[2]!);
}

/** Uses the camera's own motion detection (ONVIF PullPoint events). */
function startOnvifRunner(cfg: MotionConfig): () => void {
  let stopped = false;
  let active = false;
  let retryTimer: NodeJS.Timeout | undefined;
  let backoff = 5000;
  let cam: Awaited<ReturnType<typeof connectOnvif>> | null = null;
  const tracker = new MotionTracker(cfg.cooldownSeconds * 1000);
  const state = { eventId: null as number | null };
  const status = statusWriter(cfg.cameraId);

  const tick = setInterval(() => {
    const ev = tracker.update(active, active ? 100 : 0, Date.now());
    if (active) status.score(100);
    if (ev) {
      status.set({ active: ev.type === "start" });
      void onTrackerEvent(cfg, ev, state, "onvif").catch((err) => logger.error({ err }, "Falha ao registrar evento ONVIF"));
    }
  }, 1000);

  const connect = async () => {
    if (stopped) return;
    try {
      cam = await connectOnvif(cfg.onvif, 10_000);
      status.set({ running: true, error: null });
      backoff = 5000;
      cam.on("event", (message: unknown) => {
        const motion = isMotionMessage(message);
        if (motion !== null) active = motion;
      });
      cam.on("error", (err: Error) => {
        status.set({ running: false, error: `ONVIF: ${err.message}` });
        cam?.removeAllListeners();
        cam = null;
        if (!stopped) retryTimer = setTimeout(connect, backoff);
      });
    } catch (err) {
      status.set({ running: false, error: `ONVIF: ${(err as Error).message}` });
      backoff = Math.min(backoff * 2, 300_000);
      retryTimer = setTimeout(connect, backoff);
    }
  };
  void connect();

  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearInterval(tick);
    cam?.removeAllListeners();
    const ev = tracker.flush(Date.now());
    if (ev) void onTrackerEvent(cfg, ev, state, "onvif").catch(() => undefined);
    status.stop();
  };
}

export async function syncMotionRunners() {
  const rows = await db
    .select({ camera: cameras, motion: motionSettings, policy: recordingPolicies })
    .from(motionSettings)
    .innerJoin(cameras, eq(cameras.id, motionSettings.cameraId))
    .leftJoin(recordingPolicies, eq(recordingPolicies.cameraId, cameras.id))
    .where(and(eq(motionSettings.enabled, true), eq(cameras.enabled, true)));

  const desired = new Map<string, MotionConfig>();
  for (const { camera, motion, policy } of rows) {
    if (!camera.streamUrlMain) continue;
    desired.set(camera.id, {
      cameraId: camera.id,
      cameraName: camera.name,
      source: motion.source,
      sensitivity: motion.sensitivity,
      minAreaPercent: motion.minAreaPercent,
      cooldownSeconds: motion.cooldownSeconds,
      zones: motion.zones,
      notify: motion.notify,
      preSeconds: policy?.preSeconds ?? 10,
      postSeconds: policy?.postSeconds ?? 30,
      pathName: camera.transcode ? pathNames.transcoded(camera.id) : camera.streamUrlSub ? pathNames.sub(camera.id) : pathNames.main(camera.id),
      onvif: {
        host: camera.host,
        port: camera.onvifPort ?? getDriver(camera.vendor).defaults.onvifPort ?? camera.httpPort,
        username: camera.username,
        password: decryptOptional(camera.passwordEnc),
      },
    });
  }

  for (const [id, runner] of runners) {
    const cfg = desired.get(id);
    if (!cfg || sha256(JSON.stringify(cfg)) !== runner.key) {
      runner.stop();
      runners.delete(id);
    }
  }
  for (const [id, cfg] of desired) {
    if (runners.has(id)) continue;
    const stop = cfg.source === "onvif" ? startOnvifRunner(cfg) : startServerRunner(cfg);
    runners.set(id, { key: sha256(JSON.stringify(cfg)), stop });
    logger.info({ cameraId: id, source: cfg.source }, "Detecção de movimento iniciada");
  }
}

export function stopMotionRunners() {
  for (const runner of runners.values()) runner.stop();
  runners.clear();
}

export { isMotionMessage };
