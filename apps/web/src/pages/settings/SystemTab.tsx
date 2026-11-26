import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { useHealth } from "../../api/queries";
import { useToast } from "../../components/toast";
import { Badge, Button, Card, cx, ErrorBox, Field, Input, Spinner } from "../../components/ui";
import { formatBytes } from "../../lib/format";

type Metrics = {
  version: string;
  host: { hostname: string; platform: string; cpuModel?: string; cores: number; uptimeSeconds: number };
  cpu: { usagePercent: number | null; loadAverage: number[] };
  memory: { total: number; used: number; available: number; usedPercent: number } | null;
  storage: { path: string; total: number; free: number; used: number; usedPercent: number } | null;
  database: { sizeBytes: number | null };
  redis: { usedMemoryBytes: number | null };
  streaming: { paths: number; ready: number; readers: number; ingestMbps: number | null } | null;
  motion: { detectors: number };
  process: { rssBytes: number; uptimeSeconds: number };
};

type UpdateInfo = { configured: boolean; current: string; latest?: string; updateAvailable?: boolean; url?: string | null; notes?: string | null; message?: string; error?: string };
type Retention = { orphanDays: number; eventDays: number; auditDays: number };

function Meter({ label, percent, detail }: { label: string; percent: number | null | undefined; detail: string }) {
  const p = percent ?? 0;
  return (
    <div>
      <div className="mb-1 flex justify-between text-sm">
        <span>{label}</span>
        <span className="tabular font-medium">{percent === null || percent === undefined ? "—" : `${p}%`}</span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label={label} aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
        <div className={cx("h-full rounded-full transition-all", p >= 90 ? "bg-danger" : p >= 75 ? "bg-warning" : "bg-primary")} style={{ width: `${p}%` }} />
      </div>
      <p className="mt-1 text-xs text-muted">{detail}</p>
    </div>
  );
}

