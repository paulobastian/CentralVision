import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, errorMessage } from "../../api/client";
import { useCameras, useGroups } from "../../api/queries";
import type { User } from "../../api/types";
import { useToast } from "../../components/toast";
import { Button, Dialog, ErrorBox, Spinner, Table } from "../../components/ui";

type Grant = { canView: boolean; canPlayback: boolean; canPtz: boolean; canRecord: boolean };
const NONE: Grant = { canView: false, canPlayback: false, canPtz: false, canRecord: false };
const COLUMNS: { key: keyof Grant; label: string; viewerAllowed: boolean }[] = [
  { key: "canView", label: "Ver ao vivo", viewerAllowed: true },
  { key: "canPlayback", label: "Gravações", viewerAllowed: true },
  { key: "canPtz", label: "PTZ", viewerAllowed: false },
  { key: "canRecord", label: "Gravar", viewerAllowed: false },
];

function toggle(map: Record<string, Grant>, id: string, key: keyof Grant, value: boolean): Record<string, Grant> {
  const current = { ...(map[id] ?? NONE), [key]: value };
  // Any capability implies viewing; removing view removes everything.
  if (key !== "canView" && value) current.canView = true;
  if (key === "canView" && !value) Object.assign(current, NONE);
  return { ...map, [id]: current };
}

export function PermissionsDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const cameras = useCameras();
  const groups = useGroups();
  const notify = useToast();
  const [cams, setCams] = useState<Record<string, Grant>>({});
  const [grps, setGrps] = useState<Record<string, Grant>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const perms = useQuery({
    queryKey: ["permissions", user?.id],
    queryFn: () => api.get<{ cameras: (Grant & { cameraId: string })[]; groups: (Grant & { groupId: string })[] }>(`/api/users/${user!.id}/permissions`),
    enabled: Boolean(user),
  });

  useEffect(() => {
    if (!perms.data) return;
    setCams(Object.fromEntries(perms.data.cameras.map(({ cameraId, ...g }) => [cameraId, g])));
    setGrps(Object.fromEntries(perms.data.groups.map(({ groupId, ...g }) => [groupId, g])));
    setError(null);
  }, [perms.data]);

  const viewer = user?.role === "viewer";

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.put(`/api/users/${user!.id}/permissions`, {
        cameras: Object.entries(cams)
          .filter(([, g]) => g.canView)
          .map(([cameraId, g]) => ({ cameraId, ...g })),
        groups: Object.entries(grps)
          .filter(([, g]) => g.canView)
          .map(([groupId, g]) => ({ groupId, ...g })),
      });
      notify("Permissões salvas", "success");
      await perms.refetch();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const matrix = (title: string, rows: { id: string; name: string }[], map: Record<string, Grant>, setMap: (m: Record<string, Grant>) => void) => (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <Table className="[&_table]:min-w-[520px]">
        <thead>
          <tr>
            <th>Nome</th>
            {COLUMNS.map((c) => (
              <th key={c.key} className="text-center">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={5} className="text-muted">
                Nada cadastrado.
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td>
              {COLUMNS.map((c) => (
                <td key={c.key} className="text-center">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--primary)]"
                    aria-label={`${c.label} — ${r.name}`}
                    disabled={viewer && !c.viewerAllowed}
                    checked={Boolean(map[r.id]?.[c.key])}
                    onChange={(e) => setMap(toggle(map, r.id, c.key, e.target.checked))}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </section>
  );

  return (
    <Dialog
      open={Boolean(user)}
      onClose={onClose}
      title={`Permissões — ${user?.name ?? ""}`}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={save} loading={saving}>
            Salvar permissões
          </Button>
        </>
      }
    >
      {perms.isLoading ? (
        <Spinner />
      ) : (
        <div className="flex flex-col gap-5">
          {error && <ErrorBox message={error} />}
          <p className="text-sm text-muted">
            Permissões por grupo valem para todas as câmeras do grupo, inclusive as cadastradas depois. As permissões se somam.
            {viewer && " Usuários somente leitura não podem controlar PTZ nem gravação."}
          </p>
          {matrix("Por grupo", (groups.data ?? []).map((g) => ({ id: g.id, name: g.name })), grps, setGrps)}
          {matrix("Por câmera", (cameras.data ?? []).map((c) => ({ id: c.id, name: c.name })), cams, setCams)}
        </div>
      )}
    </Dialog>
  );
}
