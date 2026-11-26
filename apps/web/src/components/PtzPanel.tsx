import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowDownLeft, ArrowDownRight, ArrowLeft, ArrowRight, ArrowUp, ArrowUpLeft, ArrowUpRight, Minus, Plus, Save, Trash2, X } from "lucide-react";
import { api, errorMessage } from "../api/client";
import type { Camera } from "../api/types";
import { useToast } from "./toast";
import { cx } from "./ui";

type Preset = { id: string; name: string; token: string | null };
type Patrol = { id: string; name: string; presetIds: string[]; dwellSeconds: number; enabled: boolean };
type Vector = { x: number; y: number; zoom: number };

const PAD: { v: Vector; label: string; Icon: typeof ArrowUp }[] = [
  { v: { x: -1, y: 1, zoom: 0 }, label: "Cima e esquerda", Icon: ArrowUpLeft },
  { v: { x: 0, y: 1, zoom: 0 }, label: "Cima", Icon: ArrowUp },
  { v: { x: 1, y: 1, zoom: 0 }, label: "Cima e direita", Icon: ArrowUpRight },
  { v: { x: -1, y: 0, zoom: 0 }, label: "Esquerda", Icon: ArrowLeft },
  { v: { x: 0, y: 0, zoom: 0 }, label: "", Icon: X },
  { v: { x: 1, y: 0, zoom: 0 }, label: "Direita", Icon: ArrowRight },
  { v: { x: -1, y: -1, zoom: 0 }, label: "Baixo e esquerda", Icon: ArrowDownLeft },
  { v: { x: 0, y: -1, zoom: 0 }, label: "Baixo", Icon: ArrowDown },
  { v: { x: 1, y: -1, zoom: 0 }, label: "Baixo e direita", Icon: ArrowDownRight },
];

const KEY_VECTORS: Record<string, Vector> = {
  ArrowUp: { x: 0, y: 1, zoom: 0 },
  ArrowDown: { x: 0, y: -1, zoom: 0 },
  ArrowLeft: { x: -1, y: 0, zoom: 0 },
  ArrowRight: { x: 1, y: 0, zoom: 0 },
  PageUp: { x: 0, y: 0, zoom: 1 },
  PageDown: { x: 0, y: 0, zoom: -1 },
};

