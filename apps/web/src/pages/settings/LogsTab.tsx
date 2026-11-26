import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, errorMessage } from "../../api/client";
import { Badge, Card, ErrorBox, Field, Input, Select, Spinner, Table } from "../../components/ui";
import { formatDateTime } from "../../lib/format";

type LogEntry = { level: number; time: string; service: string; msg: string; err?: string; context?: string };
type AuditEntry = { id: number; username: string | null; action: string; targetType: string | null; targetId: string | null; ip: string | null; details: Record<string, unknown> | null; createdAt: string };

export function LogsTab() {
  const [level, setLevel] = useState<"warn" | "error">("warn");
  const [service, setService] = useState("");
  const logs = useQuery({ queryKey: ["app-logs", level, service], queryFn: () => api.get<LogEntry[]>("/api/system/logs", { level, service, limit: 300 }), refetchInterval: 10_000 });

  return (
    <Card title="Logs de erros e avisos" actions={<span className="text-xs text-muted">Logs completos: docker compose logs</span>}>
      <div className="mb-3 grid grid-cols-2 gap-3 sm:w-96">
        <Field label="Nível">
          {(id) => (
            <Select id={id} value={level} onChange={(e) => setLevel(e.target.value as "warn" | "error")}>
              <option value="warn">Avisos e erros</option>
              <option value="error">Somente erros</option>
            </Select>
          )}
        </Field>
        <Field label="Serviço">
          {(id) => (
            <Select id={id} value={service} onChange={(e) => setService(e.target.value)}>
              <option value="">Todos</option>
              <option value="api">API</option>
              <option value="worker">Worker</option>
            </Select>
          )}
        </Field>
      </div>
      {logs.isLoading ? (
        <Spinner />
      ) : logs.error ? (
        <ErrorBox message={errorMessage(logs.error)} />
      ) : !logs.data?.length ? (
        <p className="text-sm text-muted">Nenhum aviso ou erro registrado recentemente.</p>
      ) : (
        <ul className="flex max-h-[600px] flex-col divide-y divide-border overflow-y-auto font-mono text-xs">
          {logs.data.map((l, i) => (
            <li key={`${l.time}-${i}`} className="flex flex-col gap-1 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={l.level >= 50 ? "danger" : "warning"}>{l.level >= 50 ? "ERRO" : "AVISO"}</Badge>
                <span className="text-muted">{formatDateTime(l.time)}</span>
                <span className="text-muted">[{l.service}]</span>
                <span className="font-sans text-sm">{l.msg}</span>
              </div>
              {l.err && <pre className="overflow-x-auto whitespace-pre-wrap text-danger">{l.err}</pre>}
              {l.context && <pre className="overflow-x-auto whitespace-pre-wrap text-muted">{l.context}</pre>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const ACTION_GROUPS = [
  ["", "Todas"],
  ["auth.", "Autenticação"],
  ["camera.", "Câmeras"],
  ["user.", "Usuários"],
  ["recording.", "Gravações"],
  ["motion.", "Movimento"],
  ["settings.", "Configurações"],
  ["backup.", "Backup"],
  ["ptz.", "PTZ"],
  ["notification.", "Notificações"],
] as const;

export function AuditTab() {
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const audit = useQuery({
    queryKey: ["audit", action, from],
    queryFn: () => api.get<AuditEntry[]>("/api/system/audit", { action, from: from ? new Date(from).toISOString() : undefined, limit: 300 }),
  });
  return (
    <Card title="Trilha de auditoria">
      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-[220px_240px]">
        <Field label="Ação">
          {(id) => (
            <Select id={id} value={action} onChange={(e) => setAction(e.target.value)}>
              {ACTION_GROUPS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="A partir de">{(id) => <Input id={id} type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
      </div>
      {audit.isLoading ? (
        <Spinner />
      ) : audit.error ? (
        <ErrorBox message={errorMessage(audit.error)} />
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Data</th>
              <th>Usuário</th>
              <th>Ação</th>
              <th>Alvo</th>
              <th>IP</th>
              <th>Detalhes</th>
            </tr>
          </thead>
          <tbody>
            {audit.data?.map((a) => (
              <tr key={a.id}>
                <td className="tabular text-xs whitespace-nowrap">{formatDateTime(a.createdAt)}</td>
                <td className="text-xs">{a.username ?? "—"}</td>
                <td className={a.action.includes("failed") || a.action.includes("reuse") ? "text-xs text-danger" : "text-xs"}>{a.action}</td>
                <td className="text-xs">{a.targetType ?? "—"}</td>
                <td className="tabular text-xs">{a.ip ?? (typeof a.details?.ip === "string" ? a.details.ip : "—")}</td>
                <td className="max-w-xs truncate text-xs text-muted" title={a.details ? JSON.stringify(a.details) : undefined}>
                  {a.details ? JSON.stringify(a.details) : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
