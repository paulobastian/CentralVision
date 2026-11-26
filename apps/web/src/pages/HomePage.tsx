import { Link } from "react-router-dom";
import { Activity, Bell, Cctv, CircleDot, Server, WifiOff } from "lucide-react";
import { useCameras, useEvents, useEventsSummary, useHealth } from "../api/queries";
import { useAuth } from "../auth/AuthContext";
import { Card, cx, EmptyState, PageHeader, Spinner, StatusBadge } from "../components/ui";
import { formatDateTime, formatRelative, RECORDING_MODE_LABEL } from "../lib/format";

const SERVICE_LABEL: Record<string, string> = { database: "Banco de dados", cache: "Cache/filas (Redis)", streaming: "Servidor de streaming", worker: "Worker (gravação e alertas)" };

function Kpi({ label, value, icon: Icon, tone, to }: { label: string; value: string | number; icon: typeof Cctv; tone: string; to: string }) {
  return (
    <Link to={to} className="flex items-center gap-4 rounded-xl border border-border bg-surface p-4 transition hover:border-primary/50">
      <div className={cx("flex size-11 items-center justify-center rounded-lg", tone)}>
        <Icon className="size-5" aria-hidden />
      </div>
      <div>
        <p className="tabular text-2xl font-semibold">{value}</p>
        <p className="text-sm text-muted">{label}</p>
      </div>
    </Link>
  );
}

export function HomePage() {
  const { user, hasRole } = useAuth();
  const cameras = useCameras();
  const summary = useEventsSummary();
  const recent = useEvents({ limit: 8 });
  const health = useHealth();

  const list = cameras.data ?? [];
  const online = list.filter((c) => c.status === "online").length;
  const problems = list.filter((c) => c.enabled && c.status !== "online");
  const recording = list.filter((c) => c.recording?.active).length;
  const severityDot = { info: "bg-primary", warning: "bg-warning", critical: "bg-danger" } as const;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title={`Olá, ${user?.name?.split(" ")[0] ?? ""}`} description="Visão geral do sistema de monitoramento" />

      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Câmeras online" value={cameras.isLoading ? "…" : `${online}/${list.length}`} icon={Cctv} tone="bg-success-soft text-success" to="/ao-vivo" />
        <Kpi label="Com problema" value={cameras.isLoading ? "…" : problems.length} icon={WifiOff} tone={problems.length ? "bg-danger-soft text-danger" : "bg-surface-3 text-muted"} to="/cameras" />
        <Kpi label="Gravando agora" value={cameras.isLoading ? "…" : recording} icon={CircleDot} tone="bg-primary-soft text-primary" to="/gravacoes" />
        <Kpi label="Alertas pendentes" value={summary.data?.unacknowledged ?? "…"} icon={Bell} tone={summary.data?.unacknowledged ? "bg-warning-soft text-warning" : "bg-surface-3 text-muted"} to="/eventos" />
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card title="Eventos recentes" actions={<Link to="/eventos" className="text-xs font-medium text-primary">Ver todos</Link>} className="lg:col-span-2">
          {recent.isLoading ? (
            <Spinner />
          ) : recent.data?.items.length ? (
            <ul className="-my-2 divide-y divide-border">
              {recent.data.items.map((e) => (
                <li key={e.id} className="flex items-start gap-3 py-2.5">
                  <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", severityDot[e.severity])} aria-label={e.severity} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">{e.message}</p>
                    <p className="text-xs text-muted">
                      {formatDateTime(e.startedAt)}
                      {e.cameraName ? ` · ${e.cameraName}` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Activity className="size-8" />} title="Nenhum evento registrado" />
          )}
        </Card>

        <div className="flex flex-col gap-5">
          <Card title="Câmeras com problema">
            {problems.length === 0 ? (
              <p className="text-sm text-muted">Todas as câmeras ativas estão online.</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {problems.slice(0, 8).map((c) => (
                  <li key={c.id} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{c.name}</span>
                      <StatusBadge status={c.status} />
                    </div>
                    <p className="text-xs text-muted">{c.statusDetail ?? "Sem detalhes"}</p>
                    <p className="text-xs text-muted">Última imagem: {formatRelative(c.lastSeenAt)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {hasRole("admin") && (
            <Card title="Saúde dos serviços" actions={<Server className="size-4 text-muted" aria-hidden />}>
              {health.data ? (
                <ul className="flex flex-col gap-2 text-sm">
                  {Object.entries(health.data.checks).map(([name, check]) => (
                    <li key={name} className="flex items-center justify-between gap-2">
                      <span>{SERVICE_LABEL[name] ?? name}</span>
                      <span className={cx("text-xs font-medium", check.ok ? "text-success" : "text-danger")}>
                        {check.ok ? `OK · ${check.latencyMs} ms` : `Falha${check.error ? `: ${check.error}` : ""}`}
                      </span>
                    </li>
                  ))}
                  <li className="pt-1 text-xs text-muted">Versão {health.data.version}</li>
                </ul>
              ) : (
                <Spinner />
              )}
            </Card>
          )}

          <Card title="Gravação">
            <ul className="flex flex-col gap-1.5 text-sm">
              {list.slice(0, 10).map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{c.name}</span>
                  <span className={cx("text-xs", c.recording?.active ? "font-medium text-danger" : "text-muted")}>
                    {c.recording?.active ? "● Gravando" : RECORDING_MODE_LABEL[c.recording?.mode ?? "off"]}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