export function PtzPanel({ camera, onClose }: { camera: Camera; onClose: () => void }) {
  const notify = useToast();
  const [speed, setSpeed] = useState(0.5);
  const [presetName, setPresetName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const moving = useRef(false);
  const presets = useQuery({
    queryKey: ["ptz-presets", camera.id],
    queryFn: () => api.get<{ saved: Preset[]; device: { name: string; token: string }[]; deviceError: string | null }>(`/api/cameras/${camera.id}/ptz/presets`),
  });
  const patrols = useQuery({ queryKey: ["ptz-patrols", camera.id], queryFn: () => api.get<Patrol[]>(`/api/cameras/${camera.id}/ptz/patrols`) });
  const patrol = patrols.data?.[0];
  const [patrolDraft, setPatrolDraft] = useState<{ presetIds: string[]; dwellSeconds: number; enabled: boolean } | null>(null);

  useEffect(() => {
    if (patrols.data) setPatrolDraft({ presetIds: patrol?.presetIds ?? [], dwellSeconds: patrol?.dwellSeconds ?? 15, enabled: patrol?.enabled ?? false });
  }, [patrols.data, patrol]);

  const call = async (fn: () => Promise<unknown>) => {
    try {
      setError(null);
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const start = (v: Vector) => {
    if (v.x === 0 && v.y === 0 && v.zoom === 0) return;
    moving.current = true;
    void call(() => api.post(`/api/cameras/${camera.id}/ptz/move`, { ...v, speed }));
  };
  const stop = () => {
    if (!moving.current) return;
    moving.current = false;
    void call(() => api.post(`/api/cameras/${camera.id}/ptz/stop`));
  };

  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const holdProps = (v: Vector) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      start(v);
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onLostPointerCapture: stop,
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if ((e.key === " " || e.key === "Enter") && !e.repeat) {
        e.preventDefault();
        start(v);
      }
    },
    onKeyUp: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === " " || e.key === "Enter") stop();
    },
  });

  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const v = KEY_VECTORS[e.key];
    if (!v || (e.target as HTMLElement).tagName === "INPUT") return;
    e.preventDefault();
    if (e.type === "keydown" && !e.repeat) start(v);
    if (e.type === "keyup") stop();
  };

  const saved = presets.data?.saved ?? [];

  return (
    <div
      role="region"
      aria-label={`Controle PTZ de ${camera.name}. Use as setas para mover e Page Up/Page Down para zoom.`}
      tabIndex={-1}
      onKeyDown={onPanelKey}
      onKeyUp={onPanelKey}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="absolute top-12 right-2 bottom-12 z-20 flex w-64 flex-col gap-3 overflow-y-auto rounded-lg border border-white/15 bg-black/85 p-3 text-xs text-white shadow-xl backdrop-blur"
    >
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">PTZ</span>
        <button type="button" aria-label="Fechar controle PTZ" onClick={onClose} className="rounded p-1 hover:bg-white/15">
          <X className="size-4" />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1 self-center">
        {PAD.map(({ v, label, Icon }, i) =>
          label ? (
            <button key={i} type="button" aria-label={`Mover para ${label.toLowerCase()} (segure)`} className="flex size-11 touch-none items-center justify-center rounded-md bg-white/10 hover:bg-white/20 active:bg-primary" {...holdProps(v)}>
              <Icon className="size-5" />
            </button>
          ) : (
            <span key={i} className="size-11 rounded-full border border-white/20" aria-hidden />
          ),
        )}
      </div>

      <div className="flex items-center justify-center gap-2">
        <button type="button" aria-label="Afastar zoom (segure)" className="flex h-9 flex-1 touch-none items-center justify-center gap-1 rounded-md bg-white/10 hover:bg-white/20 active:bg-primary" {...holdProps({ x: 0, y: 0, zoom: -1 })}>
          <Minus className="size-4" /> Zoom
        </button>
        <button type="button" aria-label="Aproximar zoom (segure)" className="flex h-9 flex-1 touch-none items-center justify-center gap-1 rounded-md bg-white/10 hover:bg-white/20 active:bg-primary" {...holdProps({ x: 0, y: 0, zoom: 1 })}>
          <Plus className="size-4" /> Zoom
        </button>
      </div>

      <label className="flex flex-col gap-1">
        <span>Velocidade: {Math.round(speed * 100)}%</span>
        <input type="range" min={0.1} max={1} step={0.05} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="accent-white" />
      </label>

      {error && (
        <p role="alert" className="rounded bg-red-600/30 p-2 text-red-200">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-1.5 border-t border-white/15 pt-2">
        <span className="font-semibold">Presets</span>
        {presets.data?.deviceError && <p className="text-amber-300">Câmera: {presets.data.deviceError}</p>}
        {saved.length === 0 && <p className="text-white/60">Nenhum preset salvo.</p>}
        {saved.map((p) => (
          <div key={p.id} className="flex items-center gap-1">
            <button
              type="button"
              className="flex-1 truncate rounded px-2 py-1 text-left hover:bg-white/15"
              onClick={() => p.token && void call(() => api.post(`/api/cameras/${camera.id}/ptz/presets/goto`, { token: p.token, speed }))}
            >
              {p.name}
            </button>
            <button
              type="button"
              aria-label={`Excluir preset ${p.name}`}
              className="rounded p-1 hover:bg-white/15"
              onClick={() =>
                void call(async () => {
                  await api.delete(`/api/cameras/${camera.id}/ptz/presets/${p.id}`);
                  await presets.refetch();
                })
              }
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
        <form
          className="flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            void call(async () => {
              await api.post(`/api/cameras/${camera.id}/ptz/presets`, { name: presetName });
              setPresetName("");
              await presets.refetch();
              notify("Posição salva como preset", "success");
            });
          }}
        >
          <input value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="Nome da posição" aria-label="Nome do novo preset" maxLength={60} className="h-8 min-w-0 flex-1 rounded bg-white/10 px-2 text-white placeholder:text-white/50" />
          <button type="submit" aria-label="Salvar posição atual" disabled={!presetName.trim()} className="flex size-8 items-center justify-center rounded bg-white/15 hover:bg-white/25 disabled:opacity-40">
            <Save className="size-4" />
          </button>
        </form>
      </div>

      {patrolDraft && saved.length >= 2 && (
        <div className="flex flex-col gap-1.5 border-t border-white/15 pt-2">
          <span className="font-semibold">Patrulha automática</span>
          {saved.map((p) => (
            <label key={p.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={patrolDraft.presetIds.includes(p.id)}
                onChange={(e) => setPatrolDraft({ ...patrolDraft, presetIds: e.target.checked ? [...patrolDraft.presetIds, p.id] : patrolDraft.presetIds.filter((x) => x !== p.id) })}
              />
              {p.name}
            </label>
          ))}
          <label className="flex items-center justify-between gap-2">
            Parada em cada ponto (s)
            <input type="number" min={3} max={3600} value={patrolDraft.dwellSeconds} onChange={(e) => setPatrolDraft({ ...patrolDraft, dwellSeconds: Number(e.target.value) })} className="h-7 w-16 rounded bg-white/10 px-1 text-white" />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={patrolDraft.enabled} onChange={(e) => setPatrolDraft({ ...patrolDraft, enabled: e.target.checked })} />
            Patrulha ativa (pausa 60 s ao usar o joystick)
          </label>
          <button
            type="button"
            disabled={patrolDraft.presetIds.length < 2}
            className={cx("h-8 rounded bg-white/15 hover:bg-white/25 disabled:opacity-40")}
            onClick={() =>
              void call(async () => {
                await api.put(`/api/cameras/${camera.id}/ptz/patrols`, { name: "Patrulha", ...patrolDraft });
                await patrols.refetch();
                notify(patrolDraft.enabled ? "Patrulha ativada" : "Patrulha salva", "success");
              })
            }
          >
            Salvar patrulha
          </button>
        </div>
      )}
    </div>
  );
}
