import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Readable } from "node:stream";
import { redactUrl } from "./net.js";

export type ProbeErrorKind = "auth" | "not_found" | "network" | "timeout" | "unsupported" | "transport" | "udp_blocked" | "unknown";
export type RtspTransport = "tcp" | "udp" | "auto";

export type ProbeStream = { type: "video" | "audio" | "other"; codec: string; width?: number; height?: number; fps?: number; sampleRate?: number };

export type ProbeResult =
  | { ok: true; streams: ProbeStream[]; video?: ProbeStream; audio?: ProbeStream; transport: "tcp" | "udp" }
  | { ok: false; kind: ProbeErrorKind; message: string };

export const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";
export const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";

export const UDP_ONLY_MESSAGE = "A câmera não aceita RTSP via TCP; selecione o transporte UDP";
export const UDP_BLOCKED_MESSAGE =
  "A câmera só envia vídeo via UDP e os pacotes não chegaram ao servidor. Em Docker Desktop (Windows/macOS) isso é bloqueado; em Linux use docker-compose.hostnet.yml (veja docs/SOLUCAO_PROBLEMAS.md)";

export function classifyFfmpegError(stderr: string): { kind: ProbeErrorKind; message: string } {
  const s = stderr.toLowerCase();
  if (s.includes("nonmatching transport") || s.includes("461 unsupported transport") || s.includes("unsupported transport"))
    return { kind: "transport", message: UDP_ONLY_MESSAGE };
  if (s.includes("401") || s.includes("unauthorized")) return { kind: "auth", message: "Usuário ou senha da câmera incorretos (RTSP 401)" };
  if (s.includes("403") || s.includes("forbidden")) return { kind: "auth", message: "Acesso negado pela câmera (RTSP 403)" };
  if (s.includes("404") || s.includes("not found") || s.includes("454") || s.includes("session not found"))
    return { kind: "not_found", message: "Caminho do stream não existe nesta câmera (RTSP 404)" };
  if (s.includes("connection refused")) return { kind: "network", message: "Porta RTSP recusou a conexão" };
  if (s.includes("no route to host") || s.includes("network is unreachable") || s.includes("host is unreachable"))
    return { kind: "network", message: "Câmera inacessível na rede" };
  if (s.includes("timed out") || s.includes("timeout")) return { kind: "timeout", message: "Tempo esgotado aguardando resposta da câmera" };
  if (s.includes("name or service not known") || s.includes("failed to resolve")) return { kind: "network", message: "Hostname da câmera não pôde ser resolvido" };
  if (s.includes("invalid data") || s.includes("unsupported") || s.includes("could not find codec"))
    return { kind: "unsupported", message: "Formato ou codec não suportado" };
  const last = stderr.trim().split("\n").filter(Boolean).pop() ?? "Erro desconhecido";
  return { kind: "unknown", message: redactUrl(last).slice(0, 200) };
}

function run(bin: string, args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: Buffer; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => {
      if (err.length < 20_000) err += d.toString();
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: `spawn error: ${e.message}`, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: err, timedOut });
    });
  });
}

function parseRate(rate?: string): number | undefined {
  if (!rate) return undefined;
  const [n, d] = rate.split("/").map(Number);
  if (!n || !d) return undefined;
  return Math.round((n / d) * 100) / 100;
}

/**
 * Probes an RTSP URL. With "auto", TCP is tried first and UDP only when the camera refuses TCP.
 * Over UDP, a stream whose SDP was negotiated but whose frames never arrived is reported as blocked.
 */
export async function probeStream(url: string, timeoutMs = 12_000, transport: RtspTransport = "tcp"): Promise<ProbeResult> {
  if (transport === "auto") {
    const tcp = await probeOnce(url, timeoutMs, "tcp");
    return !tcp.ok && tcp.kind === "transport" ? probeOnce(url, timeoutMs, "udp") : tcp;
  }
  return probeOnce(url, timeoutMs, transport);
}

