import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { HardDrive } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { useToast } from "../../components/toast";
import { Button, Card, cx, ErrorBox, Field, Input, Select, Spinner, Table } from "../../components/ui";
import { formatBytes, formatDateTime } from "../../lib/format";

type StorageSettings = { kind: "local" | "nas" | "custom"; description: string; maxUsagePercent: number; minFreeGb: number; maxTotalGb: number; lowDiskAlertPercent: number };
type StorageInfo = {
  path: string;
  settings: StorageSettings;
  disk: { total: number; free: number; used: number; usedPercent: number } | null;
  writable: boolean | null;
  error: string | null;
  recordingsBytes: number;
  perCamera: { cameraId: string; name: string; bytes: number; segments: number; protectedSegments: number; oldest: string; newest: string }[];
};

export function StorageCard() {
  const notify = useToast();
  const info = useQuery({ queryKey: ["storage"], queryFn: () => api.get<StorageInfo>("/api/recordings/storage"), refetchInterval: 60_000 });
  const [form, setForm] = useState<StorageSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (info.data && !form) setForm(info.data.settings);
  }, [info.data, form]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      await api.put("/api/recordings/storage", form);
      notify("Limites de armazenamento salvos", "success");
      await info.refetch();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (info.isLoading || !form) return <Spinner />;
  if (info.error) return <ErrorBox message={errorMessage(info.error)} />;
  const d = info.data!;
  const pct = d.disk?.usedPercent ?? 0;

  return (
    <Card title="Armazenamento" actions={<HardDrive className="size-4 text-muted" aria-hidden />}>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Diretório: <code className="text-xs">{d.path}</code>
            </span>
            <span className={cx("text-xs font-medium", d.writable === false ? "text-danger" : "text-success")}>{d.writable === false ? `Falha: ${d.error}` : "Gravável"}</span>
          </div>
          {d.disk && (
            <div>
              <div className="mb-1 flex justify-between text-xs text-muted">
                <span>
                  {formatBytes(d.disk.used)} usados de {formatBytes(d.disk.total)}
                </span>
                <span>{formatBytes(d.disk.free)} livres</span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Uso do disco">
                <div className={cx("h-full rounded-full", pct >= form.maxUsagePercent ? "bg-danger" : pct >= form.lowDiskAlertPercent ? "bg-warning" : "bg-primary")} style={{ width: `${pct}%` }} />
              </div>
              <p className="mt-1 text-xs text-muted">
                {pct}% do disco · gravações ocupam {formatBytes(d.recordingsBytes)}
              </p>
            </div>
          )}
          <Table className="[&_table]:min-w-0">
            <thead>
              <tr>
                <th>Câmera</th>
                <th>Tamanho</th>
                <th>Desde</th>
              </tr>
            </thead>
            <tbody>
              {d.perCamera.map((c) => (
                <tr key={c.cameraId}>
                  <td>
                    {c.name}
                    {c.protectedSegments > 0 && <span className="ml-1 text-xs text-primary">({c.protectedSegments} protegidos)</span>}
                  </td>
                  <td className="tabular">{formatBytes(c.bytes)}</td>
                  <td className="tabular text-xs">{formatDateTime(c.oldest)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>

        <div className="flex flex-col gap-3">
          {error && <ErrorBox message={error} />}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Tipo de armazenamento" hint="O caminho é definido em RECORDINGS_STORAGE no .env">
              {(id, hint) => (
                <Select id={id} aria-describedby={hint} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as StorageSettings["kind"] })}>
                  <option value="local">Disco local</option>
                  <option value="nas">NAS (NFS/SMB)</option>
                  <option value="custom">Diretório personalizado</option>
                </Select>
              )}
            </Field>
            <Field label="Descrição">{(id) => <Input id={id} value={form.description} maxLength={200} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Ex.: NAS Synology — volume1/cftv" />}</Field>
            <Field label="Uso máximo do disco (%)" hint="Acima disso as gravações mais antigas não protegidas são apagadas">
              {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={50} max={99} value={form.maxUsagePercent} onChange={(e) => setForm({ ...form, maxUsagePercent: Number(e.target.value) })} />}
            </Field>
            <Field label="Espaço livre mínimo (GB)">{(id) => <Input id={id} type="number" min={1} value={form.minFreeGb} onChange={(e) => setForm({ ...form, minFreeGb: Number(e.target.value) })} />}</Field>
            <Field label="Limite total das gravações (GB)" hint="0 = sem limite além do uso do disco">
              {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={0} value={form.maxTotalGb} onChange={(e) => setForm({ ...form, maxTotalGb: Number(e.target.value) })} />}
            </Field>
            <Field label="Alerta de disco baixo (%)">{(id) => <Input id={id} type="number" min={50} max={99} value={form.lowDiskAlertPercent} onChange={(e) => setForm({ ...form, lowDiskAlertPercent: Number(e.target.value) })} />}</Field>
          </div>
          <Button variant="primary" className="self-end" onClick={save} loading={saving}>
            Salvar limites
          </Button>
        </div>
      </div>
    </Card>
  );
}
