import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Activity, Cctv, Clapperboard, FolderTree, Info, Pencil, Plus, Radar, RotateCw, Search, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { keys, useCameras, useDrivers, useGroups } from "../../api/queries";
import type { Camera } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/toast";
import { Badge, Button, Dialog, EmptyState, ErrorBox, Field, IconButton, Input, PageHeader, Select, Spinner, StatusBadge, Table } from "../../components/ui";
import { formatRelative, RECORDING_MODE_LABEL } from "../../lib/format";
import { CameraForm, type CameraPrefill } from "./CameraForm";
import { DiscoveryDialog } from "./DiscoveryDialog";
import { GroupsDialog } from "./GroupsDialog";
import { MotionDialog } from "./MotionDialog";
import { OnvifInfoDialog } from "./OnvifInfoDialog";
import { RecordingPolicyDialog } from "./RecordingPolicyDialog";

export function CamerasPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole("admin");
  const cameras = useCameras();
  const groups = useGroups();
  const drivers = useDrivers();
  const queryClient = useQueryClient();
  const notify = useToast();
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Camera | null>(null);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [deleting, setDeleting] = useState<Camera | null>(null);
  const [confirmName, setConfirmName] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [onvifCamera, setOnvifCamera] = useState<Camera | null>(null);
  const [policyCamera, setPolicyCamera] = useState<Camera | null>(null);
  const [motionCamera, setMotionCamera] = useState<Camera | null>(null);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [prefill, setPrefill] = useState<CameraPrefill | null>(null);

  const groupName = (id: string | null) => groups.data?.find((g) => g.id === id)?.name;
  const driverLabel = (id: string) => drivers.data?.find((d) => d.id === id)?.label ?? id;

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (cameras.data ?? []).filter(
      (c) =>
        (!q || [c.name, c.location, c.host, c.model].some((v) => v?.toLowerCase().includes(q))) &&
        (!groupFilter || c.groupId === groupFilter) &&
        (!statusFilter || c.status === statusFilter),
    );
  }, [cameras.data, search, groupFilter, statusFilter]);

  const restart = async (c: Camera) => {
    try {
      await api.post(`/api/cameras/${c.id}/restart-stream`);
      notify(`Stream de "${c.name}" reiniciado`, "success");
      await queryClient.invalidateQueries({ queryKey: keys.cameras });
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setDeleteError(null);
    try {
      await api.delete(`/api/cameras/${deleting.id}`, { confirmName });
      notify(`Câmera "${deleting.name}" removida`, "success");
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: keys.cameras });
    } catch (err) {
      setDeleteError(errorMessage(err));
    }
  };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Câmeras"
        description={`${cameras.data?.length ?? 0} câmeras cadastradas`}
        actions={
          isAdmin && (
            <>
              <Button icon={<FolderTree className="size-4" />} onClick={() => setGroupsOpen(true)}>
                Grupos
              </Button>
              <Button icon={<Radar className="size-4" />} onClick={() => setDiscoveryOpen(true)}>
                Descobrir
              </Button>
              <Button
                variant="primary"
                icon={<Plus className="size-4" />}
                onClick={() => {
                  setEditing(null);
                  setPrefill(null);
                  setFormOpen(true);
                }}
              >
                Cadastrar câmera
              </Button>
            </>
          )
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_200px_180px]">
        <Field label="Buscar" className="[&>label]:sr-only">
          {(id) => (
            <div className="relative">
              <Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted" aria-hidden />
              <Input id={id} placeholder="Buscar por nome, local, IP ou modelo" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
            </div>
          )}
        </Field>
        <Field label="Grupo" className="[&>label]:sr-only">
          {(id) => (
            <Select id={id} value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
              <option value="">Todos os grupos</option>
              {groups.data?.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Status" className="[&>label]:sr-only">
          {(id) => (
            <Select id={id} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">Todos os status</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="error">Com falha</option>
              <option value="unknown">Conectando</option>
              <option value="disabled">Desativadas</option>
            </Select>
          )}
        </Field>
      </div>

      {cameras.isLoading ? (
        <Spinner />
      ) : cameras.error ? (
        <ErrorBox message={errorMessage(cameras.error)} onRetry={() => void cameras.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Cctv className="size-10" />}
          title={cameras.data?.length ? "Nenhuma câmera corresponde aos filtros" : "Nenhuma câmera cadastrada"}
          description={isAdmin && !cameras.data?.length ? "Cadastre a primeira câmera informando IP, usuário e senha. O sistema detecta o stream automaticamente." : undefined}
        />
      ) : (
        <Table>
          <thead>
            <tr>
              <th scope="col">Status</th>
              <th scope="col">Câmera</th>
              <th scope="col">Grupo</th>
              <th scope="col">Marca / modelo</th>
              {isAdmin && <th scope="col">Endereço</th>}
              <th scope="col">Stream</th>
              <th scope="col">Gravação</th>
              <th scope="col" className="text-right">
                Ações
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td>
                  <div className="flex flex-col items-start gap-1">
                    <StatusBadge status={c.status} />
                    {c.status !== "online" && c.statusDetail && <span className="max-w-56 text-xs text-muted">{c.statusDetail}</span>}
                    {c.status !== "online" && <span className="text-xs text-muted">Visto {formatRelative(c.lastSeenAt)}</span>}
                  </div>
                </td>
                <td>
                  <p className="font-medium">{c.name}</p>
                  {c.location && <p className="text-xs text-muted">{c.location}</p>}
                </td>
                <td>{groupName(c.groupId) ?? <span className="text-muted">—</span>}</td>
                <td>
                  <p>{driverLabel(c.vendor)}</p>
                  {c.model && <p className="text-xs text-muted">{c.model}</p>}
                </td>
                {isAdmin && (
                  <td className="tabular text-xs">
                    <p>
                      {c.host}:{c.rtspPort}
                    </p>
                    {c.macAddress && <p className="text-muted">{c.macAddress}</p>}
                  </td>
                )}
                <td>
                  <div className="flex flex-wrap gap-1">
                    {c.codec && <Badge>{c.codec.toUpperCase()}</Badge>}
                    {c.resolution && <Badge>{c.resolution}</Badge>}
                    {c.transcode && <Badge tone="warning">Transcodificada</Badge>}
                    {c.hasAudio && <Badge tone="primary">Áudio</Badge>}
                    {c.hasPtz && <Badge tone="primary">PTZ</Badge>}
                  </div>
                </td>
                <td className="text-xs">{c.recording?.active ? <span className="font-medium text-danger">● Gravando</span> : RECORDING_MODE_LABEL[c.recording?.mode ?? "off"]}</td>
                <td>
                  <div className="flex justify-end gap-0.5">
                    {hasRole("admin", "operator") && (
                      <IconButton label={`Reiniciar stream de ${c.name}`} onClick={() => void restart(c)}>
                        <RotateCw className="size-4" />
                      </IconButton>
                    )}
                    {isAdmin && (
                      <>
                        <IconButton label={`Detecção de movimento de ${c.name}`} onClick={() => setMotionCamera(c)}>
                          <Activity className="size-4" />
                        </IconButton>
                        <IconButton label={`Gravação de ${c.name}`} onClick={() => setPolicyCamera(c)}>
                          <Clapperboard className="size-4" />
                        </IconButton>
                        <IconButton label={`Informações ONVIF de ${c.name}`} onClick={() => setOnvifCamera(c)}>
                          <Info className="size-4" />
                        </IconButton>
                        <IconButton
                          label={`Editar ${c.name}`}
                          onClick={() => {
                            setEditing(c);
                            setFormOpen(true);
                          }}
                        >
                          <Pencil className="size-4" />
                        </IconButton>
                        <IconButton
                          label={`Remover ${c.name}`}
                          onClick={() => {
                            setDeleting(c);
                            setConfirmName("");
                            setDeleteError(null);
                          }}
                        >
                          <Trash2 className="size-4 text-danger" />
                        </IconButton>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {isAdmin && <CameraForm open={formOpen} camera={editing} prefill={prefill} onClose={() => setFormOpen(false)} />}
      {isAdmin && (
        <DiscoveryDialog
          open={discoveryOpen}
          onClose={() => setDiscoveryOpen(false)}
          onRegister={(d) => {
            setDiscoveryOpen(false);
            setEditing(null);
            setPrefill({
              name: d.name ?? `Câmera ${d.address}`,
              host: d.address,
              vendor: d.onvifPort ? "onvif" : "generic-rtsp",
              protocol: d.onvifPort ? "onvif" : "rtsp",
              onvifPort: d.onvifPort ? String(d.onvifPort) : "",
              model: [d.manufacturer, d.hardware].filter(Boolean).join(" "),
            });
            setFormOpen(true);
          }}
        />
      )}
      {isAdmin && <GroupsDialog open={groupsOpen} onClose={() => setGroupsOpen(false)} />}
      {isAdmin && <OnvifInfoDialog camera={onvifCamera} onClose={() => setOnvifCamera(null)} />}
      {isAdmin && <RecordingPolicyDialog camera={policyCamera} onClose={() => setPolicyCamera(null)} />}
      {isAdmin && <MotionDialog camera={motionCamera} onClose={() => setMotionCamera(null)} />}

      <Dialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Remover câmera"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              Cancelar
            </Button>
            <Button variant="danger" onClick={remove} disabled={confirmName !== deleting?.name}>
              Remover definitivamente
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>
            A câmera <strong>{deleting?.name}</strong> deixará de ser monitorada e o índice das suas gravações será removido. Os arquivos de vídeo já gravados permanecem no armazenamento.
          </p>
          {deleteError && <ErrorBox message={deleteError} />}
          <Field label={`Digite "${deleting?.name}" para confirmar`}>{(id) => <Input id={id} value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoComplete="off" />}</Field>
        </div>
      </Dialog>
    </div>
  );
}