const uptime = (s: number) => {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}min` : `${m}min`;
};

export function SystemTab() {
  const notify = useToast();
  const metrics = useQuery({ queryKey: ["metrics"], queryFn: () => api.get<Metrics>("/api/system/metrics"), refetchInterval: 5000 });
  const health = useHealth();
  const updates = useQuery({ queryKey: ["updates"], queryFn: () => api.get<UpdateInfo>("/api/system/updates"), enabled: false });
  const retention = useQuery({ queryKey: ["retention-settings"], queryFn: () => api.get<Retention>("/api/system/settings/retention") });
  const [form, setForm] = useState<Retention | null>(null);

  useEffect(() => {
    if (retention.data) setForm(retention.data);
  }, [retention.data]);

  const m = metrics.data;
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Card title="Recursos do servidor" actions={<span className="text-xs text-muted">atualiza a cada 5 s</span>}>
        {metrics.error ? (
          <ErrorBox message={errorMessage(metrics.error)} />
        ) : !m ? (
          <Spinner />
        ) : (
          <div className="flex flex-col gap-4">
            <Meter label="CPU" percent={m.cpu.usagePercent} detail={`${m.host.cpuModel ?? ""} · ${m.host.cores} núcleos · carga ${m.cpu.loadAverage.map((l) => l.toFixed(2)).join(" / ")}`} />
            <Meter label="Memória" percent={m.memory?.usedPercent} detail={m.memory ? `${formatBytes(m.memory.used)} de ${formatBytes(m.memory.total)}` : "—"} />
            <Meter label="Armazenamento das gravações" percent={m.storage?.usedPercent} detail={m.storage ? `${formatBytes(m.storage.free)} livres de ${formatBytes(m.storage.total)} (${m.storage.path})` : "Indisponível"} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted">Streams prontos</dt>
              <dd className="tabular">{m.streaming ? `${m.streaming.ready}/${m.streaming.paths}` : "—"}</dd>
              <dt className="text-muted">Espectadores conectados</dt>
              <dd className="tabular">{m.streaming?.readers ?? "—"}</dd>
              <dt className="text-muted">Banda recebida das câmeras</dt>
              <dd className="tabular">{m.streaming?.ingestMbps !== null && m.streaming?.ingestMbps !== undefined ? `${m.streaming.ingestMbps} Mbps` : "calculando…"}</dd>
              <dt className="text-muted">Detectores de movimento</dt>
              <dd className="tabular">{m.motion.detectors}</dd>
              <dt className="text-muted">Banco de dados</dt>
              <dd className="tabular">{formatBytes(m.database.sizeBytes)}</dd>
              <dt className="text-muted">Redis</dt>
              <dd className="tabular">{formatBytes(m.redis.usedMemoryBytes)}</dd>
              <dt className="text-muted">Servidor</dt>
              <dd>
                {m.host.platform} · ligado há {uptime(m.host.uptimeSeconds)}
              </dd>
            </dl>
          </div>
        )}
      </Card>

      <div className="flex flex-col gap-5">
        <Card title="Serviços">
          {health.data ? (
            <ul className="flex flex-col gap-2 text-sm">
              {Object.entries(health.data.checks).map(([name, c]) => (
                <li key={name} className="flex items-center justify-between">
                  <span>{{ database: "PostgreSQL", cache: "Redis", streaming: "MediaMTX (streaming)", worker: "Worker" }[name] ?? name}</span>
                  <Badge tone={c.ok ? "success" : "danger"}>{c.ok ? `OK · ${c.latencyMs} ms` : c.error ?? "Falha"}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <Spinner />
          )}
        </Card>

        <Card
          title="Atualizações"
          actions={
            <Button size="sm" icon={<RefreshCw className="size-4" />} loading={updates.isFetching} onClick={() => void updates.refetch()}>
              Verificar
            </Button>
          }
        >
          <div className="text-sm">
            <p>
              Versão instalada: <strong>{m?.version ?? "…"}</strong>
            </p>
            {updates.data &&
              (updates.data.error || updates.data.message ? (
                <p className="mt-2 text-muted">{updates.data.error ?? updates.data.message}</p>
              ) : updates.data.updateAvailable ? (
                <div className="mt-2 rounded-lg bg-primary-soft p-3 text-primary">
                  <p className="font-medium">Nova versão disponível: {updates.data.latest}</p>
                  {updates.data.notes && <p className="mt-1 text-xs">{updates.data.notes}</p>}
                  {updates.data.url && (
                    <a href={updates.data.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-xs underline">
                      Ver notas da versão
                    </a>
                  )}
                  <p className="mt-2 text-xs">Para atualizar, execute scripts/update.sh no servidor (veja docs/INSTALACAO.md).</p>
                </div>
              ) : (
                <p className="mt-2 text-success">O sistema está atualizado.</p>
              ))}
          </div>
        </Card>

        <Card title="Retenção de registros">
          {form ? (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="Eventos (dias)">{(id) => <Input id={id} type="number" min={7} max={3650} value={form.eventDays} onChange={(e) => setForm({ ...form, eventDays: Number(e.target.value) })} />}</Field>
                <Field label="Auditoria (dias)">{(id) => <Input id={id} type="number" min={30} max={3650} value={form.auditDays} onChange={(e) => setForm({ ...form, auditDays: Number(e.target.value) })} />}</Field>
                <Field label="Gravações órfãs (dias)" hint="De câmeras removidas">
                  {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={1} max={3650} value={form.orphanDays} onChange={(e) => setForm({ ...form, orphanDays: Number(e.target.value) })} />}
                </Field>
              </div>
              <Button
                className="self-end"
                onClick={async () => {
                  try {
                    await api.put("/api/system/settings/retention", form);
                    notify("Retenção salva", "success");
                  } catch (err) {
                    notify(errorMessage(err), "error");
                  }
                }}
              >
                Salvar
              </Button>
            </div>
          ) : (
            <Spinner />
          )}
        </Card>
      </div>
    </div>
  );
}
