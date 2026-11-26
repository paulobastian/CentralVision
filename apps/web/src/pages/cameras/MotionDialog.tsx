import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Trash2, Undo2 } from "lucide-react";
import { api, errorMessage, request } from "../../api/client";
import type { Camera } from "../../api/types";
import { useToast } from "../../components/toast";
import { Badge, Button, cx, Dialog, ErrorBox, Field, IconButton, Input, Select, Spinner, Switch } from "../../components/ui";

type Zone = { id: string; kind: "include" | "exclude"; points: [number, number][] };
type MotionSettings = { enabled: boolean; source: "server" | "onvif"; sensitivity: number; minAreaPercent: number; cooldownSeconds: number; notify: boolean; zones: Zone[] };
type MotionStatus = { running: boolean; active: boolean; score: number; error: string | null };

function useSnapshot(cameraId: string | undefined, enabled: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!cameraId || !enabled) return;
    let revoked: string | null = null;
    setError(null);
    request<Response>(`/api/cameras/${cameraId}/snapshot`, { raw: true })
      .then((r) => r.blob())
      .then((b) => {
        revoked = URL.createObjectURL(b);
        setUrl(revoked);
      })
      .catch((err) => setError(errorMessage(err)));
    return () => {
      if (revoked) URL.revokeObjectURL(revoked);
      setUrl(null);
    };
  }, [cameraId, enabled]);
  return { url, error };
}

