import type { Cam } from "onvif";
import { db } from "../../db/client.js";
import { cameras, type Camera } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { decryptOptional } from "../../lib/secrets.js";
import { getDriver } from "../drivers/registry.js";
import { connectOnvif, onvifCall, translateOnvifError } from "../onvif/client.js";
import { eq } from "drizzle-orm";

const connections = new Map<string, { cam: Cam; key: string; at: number }>();
const TTL_MS = 5 * 60_000;

const connectionKey = (c: Camera) => [c.host, c.onvifPort, c.httpPort, c.username, c.passwordEnc, c.updatedAt.getTime()].join("|");

/** Reuses ONVIF sessions per camera: PTZ commands must be fast while the joystick is held. */
export async function ptzCamera(cameraId: string): Promise<{ cam: Cam; camera: Camera; profileToken?: string }> {
  const [camera] = await db.select().from(cameras).where(eq(cameras.id, cameraId));
  if (!camera) throw new AppError(404, "NOT_FOUND", "Câmera não encontrada");
  if (!camera.hasPtz) throw new AppError(400, "PTZ_UNSUPPORTED", "Esta câmera não está marcada como PTZ. Edite a câmera e ative \"Possui PTZ\".");
  const key = connectionKey(camera);
  const cached = connections.get(cameraId);
  if (cached && cached.key === key && Date.now() - cached.at < TTL_MS) return { cam: cached.cam, camera, profileToken: cached.cam.defaultProfile?.$.token };
  const port = camera.onvifPort ?? getDriver(camera.vendor).defaults.onvifPort ?? camera.httpPort;
  try {
    const cam = await connectOnvif({ host: camera.host, port, username: camera.username, password: decryptOptional(camera.passwordEnc) }, 8000);
    connections.set(cameraId, { cam, key, at: Date.now() });
    return { cam, camera, profileToken: cam.defaultProfile?.$.token };
  } catch (err) {
    throw new AppError(502, "PTZ_CONNECT_FAILED", translateOnvifError(err));
  }
}

const clamp = (v: number) => Math.max(-1, Math.min(1, v));

async function run<T>(cameraId: string, fn: (ctx: Awaited<ReturnType<typeof ptzCamera>>) => Promise<T>): Promise<T> {
  const ctx = await ptzCamera(cameraId);
  try {
    return await fn(ctx);
  } catch (err) {
    connections.delete(cameraId);
    if (err instanceof AppError) throw err;
    throw new AppError(502, "PTZ_COMMAND_FAILED", `${translateOnvifError(err)}. A câmera pode não suportar este comando PTZ.`);
  }
}

export const ptz = {
  move: (cameraId: string, v: { x: number; y: number; zoom: number; speed: number }) =>
    run(cameraId, ({ cam, profileToken }) => {
      const s = Math.max(0.05, Math.min(1, v.speed));
      return onvifCall((cb) => cam.continuousMove({ x: clamp(v.x * s), y: clamp(v.y * s), zoom: clamp(v.zoom * s), profileToken }, cb));
    }),
  stop: (cameraId: string) => run(cameraId, ({ cam, profileToken }) => onvifCall((cb) => cam.stop({ panTilt: true, zoom: true, profileToken }, cb))),
  presets: (cameraId: string) =>
    run(cameraId, async ({ cam, profileToken }) => {
      const map = await onvifCall<Record<string, string>>((cb) => cam.getPresets({ profileToken }, cb));
      return Object.entries(map ?? {}).map(([name, token]) => ({ name, token }));
    }),
  savePreset: (cameraId: string, name: string, token?: string) =>
    run(cameraId, async ({ cam, profileToken }) => {
      const result = await onvifCall<unknown>((cb) => cam.setPreset({ presetName: name, presetToken: token, profileToken }, cb));
      const json = JSON.stringify(result ?? "");
      return /"presetToken":"([^"]+)"/i.exec(json)?.[1] ?? /PresetToken"?:"?([\w-]+)/i.exec(json)?.[1] ?? token ?? null;
    }),
  gotoPreset: (cameraId: string, token: string, speed = 1) =>
    run(cameraId, ({ cam, profileToken }) => onvifCall((cb) => cam.gotoPreset({ preset: token, profileToken, speed: { x: speed, y: speed, zoom: speed } }, cb))),
  removePreset: (cameraId: string, token: string) => run(cameraId, ({ cam, profileToken }) => onvifCall((cb) => cam.removePreset({ presetToken: token, profileToken }, cb))),
};
