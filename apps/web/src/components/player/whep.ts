export class StreamError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly fatal = false,
  ) {
    super(message);
  }
}

function waitIceGathering(pc: RTCPeerConnection, timeoutMs: number) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      pc.removeEventListener("icegatheringstatechange", check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => pc.iceGatheringState === "complete" && done();
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

export type WhepSession = { pc: RTCPeerConnection; close: () => void };

/** Minimal WHEP client (non-trickle): the offer carries every candidate, so no PATCH round-trips are needed. */
export async function startWhep(url: string, video: HTMLVideoElement, timeoutMs = 8000): Promise<WhepSession> {
  const pc = new RTCPeerConnection({ bundlePolicy: "max-bundle" });
  pc.addTransceiver("video", { direction: "recvonly" });
  pc.addTransceiver("audio", { direction: "recvonly" });
  const stream = new MediaStream();
  pc.ontrack = (e) => {
    stream.addTrack(e.track);
    if (video.srcObject !== stream) video.srcObject = stream;
  };

  let sessionUrl: string | null = null;
  const close = () => {
    // Frees server resources immediately instead of waiting for the ICE timeout.
    if (sessionUrl) void fetch(sessionUrl, { method: "DELETE", keepalive: true }).catch(() => undefined);
    sessionUrl = null;
    pc.close();
  };

  try {
    await pc.setLocalDescription(await pc.createOffer());
    await waitIceGathering(pc, 1500);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/sdp" },
      body: pc.localDescription!.sdp,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) throw new StreamError("Acesso ao vídeo negado", res.status, true);
    if (res.status === 404) throw new StreamError("Vídeo indisponível: a câmera ainda não enviou imagem ao servidor", 404);
    if (res.status === 400) {
      const text = await res.text();
      throw new StreamError(/codec/i.test(text) ? "Codec não suportado pelo WebRTC neste navegador" : "Falha ao negociar WebRTC", 400);
    }
    if (!res.ok) throw new StreamError(`Falha ao iniciar WebRTC (${res.status})`, res.status);
    const location = res.headers.get("Location");
    if (location) {
      const base = new URL(url, window.location.href);
      const resolved = new URL(location, base);
      // MediaMTX answers with a root-relative path; keep the gateway prefix and the auth token.
      if (!resolved.pathname.startsWith("/live/")) resolved.pathname = `/live${resolved.pathname}`;
      resolved.search = base.search;
      sessionUrl = resolved.toString();
    }
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    return { pc, close };
  } catch (err) {
    close();
    if (err instanceof StreamError) throw err;
    if ((err as Error).name === "TimeoutError") throw new StreamError("Tempo esgotado ao conectar via WebRTC");
    throw new StreamError((err as Error).message || "Falha no WebRTC");
  }
}

export function waitForPlayback(video: HTMLVideoElement, timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    if (video.readyState >= 3 && !video.paused) return resolve();
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("loadeddata", onPlaying);
    };
    const onPlaying = () => {
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new StreamError("O vídeo não começou a tocar a tempo"));
    }, timeoutMs);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("loadeddata", onPlaying);
    void video.play().catch(() => undefined);
  });
}
