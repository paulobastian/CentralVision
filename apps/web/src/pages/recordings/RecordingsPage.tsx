import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Camera as CameraIcon, Download, FastForward, Film, Lock, Play, Rewind, Trash2, Unlock } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { useCameras } from "../../api/queries";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/toast";
import { Badge, Button, Card, cx, Dialog, EmptyState, ErrorBox, Field, IconButton, Input, PageHeader, Select, Spinner } from "../../components/ui";
import { toDateInput, toDateTimeInput, startOfLocalDay } from "../../lib/datetime";
import { formatBytes, formatDateTime, formatDuration } from "../../lib/format";
import { StorageCard } from "./StorageCard";
import { Timeline, type TimelineEvent, type TimelineSpan } from "./Timeline";

const CHUNK_SECONDS = 60 * 60;
const SPEEDS = [0.5, 1, 2, 4, 8];

type Segment = { id: number; cameraId: string; cameraName: string; startAt: string; endAt: string; durationMs: number; sizeBytes: number; hasMotion: boolean; protected: boolean };

type RangeAction = "export" | "protect" | "unprotect" | "delete";

export function RecordingsPage() {
  const { hasRole } = useAuth();
  const cameras = useCameras();
  const queryClient = useQueryClient();
  const notify = useToast();
  const playable = useMemo(() => (cameras.data ?? []).filter((c) => c.permissions.playback), [cameras.data]);
  const [cameraId, setCameraId] = useState("");
  const [day, setDay] = useState(() => toDateInput(new Date()));
  const [windowHours, setWindowHours] = useState(24);
  const dayStart = useMemo(() => startOfLocalDay(day), [day]);
  const [windowStart, setWindowStart] = useState(dayStart);
  const [chunkStart, setChunkStart] = useState<Date | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [cursor, setCursor] = useState<Date | null>(null);
  const [speed, setSpeed] = useState(1);
  const [loadingVideo, setLoadingVideo] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [action, setAction] = useState<RangeAction | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const seekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [params, setParams] = useSearchParams();
  const pendingJump = useRef<Date | null>(null);

  // Deep link from events/notifications: /gravacoes?camera=<id>&t=<ISO>
  useEffect(() => {
    const cam = params.get("camera");
    const t = params.get("t");
    if (!cam || !t || Number.isNaN(Date.parse(t))) return;
    const at = new Date(new Date(t).getTime() - 10_000);
    setCameraId(cam);
    setDay(toDateInput(at));
    pendingJump.current = at;
    setParams({}, { replace: true });
  }, [params, setParams]);

  // Keyboard navigation moves the cursor immediately but only opens the recording once the user stops.
  const seek = (t: Date) => {
    setCursor(t);
    clearTimeout(seekTimer.current);
    seekTimer.current = setTimeout(() => void play(t), 450);
  };

  useEffect(() => {
    if (!cameraId && playable[0] && !params.get("camera")) setCameraId(playable[0].id);
  }, [playable, cameraId, params]);

  useEffect(() => {
    if (!pendingJump.current || !cameraId) return;
    const at = pendingJump.current;
    pendingJump.current = null;
    const t = setTimeout(() => void play(at), 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraId, day]);

  useEffect(() => {
    setWindowStart(windowHours >= 24 ? dayStart : new Date(Math.max(dayStart.getTime(), (cursor?.getTime() ?? dayStart.getTime()) - (windowHours * 3600_000) / 2)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayStart, windowHours]);

  const dayEnd = new Date(dayStart.getTime() + 24 * 3600_000);
  const timeline = useQuery({
    queryKey: ["timeline", cameraId, day],
    queryFn: () => api.get<{ spans: TimelineSpan[]; protectedSpans: TimelineSpan[]; events: TimelineEvent[] }>("/api/recordings/timeline", { cameraId, from: dayStart.toISOString(), to: dayEnd.toISOString() }),
    enabled: Boolean(cameraId),
    refetchInterval: 30_000,
  });
  const segments = useQuery({
    queryKey: ["segments", cameraId, day],
    queryFn: () => api.get<{ total: number; totalBytes: number; items: Segment[] }>("/api/recordings", { cameraId, from: dayStart.toISOString(), to: dayEnd.toISOString(), limit: 500 }),
    enabled: Boolean(cameraId),
  });

  const play = async (at: Date) => {
    setLoadingVideo(true);
    setVideoError(null);
    try {
      const res = await api.post<{ url: string; start: string }>("/api/recordings/playback-url", { cameraId, start: at.toISOString(), durationSeconds: CHUNK_SECONDS });
      const start = new Date(res.start);
      setChunkStart(start);
      setCursor(start);
      setVideoUrl(res.url);
    } catch (err) {
      setVideoError(errorMessage(err));
      setVideoUrl(null);
    } finally {
      setLoadingVideo(false);
    }
  };

  useEffect(() => {
    setVideoUrl(null);
    setChunkStart(null);
    setCursor(null);
    setVideoError(null);
  }, [cameraId, day]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed, videoUrl]);

  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (v && chunkStart) setCursor(new Date(chunkStart.getTime() + v.currentTime * 1000));
  };

  const jump = (seconds: number) => {
    const base = cursor ?? chunkStart;
    if (base) void play(new Date(base.getTime() + seconds * 1000));
  };

  const snapshot = () => {
    const v = videoRef.current;
    if (!v?.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d")?.drawImage(v, 0, 0);
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/jpeg", 0.92);
    a.download = `gravacao_${(cursor ?? new Date()).toISOString().replace(/[:.]/g, "-")}.jpg`;
    a.click();
  };

  const camera = playable.find((c) => c.id === cameraId);

  if (cameras.isLoading) return <Spinner />;
  if (!playable.length)
    return (
      <div className="mx-auto max-w-7xl">
        <PageHeader title="Gravações" />
        <EmptyState icon={<Film className="size-10" />} title="Nenhuma câmera com acesso a gravações" description="Peça ao administrador permissão de gravações para suas câmeras." />
      </div>
    );

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-5">
      <PageHeader
        title="Gravações"
        description="Pesquise por câmera, data e horário; reproduza, exporte em MP4 e proteja trechos importantes"
        actions={
          <>
            <Button icon={<Download className="size-4" />} onClick={() => setAction("export")}>
              Exportar MP4
            </Button>
            {hasRole("admin", "operator") && (
              <Button icon={<Lock className="size-4" />} onClick={() => setAction("protect")}>
                Proteger trecho
              </Button>
            )}
            {hasRole("admin") && (
              <Button variant="ghost" icon={<Trash2 className="size-4 text-danger" />} onClick={() => setAction("delete")}>
                Excluir trecho
              </Button>
            )}
          </>
        }
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_180px_auto_160px]">
        <Field label="Câmera">
          {(id) => (
            <Select id={id} value={cameraId} onChange={(e) => setCameraId(e.target.value)}>
              {playable.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.location ? ` — ${c.location}` : ""}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Data">{(id) => <Input id={id} type="date" value={day} max={toDateInput(new Date())} onChange={(e) => e.target.value && setDay(e.target.value)} />}</Field>
        <div className="flex items-end gap-1">
          <Button onClick={() => setDay(toDateInput(new Date()))}>Hoje</Button>
          <Button onClick={() => setDay(toDateInput(new Date(Date.now() - 86400_000)))}>Ontem</Button>
        </div>
        <Field label="Zoom da linha do tempo">
          {(id) => (
            <Select id={id} value={windowHours} onChange={(e) => setWindowHours(Number(e.target.value))}>
              <option value={24}>24 horas</option>
              <option value={6}>6 horas</option>
              <option value={2}>2 horas</option>
              <option value={1}>1 hora</option>
            </Select>
          )}
        </Field>
      </div>

      <Card>
        {timeline.error ? (
          <ErrorBox message={errorMessage(timeline.error)} />
        ) : (
          <Timeline
            dayStart={dayStart}
            windowHours={windowHours}
            windowStart={windowStart}
            spans={timeline.data?.spans ?? []}
            protectedSpans={timeline.data?.protectedSpans ?? []}
            events={timeline.data?.events ?? []}
            cursor={cursor}
            onSeek={seek}
            onWindowChange={setWindowStart}
          />
        )}
        {windowHours < 24 && (
          <div className="mt-2 flex justify-between">
            <Button size="sm" variant="ghost" disabled={windowStart <= dayStart} onClick={() => setWindowStart(new Date(Math.max(dayStart.getTime(), windowStart.getTime() - windowHours * 3600_000)))}>
              ← Anterior
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={windowStart.getTime() + windowHours * 3600_000 >= dayEnd.getTime()}
              onClick={() => setWindowStart(new Date(Math.min(dayEnd.getTime() - windowHours * 3600_000, windowStart.getTime() + windowHours * 3600_000)))}
            >
              Próxima →
            </Button>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-3">
          <div className="relative aspect-video overflow-hidden rounded-xl bg-black">
            {videoUrl ? (
              <video
                ref={videoRef}
                key={videoUrl}
                src={videoUrl}
                controls
                autoPlay
                playsInline
                className="h-full w-full"
                onTimeUpdate={onTimeUpdate}
                // The playback server stops at the first gap; continue from where playback ended.
                onEnded={() => cursor && void play(new Date(cursor.getTime() + 1000))}
                onError={async () => {
                  const res = await fetch(videoUrl).catch(() => null);
                  const body = res && !res.ok ? ((await res.json().catch(() => null)) as { error?: { message?: string } } | null) : null;
                  setVideoError(
                    body?.error?.message ?? "Não foi possível reproduzir este trecho. Se a câmera grava em H.265, baixe o MP4 e abra em um player compatível (ex.: VLC).",
                  );
                }}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-white/75">
                {loadingVideo ? <Spinner label="Abrindo gravação…" /> : <Play className="size-10 text-white/40" aria-hidden />}
                {!loadingVideo && <p>Clique na linha do tempo (ou use as setas e Enter) para reproduzir.</p>}
              </div>
            )}
            {cursor && (
              <div className="tabular pointer-events-none absolute top-2 left-2 rounded bg-black/60 px-2 py-1 text-sm text-white">
                {camera?.name} · {cursor.toLocaleString("pt-BR")}
              </div>
            )}
          </div>
          {videoError && <ErrorBox message={videoError} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" icon={<Rewind className="size-4" />} disabled={!videoUrl} onClick={() => jump(-30)}>
              30s
            </Button>
            <Button size="sm" icon={<FastForward className="size-4" />} disabled={!videoUrl} onClick={() => jump(30)}>
              30s
            </Button>
            <div role="group" aria-label="Velocidade de reprodução" className="flex rounded-lg border border-border bg-surface p-0.5">
              {SPEEDS.map((s) => (
                <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className={cx("h-7 rounded-md px-2 text-xs font-medium", speed === s ? "bg-primary text-primary-fg" : "text-muted hover:bg-surface-2")}>
                  {s}×
                </button>
              ))}
            </div>
            <Button size="sm" icon={<CameraIcon className="size-4" />} disabled={!videoUrl} onClick={snapshot}>
              Capturar quadro
            </Button>
          </div>
        </div>

        <Card title="Trechos do dia" actions={segments.data && <span className="text-xs text-muted">{formatBytes(segments.data.totalBytes)}</span>}>
          {segments.isLoading ? (
            <Spinner />
          ) : !segments.data?.items.length ? (
            <p className="text-sm text-muted">Nenhuma gravação nesta data.</p>
          ) : (
            <ul className="-mx-2 max-h-[420px] divide-y divide-border overflow-y-auto">
              {segments.data.items.map((s) => (
                <li key={s.id} className="flex items-center gap-2 px-2 py-1.5 text-sm">
                  <button type="button" className="tabular flex-1 text-left hover:text-primary" onClick={() => void play(new Date(s.startAt))} aria-label={`Reproduzir a partir de ${formatDateTime(s.startAt)}`}>
                    {new Date(s.startAt).toLocaleTimeString("pt-BR")}
                    <span className="ml-2 text-xs text-muted">
                      {formatDuration(s.durationMs)} · {formatBytes(s.sizeBytes)}
                    </span>
                  </button>
                  {s.hasMotion && <Badge tone="warning">Movimento</Badge>}
                  {s.protected && (
                    <span title="Protegido contra exclusão">
                      <Lock className="size-3.5 text-primary" aria-label="Protegido" />
                    </span>
                  )}
                  <IconButton
                    label="Baixar trecho em MP4"
                    className="size-7"
                    onClick={async () => {
                      try {
                        const res = await api.post<{ url: string }>("/api/recordings/playback-url", { cameraId, start: s.startAt, durationSeconds: Math.max(1, Math.ceil(s.durationMs / 1000)), download: true });
                        window.location.assign(res.url);
                      } catch (err) {
                        notify(errorMessage(err), "error");
                      }
                    }}
                  >
                    <Download className="size-3.5" />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {hasRole("admin") && <StorageCard />}

      <RangeDialog
        action={action}
        cameraId={cameraId}
        cameraName={camera?.name ?? ""}
        defaultFrom={cursor ?? new Date(Date.now() - 10 * 60_000)}
        onClose={() => setAction(null)}
        onDone={() => {
          void queryClient.invalidateQueries({ queryKey: ["timeline"] });
          void queryClient.invalidateQueries({ queryKey: ["segments"] });
        }}
      />
    </div>
  );
}

function RangeDialog({ action, cameraId, cameraName, defaultFrom, onClose, onDone }: { action: RangeAction | null; cameraId: string; cameraName: string; defaultFrom: Date; onClose: () => void; onDone: () => void }) {
  const notify = useToast();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!action) return;
    setFrom(toDateTimeInput(defaultFrom));
    setTo(toDateTimeInput(new Date(defaultFrom.getTime() + 5 * 60_000)));
    setConfirm("");
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action]);

  const titles: Record<RangeAction, string> = { export: "Exportar trecho em MP4", protect: "Proteger trecho contra exclusão", unprotect: "Remover proteção", delete: "Excluir gravações" };
  const fromDate = new Date(from);
  const toDate = new Date(to);
  const seconds = Math.round((toDate.getTime() - fromDate.getTime()) / 1000);
  const invalid = !from || !to || seconds <= 0;

  const run = async (kind: RangeAction) => {
    setBusy(true);
    setError(null);
    try {
      if (kind === "export") {
        if (seconds > 4 * 3600) throw new Error("Exporte no máximo 4 horas por arquivo");
        const res = await api.post<{ url: string }>("/api/recordings/playback-url", { cameraId, start: fromDate.toISOString(), durationSeconds: seconds, download: true });
        window.location.assign(res.url);
        notify("Download iniciado", "success");
      } else if (kind === "protect" || kind === "unprotect") {
        const res = await api.post<{ segments: number }>("/api/recordings/protect", { cameraId, from: fromDate.toISOString(), to: toDate.toISOString(), protected: kind === "protect" });
        notify(res.segments ? `${res.segments} segmentos ${kind === "protect" ? "protegidos" : "desprotegidos"}` : "Nenhuma gravação neste intervalo", res.segments ? "success" : "warning");
      } else {
        const res = await api.post<{ deleted: number; keptProtected: number; bytesFreed: number }>("/api/recordings/delete", { cameraId, from: fromDate.toISOString(), to: toDate.toISOString(), confirm });
        notify(`${res.deleted} segmentos excluídos (${formatBytes(res.bytesFreed)} liberados)${res.keptProtected ? `; ${res.keptProtected} protegidos foram mantidos` : ""}`, "success");
      }
      onDone();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={Boolean(action)}
      onClose={onClose}
      title={action ? titles[action] : ""}
      size="sm"
      footer={
        action && (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
            {action === "protect" && (
              <Button icon={<Unlock className="size-4" />} onClick={() => void run("unprotect")} loading={busy} disabled={invalid}>
                Remover proteção
              </Button>
            )}
            <Button variant={action === "delete" ? "danger" : "primary"} onClick={() => void run(action)} loading={busy} disabled={invalid || (action === "delete" && confirm !== "EXCLUIR")}>
              {action === "export" ? "Baixar MP4" : action === "delete" ? "Excluir" : "Proteger"}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <p className="text-muted">Câmera: {cameraName}</p>
        {error && <ErrorBox message={error} />}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Início">{(id) => <Input id={id} type="datetime-local" step={1} value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="Fim">{(id) => <Input id={id} type="datetime-local" step={1} value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
        </div>
        {!invalid && <p className="text-xs text-muted">Duração: {formatDuration(seconds * 1000)}</p>}
        {action === "delete" && (
          <>
            <p className="rounded-lg bg-danger-soft p-3 text-danger">A exclusão é definitiva. Trechos protegidos não são excluídos.</p>
            <Field label='Digite "EXCLUIR" para confirmar'>{(id) => <Input id={id} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />}</Field>
          </>
        )}
      </div>
    </Dialog>
  );
}

