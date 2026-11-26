import { env } from "../../config/env.js";
import { redactUrl } from "../../lib/net.js";

export type MtxPathConf = Record<string, unknown> & { name?: string };

export type MtxPath = {
  name: string;
  ready: boolean;
  readyTime: string | null;
  source: { type: string; id: string } | null;
  tracks: string[];
  bytesReceived: number;
  readers: { type: string; id: string }[];
};

export class MediaMtxError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const authHeader = `Basic ${Buffer.from(`${env.MEDIAMTX_INTERNAL_USER}:${env.MEDIAMTX_INTERNAL_PASSWORD}`).toString("base64")}`;

async function request<T>(base: string, method: string, path: string, body?: unknown, timeoutMs = 5000): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: authHeader, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((err: Error) => {
    throw new MediaMtxError(0, `Servidor de streaming indisponível: ${err.message}`);
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new MediaMtxError(res.status, redactUrl(`MediaMTX ${method} ${path} → ${res.status} ${text}`).slice(0, 300));
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const api = <T>(method: string, path: string, body?: unknown) => request<T>(env.MEDIAMTX_API_URL, method, path, body);

export const mediamtx = {
  async listConfigPaths(): Promise<MtxPathConf[]> {
    const r = await api<{ items: MtxPathConf[] }>("GET", "/v3/config/paths/list?itemsPerPage=10000");
    return r.items ?? [];
  },
  addPath: (name: string, conf: MtxPathConf) => api<void>("POST", `/v3/config/paths/add/${encodeURIComponent(name)}`, conf),
  replacePath: (name: string, conf: MtxPathConf) => api<void>("POST", `/v3/config/paths/replace/${encodeURIComponent(name)}`, conf),
  patchPath: (name: string, conf: MtxPathConf) => api<void>("PATCH", `/v3/config/paths/patch/${encodeURIComponent(name)}`, conf),
  deletePath: (name: string) => api<void>("DELETE", `/v3/config/paths/delete/${encodeURIComponent(name)}`),
  async listPaths(): Promise<MtxPath[]> {
    const r = await api<{ items: MtxPath[] }>("GET", "/v3/paths/list?itemsPerPage=10000");
    return r.items ?? [];
  },
  getPath: (name: string) => api<MtxPath>("GET", `/v3/paths/get/${encodeURIComponent(name)}`),
  kickRtspSession: (id: string) => api<void>("POST", `/v3/rtspsessions/kick/${id}`),
  async health(): Promise<boolean> {
    try {
      await api("GET", "/v3/info");
      return true;
    } catch {
      return false;
    }
  },

  playbackList(pathName: string, start?: Date, end?: Date) {
    const q = new URLSearchParams({ path: pathName });
    if (start) q.set("start", start.toISOString());
    if (end) q.set("end", end.toISOString());
    return request<{ start: string; duration: number; url: string }[]>(env.MEDIAMTX_PLAYBACK_URL, "GET", `/list?${q}`);
  },

  playbackUrl(pathName: string, start: Date, durationSeconds: number, format: "mp4" | "fmp4" = "mp4") {
    const q = new URLSearchParams({ path: pathName, start: start.toISOString(), duration: String(durationSeconds), format });
    return `${env.MEDIAMTX_PLAYBACK_URL}/get?${q}`;
  },

  authHeader,
};

export const pathNames = {
  main: (cameraId: string) => `cam-${cameraId}`,
  sub: (cameraId: string) => `cam-${cameraId}-sub`,
  transcoded: (cameraId: string) => `cam-${cameraId}-h264`,
  parse(name: string): { cameraId: string; variant: "main" | "sub" | "h264" } | null {
    const m = /^cam-([0-9a-f-]{36})(?:-(sub|h264))?$/.exec(name);
    if (!m) return null;
    return { cameraId: m[1]!, variant: (m[2] as "sub" | "h264" | undefined) ?? "main" };
  },
};
