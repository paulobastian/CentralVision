import { loadCameraRows } from "../modules/streaming/reconcile.js";
import { shouldRecord } from "../modules/recordings/policy.js";
import { publish, redis } from "../lib/redis.js";
import { stopCustomRecorders, syncCustomRecorders } from "./customRecording.js";
import { stopMotionRunners, syncMotionRunners } from "./motion.js";
import { startNotifier, stopNotifier } from "./notifier.js";
import { runPatrols } from "./patrols.js";
import { writeAutomaticBackup } from "../modules/system/backup.js";
import { logger } from "../lib/logger.js";
import { checkStorage, enforceRetention, indexSegments } from "./recordings.js";
import { every } from "./scheduler.js";

async function publishRecordingStates() {
  const rows = await loadCameraRows();
  for (const cam of rows) {
    const active = cam.enabled && Boolean(cam.streamUrlMain) && shouldRecord(cam.policy);
    const key = `cv:recording:active:${cam.id}`;
    const previous = await redis.getset(key, active ? "1" : "0");
    if (previous !== (active ? "1" : "0")) await publish({ type: "recording.state", cameraId: cam.id, recording: active });
  }
}

/** Recording, storage, motion, notification, PTZ patrol and backup jobs. */
export async function registerPhaseJobs() {
  every("recording-state", 10_000, publishRecordingStates);
  every("recording-index", 30_000, indexSegments);
  every("storage-check", 60_000, checkStorage);
  every("recording-retention", 5 * 60_000, enforceRetention, { runNow: false });
  every("motion-runners", 10_000, syncMotionRunners);
  every("custom-recorders", 10_000, syncCustomRecorders);
  every("ptz-patrols", 3_000, runPatrols);
  every("automatic-backup", 10 * 60_000, async () => {
    const now = new Date();
    if (now.getHours() !== 3) return;
    const key = `cv:backup:auto:${now.toISOString().slice(0, 10)}`;
    if (!(await redis.set(key, "1", "EX", 26 * 3600, "NX"))) return;
    const name = await writeAutomaticBackup();
    logger.info({ name }, "Backup automático da configuração gerado");
  });
  startNotifier();
}

export async function stopPhaseJobs() {
  stopMotionRunners();
  stopCustomRecorders();
  stopNotifier();
}
