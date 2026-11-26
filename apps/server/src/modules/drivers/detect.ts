import { probeStream, type ProbeResult } from "../../lib/ffmpeg.js";
import { buildRtspUrl, redactUrl, stripCredentials, tcpProbe, withCredentials } from "../../lib/net.js";
import { getOnvifInfo, translateOnvifError, type OnvifInfo } from "../onvif/client.js";
import type { CameraDriver, DriverCameraInput } from "./types.js";

export type DetectionAttempt = { url: string; ok: boolean; message: string };

export type DetectionResult = {
  ok: boolean;
  message: string;
  errorKind?: "network" | "auth" | "not_found" | "unsupported" | "timeout" | "transport" | "udp_blocked" | "unknown";
  streamUrlMain?: string;
  streamUrlSub?: string;
  codec?: string;
  resolution?: string;
  hasAudio?: boolean;
  hasPtz?: boolean;
  onvifPort?: number;
  rtspTransport?: "tcp" | "udp";
  onvif?: Pick<OnvifInfo, "manufacturer" | "model" | "firmwareVersion" | "profiles">;
  attempts: DetectionAttempt[];
};

const MAX_CANDIDATE_ATTEMPTS = 8;

function describe(probe: ProbeResult) {
  if (!probe.ok) return probe.message;
  const v = probe.video;
  return `OK — ${v?.codec ?? "?"} ${v?.width ?? "?"}x${v?.height ?? "?"}${probe.audio ? ` + áudio ${probe.audio.codec}` : ""}`;
}

function replaceHost(uri: string, host: string, fallbackPort: number): string {
  const u = new URL(uri);
  u.hostname = host;
  if (!u.port) u.port = String(fallbackPort);
  return u.toString();
}

async function tryOnvif(input: DriverCameraInput, driver: CameraDriver, attempts: DetectionAttempt[]): Promise<DetectionResult | "auth" | undefined> {
  const ports = [...new Set([input.onvifPort, ...(driver.onvifPorts ?? [])].filter((p): p is number => typeof p === "number"))];
  for (const port of ports) {
    const tcp = await tcpProbe(input.host, port, 1500);
    if (!tcp.ok) {
      attempts.push({ url: `onvif://${input.host}:${port}`, ok: false, message: tcp.message });
      continue;
    }
    try {
      const info = await getOnvifInfo({ host: input.host, port, username: input.username, password: input.password });
      const withUri = info.profiles.filter((p) => p.streamUri);
      attempts.push({ url: `onvif://${input.host}:${port}`, ok: true, message: `ONVIF: ${info.manufacturer ?? ""} ${info.model ?? ""} (${withUri.length} perfis)` });
      if (withUri.length === 0) continue;
      const sorted = [...withUri].sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0));
      const main = stripCredentials(replaceHost(sorted[0]!.streamUri!, input.host, input.rtspPort)).url;
      const subProfile = sorted.length > 1 ? sorted[sorted.length - 1] : undefined;
      const sub = subProfile ? stripCredentials(replaceHost(subProfile.streamUri!, input.host, input.rtspPort)).url : undefined;
      const probe = await probeStream(withCredentials(main, input.username, input.password), 12_000, input.rtspTransport ?? "auto");
      attempts.push({ url: redactUrl(main), ok: probe.ok, message: describe(probe) });
      if (!probe.ok) return { ok: false, message: probe.message, errorKind: probe.kind, attempts, onvifPort: port };
      return {
        ok: true,
        message: `Stream detectado via ONVIF (${info.manufacturer ?? "fabricante desconhecido"} ${info.model ?? ""})`.trim(),
        streamUrlMain: main,
        streamUrlSub: sub,
        codec: probe.video?.codec,
        resolution: probe.video?.width ? `${probe.video.width}x${probe.video.height}` : undefined,
        hasAudio: Boolean(probe.audio),
        hasPtz: info.hasPtz,
        onvifPort: port,
        rtspTransport: probe.transport,
        onvif: { manufacturer: info.manufacturer, model: info.model, firmwareVersion: info.firmwareVersion, profiles: info.profiles.map((p) => ({ ...p, streamUri: p.streamUri ? redactUrl(p.streamUri) : undefined })) },
        attempts,
      };
    } catch (err) {
      const message = translateOnvifError(err);
      attempts.push({ url: `onvif://${input.host}:${port}`, ok: false, message });
      if (message.includes("usuário ou senha")) return "auth";
    }
  }
  return undefined;
}

export async function detectStreams(input: DriverCameraInput, driver: CameraDriver): Promise<DetectionResult> {
  const attempts: DetectionAttempt[] = [];

  if (driver.capabilities.onvif) {
    const onvif = await tryOnvif(input, driver, attempts);
    if (onvif === "auth") return { ok: false, errorKind: "auth", message: "Usuário ou senha incorretos (ONVIF)", attempts };
    if (onvif) return onvif;
  }

  const rtsp = await tcpProbe(input.host, input.rtspPort, 3000);
  if (!rtsp.ok) {
    attempts.push({ url: `rtsp://${input.host}:${input.rtspPort}`, ok: false, message: rtsp.message });
    return { ok: false, errorKind: "network", message: `Porta RTSP inacessível: ${rtsp.message}`, attempts };
  }

  let tried = 0;
  for (const candidate of driver.streamCandidates) {
    if (tried++ >= MAX_CANDIDATE_ATTEMPTS) break;
    const main = buildRtspUrl({ host: input.host, port: input.rtspPort, path: candidate.main });
    const probe = await probeStream(withCredentials(main, input.username, input.password), 12_000, input.rtspTransport ?? "auto");
    attempts.push({ url: main, ok: probe.ok, message: describe(probe) });
    if (!probe.ok) {
      // Stop on auth failures: cheap cameras lock accounts after a few bad logins.
      if (probe.kind === "auth") return { ok: false, errorKind: "auth", message: probe.message, attempts };
      // The path exists and answers, only the transport fails: trying other paths would just hammer the camera.
      if (probe.kind === "udp_blocked" || probe.kind === "transport")
        return { ok: false, errorKind: probe.kind, message: probe.message, streamUrlMain: main, streamUrlSub: candidate.sub ? buildRtspUrl({ host: input.host, port: input.rtspPort, path: candidate.sub }) : undefined, rtspTransport: "udp", attempts };
      continue;
    }
    let sub: string | undefined;
    if (candidate.sub) {
      const subUrl = buildRtspUrl({ host: input.host, port: input.rtspPort, path: candidate.sub });
      const subProbe = await probeStream(withCredentials(subUrl, input.username, input.password), 8000, probe.transport);
      attempts.push({ url: subUrl, ok: subProbe.ok, message: describe(subProbe) });
      if (subProbe.ok) sub = subUrl;
    }
    return {
      ok: true,
      message: `Stream encontrado (${candidate.label ?? candidate.main})`,
      streamUrlMain: main,
      streamUrlSub: sub,
      codec: probe.video?.codec,
      resolution: probe.video?.width ? `${probe.video.width}x${probe.video.height}` : undefined,
      hasAudio: Boolean(probe.audio),
      rtspTransport: probe.transport,
      attempts,
    };
  }

  return {
    ok: false,
    errorKind: "not_found",
    message:
      "A porta RTSP responde, mas nenhum caminho conhecido funcionou. Informe a URL manualmente ou verifique se o modelo permite acesso RTSP/ONVIF local.",
    attempts,
  };
}
