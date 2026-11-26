import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type Hls from "hls.js";
import { api, errorMessage } from "../../api/client";
import type { StreamToken } from "../../api/types";
import { startWhep, StreamError, waitForPlayback, type WhepSession } from "./whep";

export type PlayerState = "idle" | "connecting" | "playing" | "reconnecting" | "offline" | "error";

type Props = {
  cameraId: string;
  quality: "main" | "sub";
  online: boolean;
  muted: boolean;
  volume: number;
  onStateChange?: (state: PlayerState, detail?: string, transport?: "webrtc" | "hls") => void;
  className?: string;
};

export type LivePlayerHandle = { video: HTMLVideoElement | null; restart: () => void };

const STALL_TIMEOUT_MS = 12_000;

export const LivePlayer = forwardRef<LivePlayerHandle, Props>(function LivePlayer({ cameraId, quality, online, muted, volume, onStateChange, className }, ref) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [nonce, setNonce] = useState(0);
  const stateCb = useRef(onStateChange);
  stateCb.current = onStateChange;

  useImperativeHandle(ref, () => ({ video: videoRef.current, restart: () => setNonce((n) => n + 1) }), []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = muted;
    video.volume = volume;
  }, [muted, volume]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const video: HTMLVideoElement = el;
    const emit = (s: PlayerState, detail?: string, transport?: "webrtc" | "hls") => stateCb.current?.(s, detail, transport);
    if (!online) {
      emit("offline");
      return;
    }

    let disposed = false;
    let attempt = 0;
    let preferHls = false;
    let whep: WhepSession | null = null;
    let hls: Hls | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let tokenTimer: ReturnType<typeof setInterval> | undefined;
    let stallTimer: ReturnType<typeof setInterval> | undefined;
    let disconnectTimer: ReturnType<typeof setTimeout> | undefined;

    const teardown = () => {
      clearInterval(tokenTimer);
      clearInterval(stallTimer);
      clearTimeout(disconnectTimer);
      whep?.close();
      whep = null;
      hls?.destroy();
      hls = null;
      video.srcObject = null;
      video.removeAttribute("src");
    };

    const retry = (detail?: string) => {
      if (disposed) return;
      teardown();
      attempt++;
      const delay = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
      emit("reconnecting", detail);
      retryTimer = setTimeout(connect, delay);
    };

    const watchStalls = () => {
      let lastTime = -1;
      let lastProgressAt = Date.now();
      stallTimer = setInterval(() => {
        if (video.currentTime !== lastTime) {
          lastTime = video.currentTime;
          lastProgressAt = Date.now();
        } else if (Date.now() - lastProgressAt > STALL_TIMEOUT_MS) {
          retry("Vídeo travado — reconectando");
        }
      }, 3000);
    };

    const playHls = async (info: StreamToken) => {
      const { default: HlsLib } = await import("hls.js");
      const token = { current: info.token };
      if (HlsLib.isSupported()) {
        hls = new HlsLib({
          lowLatencyMode: true,
          liveSyncDurationCount: 2,
          backBufferLength: 10,
          manifestLoadingMaxRetry: 2,
          xhrSetup: (xhr, url) => {
            const u = new URL(url, window.location.href);
            u.searchParams.set("token", token.current);
            xhr.open("GET", u.toString(), true);
          },
        });
        hls.on(HlsLib.Events.ERROR, (_e, data) => {
          if (data.fatal) retry(data.response?.code === 401 ? "Acesso ao vídeo negado" : "Falha na reprodução HLS");
        });
        hls.loadSource(info.hls[quality]);
        hls.attachMedia(video);
        tokenTimer = setInterval(async () => {
          try {
            token.current = (await api.post<StreamToken>(`/api/cameras/${cameraId}/stream-token`)).token;
          } catch {
            /* next interval retries */
          }
        }, Math.max(30, info.expiresIn - 60) * 1000);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = `${info.hls[quality]}?token=${encodeURIComponent(info.token)}`;
      } else {
        throw new StreamError("Este navegador não suporta WebRTC nem HLS", undefined, true);
      }
      await waitForPlayback(video, 15_000);
    };

    async function connect() {
      if (disposed) return;
      emit(attempt ? "reconnecting" : "connecting");
      try {
        const info = await api.post<StreamToken>(`/api/cameras/${cameraId}/stream-token`);
        if (disposed) return;
        let transport: "webrtc" | "hls" = "hls";
        if (!preferHls && "RTCPeerConnection" in window) {
          try {
            whep = await startWhep(`${info.whep[quality]}?token=${encodeURIComponent(info.token)}`, video);
            await waitForPlayback(video, 8000);
            transport = "webrtc";
            const pc = whep.pc;
            pc.addEventListener("connectionstatechange", () => {
              if (pc.connectionState === "failed" || pc.connectionState === "closed") retry("Conexão WebRTC perdida");
              if (pc.connectionState === "disconnected") {
                disconnectTimer = setTimeout(() => pc.connectionState !== "connected" && retry("Conexão WebRTC instável"), 5000);
              }
            });
          } catch (err) {
            whep?.close();
            whep = null;
            if (err instanceof StreamError && err.fatal) throw err;
            // WebRTC blocked (firewall/NAT/codec): use HLS from now on for this tile.
            if (!(err instanceof StreamError && err.status === 404)) preferHls = true;
            else throw err;
          }
        }
        if (transport === "hls") await playHls(info);
        if (disposed) return;
        attempt = 0;
        watchStalls();
        emit("playing", undefined, transport);
      } catch (err) {
        if (disposed) return;
        if (err instanceof StreamError && err.fatal) {
          teardown();
          emit("error", err.message);
          return;
        }
        retry(errorMessage(err));
      }
    }

    void connect();
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      teardown();
    };
  }, [cameraId, quality, online, nonce]);

  return <video ref={videoRef} className={className} playsInline autoPlay muted={muted} disablePictureInPicture aria-hidden />;
});