export function MotionDialog({ camera, onClose }: { camera: Camera | null; onClose: () => void }) {
  const notify = useToast();
  const [form, setForm] = useState<MotionSettings | null>(null);
  const [drawing, setDrawing] = useState<{ kind: Zone["kind"]; points: [number, number][] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);

  const settings = useQuery({ queryKey: ["motion", camera?.id], queryFn: () => api.get<MotionSettings>(`/api/cameras/${camera!.id}/motion`), enabled: Boolean(camera) });
  const status = useQuery({ queryKey: ["motion-status", camera?.id], queryFn: () => api.get<MotionStatus>(`/api/cameras/${camera!.id}/motion/status`), enabled: Boolean(camera), refetchInterval: 1000 });
  const snapshot = useSnapshot(camera?.id, Boolean(camera) && camera?.status === "online");

  useEffect(() => {
    if (settings.data) setForm({ ...settings.data });
    setDrawing(null);
    setError(null);
  }, [settings.data, camera]);

  const addPoint = (e: MouseEvent<SVGSVGElement>) => {
    if (!drawing) return;
    const rect = svgRef.current!.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    setDrawing({ ...drawing, points: [...drawing.points, [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]] });
  };

  const finishZone = () => {
    if (!drawing || !form || drawing.points.length < 3) return;
    setForm({ ...form, zones: [...form.zones, { id: crypto.randomUUID().slice(0, 8), kind: drawing.kind, points: drawing.points }] });
    setDrawing(null);
  };

  const save = async () => {
    if (!form || !camera) return;
    setSaving(true);
    setError(null);
    try {
      await api.put(`/api/cameras/${camera.id}/motion`, form);
      notify("Detecção de movimento salva. Aplicada em até 10 segundos.", "success");
      await settings.refetch();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const poly = (points: [number, number][]) => points.map(([x, y]) => `${x * 160},${y * 90}`).join(" ");
  const s = status.data;

  return (
    <Dialog
      open={Boolean(camera)}
      onClose={onClose}
      title={`Detecção de movimento — ${camera?.name ?? ""}`}
      size="xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={save} loading={saving} disabled={!form || Boolean(drawing)}>
            Salvar
          </Button>
        </>
      }
    >
      {!form ? (
        <Spinner />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
          <div className="flex flex-col gap-3">
            {error && <ErrorBox message={error} />}
            <div className="relative aspect-video overflow-hidden rounded-lg bg-black">
              {snapshot.url ? <img src={snapshot.url} alt={`Imagem atual da câmera ${camera?.name}`} className="absolute inset-0 h-full w-full object-cover" /> : (
                <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-white/60">{snapshot.error ?? (camera?.status === "online" ? "Carregando imagem…" : "Câmera offline — desenhe as zonas mesmo assim")}</p>
              )}
              <svg
                ref={svgRef}
                viewBox="0 0 160 90"
                preserveAspectRatio="none"
                className={cx("absolute inset-0 h-full w-full", drawing && "cursor-crosshair")}
                onClick={addPoint}
                role="img"
                aria-label="Zonas de detecção sobre a imagem da câmera"
              >
                {form.zones.map((z) => (
                  <polygon key={z.id} points={poly(z.points)} className={z.kind === "include" ? "fill-green-500/25 stroke-green-400" : "fill-red-500/35 stroke-red-400"} strokeWidth={0.6} />
                ))}
                {drawing && drawing.points.length > 0 && (
                  <>
                    <polyline points={poly(drawing.points)} className={drawing.kind === "include" ? "fill-green-500/20 stroke-green-300" : "fill-red-500/30 stroke-red-300"} strokeWidth={0.6} strokeDasharray="2 1" />
                    {drawing.points.map(([x, y], i) => (
                      <circle key={i} cx={x * 160} cy={y * 90} r={1.2} className="fill-white" />
                    ))}
                  </>
                )}
              </svg>
            </div>

            {drawing ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg bg-primary-soft p-2 text-sm text-primary">
                <span className="flex-1">Clique na imagem para marcar os pontos ({drawing.points.length}). Mínimo de 3.</span>
                <IconButton label="Desfazer último ponto" onClick={() => setDrawing({ ...drawing, points: drawing.points.slice(0, -1) })} disabled={!drawing.points.length}>
                  <Undo2 className="size-4" />
                </IconButton>
                <Button size="sm" variant="ghost" onClick={() => setDrawing(null)}>
                  Cancelar
                </Button>
                <Button size="sm" variant="primary" icon={<Check className="size-4" />} onClick={finishZone} disabled={drawing.points.length < 3}>
                  Concluir zona
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setDrawing({ kind: "include", points: [] })}>
                  + Área de detecção
                </Button>
                <Button size="sm" onClick={() => setDrawing({ kind: "exclude", points: [] })}>
                  + Área excluída
                </Button>
              </div>
            )}

            <ul className="flex flex-col gap-1 text-sm">
              {form.zones.length === 0 && <li className="text-muted">Sem zonas: a imagem inteira é analisada.</li>}
              {form.zones.map((z, i) => (
                <li key={z.id} className="flex items-center gap-2">
                  <Badge tone={z.kind === "include" ? "success" : "danger"}>{z.kind === "include" ? "Detectar" : "Ignorar"}</Badge>
                  <span className="flex-1">
                    Zona {i + 1} ({z.points.length} pontos)
                  </span>
                  <IconButton label={`Remover zona ${i + 1}`} onClick={() => setForm({ ...form, zones: form.zones.filter((x) => x.id !== z.id) })}>
                    <Trash2 className="size-4 text-danger" />
                  </IconButton>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-4">
            <Switch checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="Detecção ativa" />
            <Field label="Origem da detecção">
              {(id) => (
                <Select id={id} value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value as MotionSettings["source"] })}>
                  <option value="server">Servidor (análise de imagem)</option>
                  <option value="onvif">Câmera (eventos ONVIF)</option>
                </Select>
              )}
            </Field>
            {form.source === "server" && (
              <>
                <Field label={`Sensibilidade: ${form.sensitivity}`} hint="Maior = detecta mudanças menores (e mais ruído)">
                  {(id, hint) => <input id={id} aria-describedby={hint} type="range" min={1} max={100} value={form.sensitivity} onChange={(e) => setForm({ ...form, sensitivity: Number(e.target.value) })} className="accent-[var(--primary)]" />}
                </Field>
                <Field label="Área mínima alterada (%)" hint="Percentual da área analisada que precisa mudar">
                  {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={0.1} max={50} step={0.1} value={form.minAreaPercent} onChange={(e) => setForm({ ...form, minAreaPercent: Number(e.target.value) })} />}
                </Field>
              </>
            )}
            <Field label="Encerrar evento após (s) sem movimento">
              {(id) => <Input id={id} type="number" min={2} max={600} value={form.cooldownSeconds} onChange={(e) => setForm({ ...form, cooldownSeconds: Number(e.target.value) })} />}
            </Field>
            <Switch checked={form.notify} onChange={(v) => setForm({ ...form, notify: v })} label="Enviar notificações" description="Usa os canais configurados em Configurações › Notificações" />

            <div className="rounded-lg border border-border p-3" aria-live="polite">
              <p className="mb-2 text-sm font-medium">Monitor em tempo real</p>
              {!s?.running ? (
                <p className="text-xs text-muted">{s?.error ? `Detector parado: ${s.error}` : settings.data?.enabled ? "Detector iniciando…" : "Detecção desativada (salve para iniciar)."}</p>
              ) : (
                <>
                  <div className="mb-1 flex justify-between text-xs">
                    <span>Área alterada: {s.score.toFixed(1)}%</span>
                    <span className={s.active ? "font-semibold text-warning" : "text-muted"}>{s.active ? "MOVIMENTO" : "sem movimento"}</span>
                  </div>
                  <div className="relative h-2.5 overflow-hidden rounded-full bg-surface-3">
                    <div className={cx("h-full transition-all", s.active ? "bg-warning" : "bg-primary")} style={{ width: `${Math.min(100, (s.score / Math.max(form.minAreaPercent * 3, 1)) * 100)}%` }} />
                    <div className="absolute inset-y-0 w-0.5 bg-danger" style={{ left: "33.3%" }} title="Limite configurado" />
                  </div>
                  <p className="mt-1 text-xs text-muted">A linha vermelha é o limite de área. Ajuste até que só movimentos reais passem dela.</p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </Dialog>
  );
}
