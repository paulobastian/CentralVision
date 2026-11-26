import onvif, { type Cam as CamType } from "onvif";

const { Cam } = onvif;

export type OnvifConnection = { host: string; port: number; username?: string | null; password?: string | null };

export type OnvifInfo = {
  manufacturer?: string;
  model?: string;
  firmwareVersion?: string;
  serialNumber?: string;
  hardwareId?: string;
  profiles: { token: string; name: string; encoding?: string; width?: number; height?: number; streamUri?: string }[];
  hasPtz: boolean;
};

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function call<T>(fn: (cb: (err: Error | null, data: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => fn((err, data) => (err ? reject(err) : resolve(data))));
}

export function translateOnvifError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.toLowerCase();
  if (m.includes("notauthorized") || m.includes("not authorized") || m.includes("401") || m.includes("sender not authorized"))
    return "ONVIF: usuário ou senha incorretos";
  if (m.includes("econnrefused")) return "ONVIF: porta fechada (verifique a porta ONVIF da câmera)";
  if (m.includes("timeout") || m.includes("etimedout")) return "ONVIF: câmera não respondeu a tempo";
  if (m.includes("ehostunreach") || m.includes("enetunreach")) return "ONVIF: câmera inacessível na rede";
  return `ONVIF: ${msg.slice(0, 180)}`;
}

export async function connectOnvif(conn: OnvifConnection, timeoutMs = 10_000): Promise<CamType> {
  return withTimeout(
    new Promise<CamType>((resolve, reject) => {
      const cam: CamType = new Cam(
        {
          hostname: conn.host,
          port: conn.port,
          username: conn.username ?? undefined,
          password: conn.password ?? undefined,
          timeout: timeoutMs,
          preserveAddress: true,
        },
        (err) => (err ? reject(err) : resolve(cam)),
      );
    }),
    timeoutMs + 1000,
    "timeout",
  );
}

export async function getOnvifInfo(conn: OnvifConnection): Promise<OnvifInfo> {
  const cam = await connectOnvif(conn);
  const info = await call<Record<string, string>>((cb) => cam.getDeviceInformation(cb)).catch(() => ({}) as Record<string, string>);
  const profiles: OnvifInfo["profiles"] = [];
  for (const p of cam.profiles ?? []) {
    const token = p.$.token;
    const uri = await call<{ uri: string }>((cb) => cam.getStreamUri({ protocol: "RTSP", profileToken: token }, cb))
      .then((r) => r.uri)
      .catch(() => undefined);
    profiles.push({
      token,
      name: p.name,
      encoding: p.videoEncoderConfiguration?.encoding,
      width: p.videoEncoderConfiguration?.resolution?.width,
      height: p.videoEncoderConfiguration?.resolution?.height,
      streamUri: uri,
    });
  }
  const hasPtz = (cam.profiles ?? []).some((p) => Boolean(p.PTZConfiguration)) || Boolean((cam.capabilities as { PTZ?: unknown } | undefined)?.PTZ);
  return {
    manufacturer: info.manufacturer,
    model: info.model,
    firmwareVersion: info.firmwareVersion,
    serialNumber: info.serialNumber,
    hardwareId: info.hardwareId,
    profiles,
    hasPtz,
  };
}

export { call as onvifCall };