async function probeOnce(url: string, timeoutMs: number, transport: "tcp" | "udp"): Promise<ProbeResult> {
  const args = ["-v", "error", "-rtsp_transport", transport, "-timeout", String(Math.max(timeoutMs - 2000, 3000) * 1000), "-print_format", "json", "-show_streams", url];
  const r = await run(FFPROBE, args, timeoutMs);
  if (r.stderr.startsWith("spawn error")) return { ok: false, kind: "unknown", message: "ffprobe não está instalado no servidor" };
  if (r.timedOut) return { ok: false, kind: transport === "udp" ? "udp_blocked" : "timeout", message: transport === "udp" ? UDP_BLOCKED_MESSAGE : "Tempo esgotado aguardando resposta da câmera" };
  if (r.code !== 0) {
    const classified = classifyFfmpegError(r.stderr);
    // After a successful UDP SETUP, "invalid data" means no RTP packet reached us.
    if (transport === "udp" && classified.kind === "unsupported") return { ok: false, kind: "udp_blocked", message: UDP_BLOCKED_MESSAGE };
    return { ok: false, ...classified };
  }
  try {
    const json = JSON.parse(r.stdout.toString()) as { streams?: Array<Record<string, unknown>> };
    const streams: ProbeStream[] = (json.streams ?? []).map((s) => ({
      type: s.codec_type === "video" ? "video" : s.codec_type === "audio" ? "audio" : "other",
      codec: String(s.codec_name ?? "desconhecido"),
      width: typeof s.width === "number" ? s.width : undefined,
      height: typeof s.height === "number" ? s.height : undefined,
      fps: parseRate(s.avg_frame_rate as string) ?? parseRate(s.r_frame_rate as string),
      sampleRate: s.sample_rate ? Number(s.sample_rate) : undefined,
    }));
    const video = streams.find((s) => s.type === "video");
    if (!video) return { ok: false, kind: "unsupported", message: "O stream não contém vídeo" };
    // Codec names come from the SDP, but dimensions require real frames.
    if (transport === "udp" && !video.width) return { ok: false, kind: "udp_blocked", message: UDP_BLOCKED_MESSAGE };
    return { ok: true, streams, video, audio: streams.find((s) => s.type === "audio"), transport };
  } catch {
    return { ok: false, kind: "unknown", message: "Resposta inválida do ffprobe" };
  }
}

export async function captureJpeg(url: string, timeoutMs = 15_000): Promise<Buffer> {
  // Always reads from the internal MediaMTX restream, which accepts TCP regardless of the camera transport.
  const args = ["-v", "error", "-rtsp_transport", "tcp", "-i", url, "-frames:v", "1", "-q:v", "3", "-f", "image2", "-c:v", "mjpeg", "pipe:1"];
  const r = await run(FFMPEG, args, timeoutMs);
  if (r.code !== 0 || r.stdout.length === 0) {
    const { message } = r.timedOut ? { message: "Tempo esgotado ao capturar imagem" } : classifyFfmpegError(r.stderr);
    throw new Error(message);
  }
  return r.stdout;
}

/**
 * Re-muxes a recorded MP4/fMP4 stream for browser playback: keeps the video untouched and transcodes the audio
 * track to AAC. Needed because several cameras record audio as raw PCM (e.g. pcm_s16be, pcm_alaw), which browsers
 * can't decode inside an MP4 container — the whole file fails to play, video included, even though the video
 * track itself (usually H.264) is fine on its own.
 * `input` is piped into ffmpeg's stdin; the caller is responsible for destroying the returned process on error
 * or when the client disconnects, to avoid leaking ffmpeg processes.
 */
export function remuxAudioForPlayback(input: Readable): ChildProcessWithoutNullStreams {
  const args = [
    "-v",
    "error",
    "-i",
    "pipe:0",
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
    "-movflags",
    "frag_keyframe+empty_moov+default_base_moof",
    "-f",
    "mp4",
    "pipe:1",
  ];
  const child = spawn(FFMPEG, args, { stdio: ["pipe", "pipe", "pipe"] });
  input.pipe(child.stdin);
  input.on("error", () => child.kill("SIGKILL"));
  return child;
}

export { run as runProcess };
