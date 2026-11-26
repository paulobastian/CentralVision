import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { BellOff, Check, CheckCheck, Film } from "lucide-react";
import { api, errorMessage } from "../api/client";
import { useCameras, useEvents, type EventFilters } from "../api/queries";
import { useAuth } from "../auth/AuthContext";
import { EventSnapshot } from "../components/EventSnapshot";
import { useToast } from "../components/toast";
import { Badge, Button, EmptyState, ErrorBox, Field, IconButton, Input, PageHeader, Select, Spinner, Table } from "../components/ui";
import { formatDateTime } from "../lib/format";

const PAGE = 50;
const SEVERITY = { info: { label: "Informação", tone: "primary" }, warning: { label: "Atenção", tone: "warning" }, critical: { label: "Crítico", tone: "danger" } } as const;

export function EventsPage() {
  const { hasRole } = useAuth();
  const cameras = useCameras();
  const queryClient = useQueryClient();
  const notify = useToast();
  const [filters, setFilters] = useState<EventFilters>({ limit: PAGE, offset: 0 });
  const events = useEvents(filters);
  const types = useQuery({ queryKey: ["event-types"], queryFn: () => api.get<{ id: string; label: string }[]>("/api/events/types"), staleTime: Infinity });
  const typeLabel = (id: string) => types.data?.find((t) => t.id === id)?.label ?? id;
  const setFilter = (patch: Partial<EventFilters>) => setFilters((f) => ({ ...f, ...patch, offset: 0 }));

  const ack = async (id?: number) => {
    try {
      if (id) await api.post(`/api/events/${id}/ack`);
      else {
        const res = await api.post<{ acknowledged: number }>("/api/events/ack-all");
        notify(`${res.acknowledged} eventos reconhecidos`, "success");
      }
      await queryClient.invalidateQueries({ queryKey: ["events"] });
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  };

  const total = events.data?.total ?? 0;
  const offset = filters.offset ?? 0;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Eventos"
        description="Desconexões, movimento, falhas de armazenamento, acessos e alterações"
        actions={
          hasRole("admin") && (
            <Button icon={<CheckCheck className="size-4" />} onClick={() => void ack()}>
              Reconhecer todos
            </Button>
          )
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <Field label="Câmera">
          {(id) => (
            <Select id={id} value={filters.cameraId ?? ""} onChange={(e) => setFilter({ cameraId: e.target.value || undefined })}>
              <option value="">Todas</option>
              {cameras.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Tipo">
          {(id) => (
            <Select id={id} value={filters.type ?? ""} onChange={(e) => setFilter({ type: e.target.value || undefined })}>
              <option value="">Todos</option>
              {types.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Gravidade">
          {(id) => (
            <Select id={id} value={filters.severity ?? ""} onChange={(e) => setFilter({ severity: e.target.value || undefined })}>
              <option value="">Todas</option>
              <option value="critical">Crítico</option>
              <option value="warning">Atenção</option>
              <option value="info">Informação</option>
            </Select>
          )}
        </Field>
        <Field label="Situação">
          {(id) => (
            <Select id={id} value={filters.acknowledged ?? ""} onChange={(e) => setFilter({ acknowledged: e.target.value || undefined })}>
              <option value="">Todas</option>
              <option value="false">Pendentes</option>
              <option value="true">Reconhecidos</option>
            </Select>
          )}
        </Field>
        <Field label="De">{(id) => <Input id={id} type="datetime-local" value={filters.from?.slice(0, 16) ?? ""} onChange={(e) => setFilter({ from: e.target.value ? new Date(e.target.value).toISOString() : undefined })} />}</Field>
        <Field label="Até">{(id) => <Input id={id} type="datetime-local" value={filters.to?.slice(0, 16) ?? ""} onChange={(e) => setFilter({ to: e.target.value ? new Date(e.target.value).toISOString() : undefined })} />}</Field>
      </div>

      {events.isLoading ? (
        <Spinner />
      ) : events.error ? (
        <ErrorBox message={errorMessage(events.error)} onRetry={() => void events.refetch()} />
      ) : !events.data?.items.length ? (
        <EmptyState icon={<BellOff className="size-10" />} title="Nenhum evento encontrado" description="Ajuste os filtros ou aguarde novos eventos." />
      ) : (
        <>
          <Table>
            <thead>
              <tr>
                <th>Data e hora</th>
                <th>Gravidade</th>
                <th>Tipo</th>
                <th>Câmera</th>
                <th>Descrição</th>
                <th className="text-right">Ação</th>
              </tr>
            </thead>
            <tbody>
              {events.data.items.map((e) => (
                <tr key={e.id} className={e.acknowledgedAt ? "opacity-70" : ""}>
                  <td className="tabular text-xs whitespace-nowrap">{formatDateTime(e.startedAt)}</td>
                  <td>
                    <Badge tone={SEVERITY[e.severity].tone}>{SEVERITY[e.severity].label}</Badge>
                  </td>
                  <td className="text-xs whitespace-nowrap">{typeLabel(e.type)}</td>
                  <td className="text-xs">{e.cameraName ?? "—"}</td>
                  <td>
                    <div className="flex items-center gap-3">
                      {Boolean(e.data?.snapshot) && <EventSnapshot eventId={e.id} alt={`Imagem do evento: ${e.message}`} className="h-12 w-20 shrink-0 rounded object-cover" />}
                      <div>
                        <p>{e.message}</p>
                        {e.cameraId && ["motion", "camera_offline", "signal_lost", "recording_manual"].includes(e.type) && (
                          <Link to={`/gravacoes?camera=${e.cameraId}&t=${encodeURIComponent(e.startedAt)}`} className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                            <Film className="size-3" aria-hidden /> Ver gravação
                          </Link>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="text-right">
                    {e.acknowledgedAt ? (
                      <span className="text-xs text-muted">Reconhecido</span>
                    ) : (
                      hasRole("admin", "operator") && (
                        <IconButton label="Reconhecer evento" onClick={() => void ack(e.id)}>
                          <Check className="size-4" />
                        </IconButton>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="mt-3 flex items-center justify-between text-sm text-muted">
            <span>
              {offset + 1}–{Math.min(offset + PAGE, total)} de {total}
            </span>
            <div className="flex gap-2">
              <Button size="sm" disabled={offset === 0} onClick={() => setFilters((f) => ({ ...f, offset: Math.max(0, offset - PAGE) }))}>
                Anteriores
              </Button>
              <Button size="sm" disabled={offset + PAGE >= total} onClick={() => setFilters((f) => ({ ...f, offset: offset + PAGE }))}>
                Próximos
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
