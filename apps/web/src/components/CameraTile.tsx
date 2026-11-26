import { useCallback, useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import {
  Camera as CameraIcon,
  Circle,
  GripVertical,
  Gamepad2,
  Maximize2,
  Minimize2,
  RotateCw,
  Star,
  Volume2,
  VolumeX,
  WifiOff,
  ZoomIn,
  ZoomOut,
  Loader2,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { api, downloadFile, errorMessage } from "../api/client";
import { keys } from "../api/queries";
import type { Camera } from "../api/types";
import { formatRelative } from "../lib/format";
import { useNow } from "../lib/hooks";
import { clampZoom, zoomAt, type ZoomState } from "../lib/grid";
import { LivePlayer, type LivePlayerHandle, type PlayerState } from "./player/LivePlayer";
import { PtzPanel } from "./PtzPanel";
import { useToast } from "./toast";
import { cx, StatusDot } from "./ui";

type Props = {
  camera: Camera;
  quality: "main" | "sub";
  highlighted?: boolean;
  onToggleHighlight?: () => void;
  dragHandle?: HTMLAttributes<HTMLButtonElement>;
  compact?: boolean;
  serverOffsetMs?: number;
  style?: CSSProperties;
  canRestart?: boolean;
  onRestart?: () => Promise<void>;
};

function Clock({ offset }: { offset: number }) {
  const now = useNow(1000, offset);
  return <span className="tabular">{new Date(now).toLocaleString("pt-BR")}</span>;
}

export function CameraTile({ camera, quality, highlighted, onToggleHighlight, dragHandle, compact, serverOffsetMs = 0, canRestart, onRestart }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<LivePlayerHandle>(null);
  const notify = useToast();
  const [player, setPlayer] = useState<{ state: PlayerState; detail?: string; transport?: string }>({ state: "idle" });
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState(0.8);
  const [zoom, setZoom] = useState<ZoomState>({ scale: 1, x: 0, y: 0 });
  const [fullscreen, setFullscreen] = useState(false);
  const [snapshotting, setSnapshotting] = useState(false);
  const [ptzOpen, setPtzOpen] = useState(false);
  const drag = useRef<{ x: number; y: number; zx: number; zy: number } | null>(null);

  const online = camera.enabled && camera.status === "online";
  const size = () => ({ w: containerRef.current?.clientWidth ?? 1, h: containerRef.current?.clientHeight ?? 1 });

  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const onState = useCallback((state: PlayerState, detail?: string, transport?: string) => setPlayer({ state, detail, transport }), []);

  const zoomBy = (factor: number) => {
    const { w, h } = size();
    setZoom((z) => zoomAt(z, factor, w / 2, h / 2, w, h));
  };

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && zoom.scale === 1 && e.deltaY > 0) return;
    const rect = containerRef.current!.getBoundingClientRect();
    const { w, h } = size();
    setZoom((z) => zoomAt(z, e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - rect.left, e.clientY - rect.top, w, h));
  };

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number } | null>(null);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch") {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.current.size === 2) {
        const [a, b] = [...pointers.current.values()];
        pinch.current = { distance: Math.hypot(a!.x - b!.x, a!.y - b!.y) };
        drag.current = null;
        return;
      }
    }
    if (zoom.scale === 1 || (e.target as HTMLElement).closest("button,input")) return;
    drag.current = { x: e.clientX, y: e.clientY, zx: zoom.x, zy: zoom.y };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const rect = containerRef.current!.getBoundingClientRect();
      const { w, h } = size();
      const factor = distance / pinch.current.distance;
      pinch.current = { distance };
      setZoom((z) => zoomAt(z, factor, (a!.x + b!.x) / 2 - rect.left, (a!.y + b!.y) / 2 - rect.top, w, h));
      return;
    }
    if (!drag.current) return;
    const { w, h } = size();
    const d = drag.current;
    setZoom((z) => clampZoom({ ...z, x: d.zx + e.clientX - d.x, y: d.zy + e.clientY - d.y }, w, h));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    drag.current = null;
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await containerRef.current?.requestFullscreen();
    } catch {
      notify("Tela cheia não é suportada neste dispositivo", "warning");
    }
  };

  const snapshot = async () => {
    setSnapshotting(true);
    try {
      await downloadFile(`/api/cameras/${camera.id}/snapshot`, `${camera.name}.jpg`);
    } catch (err) {
      // Fall back to the frame currently displayed (lower resolution in grid mode).
      const video = playerRef.current?.video;
      if (video && video.videoWidth) {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d")?.drawImage(video, 0, 0);
        const a = document.createElement("a");
        a.href = canvas.toDataURL("image/jpeg", 0.92);
        a.download = `${camera.name}_${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`;
        a.click();
      } else notify(errorMessage(err), "error");
    } finally {
      setSnapshotting(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") onToggleHighlight?.();
    else if (e.key === "+" || e.key === "=") zoomBy(1.25);
    else if (e.key === "-") zoomBy(1 / 1.25);
    else if (e.key === "0") setZoom({ scale: 1, x: 0, y: 0 });
    else if (e.key.toLowerCase() === "m" && camera.hasAudio) setMuted((m) => !m);
    else if (e.key.toLowerCase() === "s") void snapshot();
    else return;
    e.preventDefault();
  };

  const recording = camera.recording?.active;
  const manualActive = Boolean(camera.recording?.manualUntil && new Date(camera.recording.manualUntil) > new Date());
  const [recMenu, setRecMenu] = useState(false);
  const queryClient = useQueryClient();
  const toggleManual = async (minutes?: number) => {
    setRecMenu(false);
    try {
      await api.post(`/api/cameras/${camera.id}/recording/manual`, minutes ? { minutes } : { stop: true });
      notify(minutes ? `Gravação manual iniciada por ${minutes} min` : "Gravação manual encerrada", "success");
      await queryClient.invalidateQueries({ queryKey: keys.cameras });
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  };
  const statusText =
    !camera.enabled ? "Câmera desativada" : camera.status !== "online" ? camera.statusDetail ?? "Câmera offline" : player.state === "playing" ? null : player.state === "error" ? player.detail ?? "Erro no vídeo" : player.detail ?? "Conectando ao vídeo…";

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="group"
      aria-label={`Câmera ${camera.name}${camera.location ? `, ${camera.location}` : ""}, ${online ? "online" : "offline"}`}
      onKeyDown={onKeyDown}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => onToggleHighlight?.()}
      className={cx(
        "group relative isolate h-full w-full touch-pan-y overflow-hidden rounded-lg bg-black select-none",
        highlighted && "ring-2 ring-primary",
        zoom.scale > 1 && "touch-none cursor-grab active:cursor-grabbing",
        fullscreen && "rounded-none",
      )}
    >
      <div className="absolute inset-0 origin-top-left" style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` }}>
        <LivePlayer ref={playerRef} cameraId={camera.id} quality={fullscreen ? "main" : quality} online={online} muted={muted} volume={volume} onStateChange={onState} className="h-full w-full object-contain" />
      </div>

      {statusText && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-sm text-white/85">
          {camera.status !== "online" ? <WifiOff className="size-7 text-white/50" aria-hidden /> : player.state !== "error" && <Loader2 className="size-6 animate-spin text-white/60" aria-hidden />}
          <p className={cx("max-w-[90%]", compact && "text-xs")}>{statusText}</p>
          {camera.status !== "online" && camera.lastSeenAt && <p className="text-xs text-white/50">Última imagem {formatRelative(camera.lastSeenAt)}</p>}
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent p-2 text-white">
        <div className="min-w-0">
          <p className={cx("truncate font-semibold drop-shadow", compact ? "text-xs" : "text-sm")}>{camera.name}</p>
          {camera.location && !compact && <p className="truncate text-xs text-white/75">{camera.location}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-xs">
          {camera.motionActive && (
            <span className="rounded bg-amber-500/90 px-1.5 py-0.5 font-semibold text-black" title="Movimento detectado agora">
              MOVIMENTO
            </span>
          )}
          {recording && (
            <span className="flex items-center gap-1 rounded bg-red-600/90 px-1.5 py-0.5 font-semibold" title="Gravando">
              <Circle className="size-2 fill-current" aria-hidden />
              REC
            </span>
          )}
          {zoom.scale > 1 && <span className="rounded bg-black/60 px-1.5 py-0.5">{zoom.scale.toFixed(1)}×</span>}
          <span className="flex items-center gap-1 rounded bg-black/50 px-1.5 py-0.5" title={camera.statusDetail ?? undefined}>
            <StatusDot status={camera.enabled ? camera.status : "disabled"} className="size-2" />
            {online ? "ONLINE" : "OFFLINE"}
          </span>
        </div>
      </div>

      {ptzOpen && camera.hasPtz && camera.permissions.ptz && <PtzPanel camera={camera} onClose={() => setPtzOpen(false)} />}

      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-black/75 to-transparent p-2 text-white">
        <span className={cx("pointer-events-none min-w-0 shrink text-white/85 drop-shadow", compact ? "text-[10px]" : "text-xs")}>
          <Clock offset={serverOffsetMs} />
          {player.transport && !compact && <span className="ml-2 hidden uppercase text-white/50 sm:inline">{player.transport}</span>}
        </span>
        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
          {dragHandle && (
            <button type="button" aria-label={`Mover ${camera.name}`} title="Arrastar para reordenar" className="hidden size-8 cursor-grab items-center justify-center rounded hover:bg-white/15 sm:flex" {...dragHandle}>
              <GripVertical className="size-4" />
            </button>
          )}
          {camera.hasAudio && (
            <div className="flex items-center">
              <TileButton label={muted ? "Ativar áudio" : "Silenciar"} onClick={() => setMuted((m) => !m)}>
                {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
              </TileButton>
              {!muted && !compact && (
                <input type="range" min={0} max={1} step={0.05} value={volume} onChange={(e) => setVolume(Number(e.target.value))} aria-label="Volume" className="w-16 accent-white" />
              )}
            </div>
          )}
          {!compact && (
            <>
              <TileButton className="hidden sm:flex" label="Aproximar (zoom digital)" onClick={() => zoomBy(1.25)} disabled={zoom.scale >= 8}>
                <ZoomIn className="size-4" />
              </TileButton>
              <TileButton className="hidden sm:flex" label="Afastar" onClick={() => (zoom.scale <= 1.25 ? setZoom({ scale: 1, x: 0, y: 0 }) : zoomBy(1 / 1.25))} disabled={zoom.scale <= 1}>
                <ZoomOut className="size-4" />
              </TileButton>
            </>
          )}
          {camera.permissions.record && !compact && (
            <div className="relative">
              <TileButton label={manualActive ? "Parar gravação manual" : "Gravar manualmente"} onClick={() => (manualActive ? void toggleManual() : setRecMenu((v) => !v))} active={manualActive}>
                <Circle className={cx("size-4", manualActive && "fill-red-500 text-red-500")} />
              </TileButton>
              {recMenu && (
                <div role="menu" className="absolute right-0 bottom-9 z-10 flex flex-col rounded-lg border border-white/15 bg-black/90 p-1 text-xs">
                  {[5, 15, 30, 60].map((m) => (
                    <button key={m} role="menuitem" type="button" className="rounded px-3 py-1.5 text-left whitespace-nowrap hover:bg-white/15" onClick={() => void toggleManual(m)}>
                      Gravar {m} min
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {camera.hasPtz && camera.permissions.ptz && !compact && (
            <TileButton label={ptzOpen ? "Fechar controle PTZ" : "Controle PTZ"} onClick={() => setPtzOpen((v) => !v)} active={ptzOpen}>
              <Gamepad2 className="size-4" />
            </TileButton>
          )}
          <TileButton label="Capturar imagem" onClick={snapshot} disabled={!online || snapshotting}>
            {snapshotting ? <Loader2 className="size-4 animate-spin" /> : <CameraIcon className="size-4" />}
          </TileButton>
          {canRestart && onRestart && !compact && (
            <TileButton
              className="hidden sm:flex"
              label="Reiniciar stream"
              onClick={async () => {
                await onRestart();
                playerRef.current?.restart();
              }}
            >
              <RotateCw className="size-4" />
            </TileButton>
          )}
          {onToggleHighlight && (
            <TileButton label={highlighted ? "Remover destaque" : "Destacar câmera"} onClick={onToggleHighlight} active={highlighted}>
              <Star className={cx("size-4", highlighted && "fill-current")} />
            </TileButton>
          )}
          <TileButton label={fullscreen ? "Sair da tela cheia" : "Tela cheia"} onClick={toggleFullscreen}>
            {fullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </TileButton>
        </div>
      </div>
    </div>
  );
}

function TileButton({ label, children, onClick, disabled, active, className }: { label: string; children: React.ReactNode; onClick: () => void; disabled?: boolean; active?: boolean; className?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cx("flex size-8 items-center justify-center rounded hover:bg-white/15 disabled:opacity-40", active && "text-yellow-300", className)}
    >
      {children}
    </button>
  );
}
