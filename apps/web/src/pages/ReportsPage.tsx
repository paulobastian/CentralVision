import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { api, downloadFile, errorMessage } from "../api/client";
import { useToast } from "../components/toast";
import { Button, Card, cx, ErrorBox, Field, Input, PageHeader, Select, Spinner, Table } from "../components/ui";
import { toDateInput } from "../lib/datetime";
import { formatBytes } from "../lib/format";

type Report = {
  periodHours: number;
  cameras: { cameraId: string; name: string; availabilityPercent: number; offlineMinutes: number; disconnections: number; motionEvents: number; recordedHours: number; recordedBytes: number }[];
  eventsByDay: { day: string; severity: "info" | "warning" | "critical"; total: number }[];
  eventsByType: { type: string; total: number }[];
};

const PRESETS = [
  { days: 1, label: "Últimas 24 horas" },
  { days: 7, label: "Últimos 7 dias" },
  { days: 30, label: "Últimos 30 dias" },
];

export function ReportsPage() {
  const notify = useToast();
  const [from, setFrom] = useState(() => toDateInput(new Date(Date.now() - 7 * 86400_000)));
  const [to, setTo] = useState(() => toDateInput(new Date()));
  const range = { from: new Date(`${from}T00:00:00`).toISOString(), to: new Date(new Date(`${to}T00:00:00`).getTime() + 86400_000).toISOString() };
  const report = useQuery({ queryKey: ["report", range.from, range.to], queryFn: () => api.get<Report>("/api/system/reports", range) });
  const types = useQuery({ queryKey: ["event-types"], queryFn: () => api.get<{ id: string; label: string }[]>("/api/events/types"), staleTime: Infinity });

  const days = [...new Set(report.data?.eventsByDay.map((d) => d.day))];
  const maxDay = Math.max(1, ...days.map((d) => report.data!.eventsByDay.filter((x) => x.day === d).reduce((a, x) => a + x.total, 0)));

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Relatórios"
        description="Disponibilidade das câmeras, eventos e volume gravado no período"
        actions={
          <Button icon={<Download className="size-4" />} onClick={() => void downloadFile("/api/system/reports", "relatorio.csv", { ...range, format: "csv" }).catch((err) => notify(errorMessage(err), "error"))}>
            Exportar CSV
          </Button>
        }
      />
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-[180px_180px_220px]">
        <Field label="De">{(id) => <Input id={id} type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />}</Field>
        <Field label="Até">{(id) => <Input id={id} type="date" value={to} min={from} max={toDateInput(new Date())} onChange={(e) => e.target.value && setTo(e.target.value)} />}</Field>
        <Field label="Período rápido">
          {(id) => (
            <Select
              id={id}
              value=""
              onChange={(e) => {
                const d = Number(e.target.value);
                if (!d) return;
                setFrom(toDateInput(new Date(Date.now() - (d - 1) * 86400_000)));
                setTo(toDateInput(new Date()));
              }}
            >
              <option value="">Escolher…</option>
              {PRESETS.map((p) => (
                <option key={p.days} value={p.days}>
                  {p.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      {report.isLoading ? (
        <Spinner />
      ) : report.error ? (
        <ErrorBox message={errorMessage(report.error)} />
      ) : (
        <div className="flex flex-col gap-5">
          <Table>
            <thead>
              <tr>
                <th>Câmera</th>
                <th>Disponibilidade</th>
                <th>Tempo offline</th>
                <th>Desconexões</th>
                <th>Movimentos</th>
                <th>Horas gravadas</th>
                <th>Tamanho</th>
              </tr>
            </thead>
            <tbody>
              {report.data?.cameras.map((c) => (
                <tr key={c.cameraId}>
                  <td className="font-medium">{c.name}</td>
                  <td>
                    <div className="flex items-center gap-2">
                      <div className="h-2 w-24 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                        <div className={cx("h-full", c.availabilityPercent >= 99 ? "bg-success" : c.availabilityPercent >= 90 ? "bg-warning" : "bg-danger")} style={{ width: `${c.availabilityPercent}%` }} />
                      </div>
                      <span className="tabular text-sm">{c.availabilityPercent.toLocaleString("pt-BR")}%</span>
                    </div>
                  </td>
                  <td className="tabular">{c.offlineMinutes >= 60 ? `${Math.floor(c.offlineMinutes / 60)}h ${c.offlineMinutes % 60}min` : `${c.offlineMinutes} min`}</td>
                  <td className="tabular">{c.disconnections}</td>
                  <td className="tabular">{c.motionEvents}</td>
                  <td className="tabular">{c.recordedHours.toLocaleString("pt-BR")}</td>
                  <td className="tabular">{formatBytes(c.recordedBytes)}</td>
                </tr>
              ))}
            </tbody>
          </Table>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card title="Eventos por dia">
              {days.length === 0 ? (
                <p className="text-sm text-muted">Sem eventos no período.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {days.map((day) => {
                    const rows = report.data!.eventsByDay.filter((x) => x.day === day);
                    const total = rows.reduce((a, x) => a + x.total, 0);
                    return (
                      <li key={day} className="grid grid-cols-[84px_1fr_48px] items-center gap-2 text-xs">
                        <span className="tabular">{new Date(`${day}T12:00:00`).toLocaleDateString("pt-BR")}</span>
                        <div className="flex h-3 overflow-hidden rounded bg-surface-3" role="img" aria-label={`${total} eventos em ${day}`}>
                          {(["critical", "warning", "info"] as const).map((sev) => {
                            const n = rows.find((r) => r.severity === sev)?.total ?? 0;
                            return <div key={sev} className={sev === "critical" ? "bg-danger" : sev === "warning" ? "bg-warning" : "bg-primary"} style={{ width: `${(n / maxDay) * 100}%` }} />;
                          })}
                        </div>
                        <span className="tabular text-right">{total}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
            <Card title="Eventos por tipo">
              <ul className="flex flex-col gap-1.5 text-sm">
                {report.data?.eventsByType.length === 0 && <li className="text-muted">Sem eventos no período.</li>}
                {[...(report.data?.eventsByType ?? [])]
                  .sort((a, b) => b.total - a.total)
                  .map((t) => (
                    <li key={t.type} className="flex justify-between border-b border-border py-1 last:border-0">
                      <span>{types.data?.find((x) => x.id === t.type)?.label ?? t.type}</span>
                      <span className="tabular font-medium">{t.total}</span>
                    </li>
                  ))}
              </ul>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
