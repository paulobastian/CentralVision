import { eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { cameras, motionSettings, recordingPolicies, type Camera } from "../../db/schema.js";
import { logger } from "../../lib/logger.js";
import { buildRtspUrl, stripCredentials } from "../../lib/net.js";
import { redis } from "../../lib/redis.js";
import { secretBox } from "../../lib/secrets.js";
import { getDriver } from "../drivers/registry.js";
import { isManualActive } from "../recordings/policy.js";
import { pathNames } from "../streaming/mediamtx.js";
import { reconcileAll } from "../streaming/reconcile.js";
import type { Perms } from "../users/permissions.js";
import type { CameraInput } from "./schemas.js";

/** Moves credentials typed inside the URL into the dedicated fields so URLs are never stored with secrets. */
export function normalizeCredentials<T extends Partial<CameraInput>>(input: T): T {
  const out = { ...input };
  for (const key of ["streamUrlMain", "streamUrlSub"] as const) {
    const value = out[key];
    if (!value) continue;
    const { url, username, password } = stripCredentials(value);
    out[key] = url as T[typeof key];
    if (username && !out.username) out.username = username as T["username"];
    if (password && !out.password) out.password = password;
  }
  return out;
}

export function applyDriverDefaults<T extends Partial<CameraInput>>(input: T): T {
  if (input.streamUrlMain || !input.host) return input;
  const driver = getDriver(input.vendor ?? "generic-rtsp");
  const first = driver.streamCandidates[0];
  if (!first) return input;
  const port = input.rtspPort ?? driver.defaults.rtspPort;
  return {
    ...input,
    streamUrlMain: buildRtspUrl({ host: input.host, port, path: first.main }),
    streamUrlSub: input.streamUrlSub ?? (first.sub ? buildRtspUrl({ host: input.host, port, path: first.sub }) : null),
  };
}

export function encryptPasswordField(input: { password?: string; clearPassword?: boolean }): { passwordEnc?: string | null } {
  if (input.clearPassword) return { passwordEnc: null };
  if (input.password) return { passwordEnc: secretBox.encrypt(input.password) };
  return {};
}

export async function ensureCameraDefaults(cameraId: string) {
  await db.insert(recordingPolicies).values({ cameraId }).onConflictDoNothing();
  await db.insert(motionSettings).values({ cameraId }).onConflictDoNothing();
}

export type CameraView = ReturnType<typeof serializeCamera>;

export function serializeCamera(
  cam: Camera,
  opts: { admin: boolean; perms: Perms; recording?: { mode: string; manualUntil: Date | null; active: boolean } },
) {
  const base = {
    id: cam.id,
    name: cam.name,
    location: cam.location,
    groupId: cam.groupId,
    vendor: cam.vendor,
    model: cam.model,
    resolution: cam.resolution,
    codec: cam.codec,
    transcode: cam.transcode,
    hasAudio: cam.hasAudio,
    hasPtz: cam.hasPtz,
    enabled: cam.enabled,
    status: cam.enabled ? cam.status : "disabled",
    statusDetail: cam.statusDetail,
    lastSeenAt: cam.lastSeenAt,
    sortOrder: cam.sortOrder,
    hasSubStream: Boolean(cam.streamUrlSub),
    permissions: opts.perms,
    recording: opts.recording,
    paths: { main: pathNames.main(cam.id), sub: cam.streamUrlSub ? pathNames.sub(cam.id) : null, transcoded: cam.transcode ? pathNames.transcoded(cam.id) : null },
  };
  if (!opts.admin) return base;
  // Network details are only for administrators (user segregation).
  return {
    ...base,
    protocol: cam.protocol,
    host: cam.host,
    macAddress: cam.macAddress,
    httpPort: cam.httpPort,
    rtspPort: cam.rtspPort,
    rtspTransport: cam.rtspTransport,
    customRecorder: cam.customRecorder,
    onvifPort: cam.onvifPort,
    username: cam.username,
    hasPassword: Boolean(cam.passwordEnc),
    streamUrlMain: cam.streamUrlMain,
    streamUrlSub: cam.streamUrlSub,
    audioUrl: cam.audioUrl,
    createdAt: cam.createdAt,
    updatedAt: cam.updatedAt,
  };
}

export async function getCameraOrThrow(id: string) {
  const [cam] = await db.select().from(cameras).where(eq(cameras.id, id));
  return cam;
}

let pending: NodeJS.Timeout | undefined;
/** Debounced reconcile; retries while another process holds the reconcile lock. */
export function scheduleReconcile(delayMs = 300, attempt = 0) {
  if (pending) clearTimeout(pending);
  pending = setTimeout(async () => {
    pending = undefined;
    try {
      const report = await reconcileAll();
      if (!report && attempt < 10) scheduleReconcile(1500, attempt + 1);
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "Reconciliação adiada: servidor de streaming indisponível");
      if (attempt < 10) scheduleReconcile(3000, attempt + 1);
    }
  }, delayMs);
}

export async function recordingSummary(cameraIds: string[]) {
  if (cameraIds.length === 0) return new Map<string, { mode: string; manualUntil: Date | null; active: boolean }>();
  const rows = await db.select().from(recordingPolicies);
  const activeKeys = await redis.mget(...cameraIds.map((id) => `cv:recording:active:${id}`));
  const byId = new Map(rows.map((r) => [r.cameraId, r]));
  return new Map(
    cameraIds.map((id, i) => {
      const p = byId.get(id);
      return [id, { mode: p?.mode ?? "off", manualUntil: p && isManualActive(p) ? p.manualUntil : null, active: activeKeys[i] === "1" }];
    }),
  );
}
