import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileJson, ShieldCheck, Upload } from "lucide-react";
import { api, downloadFile, errorMessage, request } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/toast";
import { Button, Card, Dialog, ErrorBox, Field, Input, Spinner, Table } from "../../components/ui";
import { formatBytes, formatDateTime } from "../../lib/format";

type ServerBackup = { name: string; sizeBytes: number; createdAt: string };

export function BackupTab() {
  const notify = useToast();
  const { logout } = useAuth();
  const [passphrase, setPassphrase] = useState("");
  const [creating, setCreating] = useState(false);
  const [restoreSource, setRestoreSource] = useState<{ kind: "upload"; file: File } | { kind: "server"; name: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const backups = useQuery({ queryKey: ["backups"], queryFn: () => api.get<{ automaticPassphraseSource: string; items: ServerBackup[] }>("/api/system/backups") });

  const create = async () => {
    setCreating(true);
    try {
      const res = await request<Response>("/api/system/backup", { method: "POST", body: { passphrase }, raw: true });
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "central-vision.cvbackup";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      setPassphrase("");
      notify("Backup gerado. Guarde o arquivo e a senha em local seguro.", "success");
    } catch (err) {
      notify(errorMessage(err), "error");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Card title="Backup completo (criptografado)">
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted">
            Inclui câmeras (com senhas), grupos, usuários, permissões, políticas de gravação, detecção de movimento, notificações, presets PTZ e configurações. O arquivo é criptografado com AES-256 usando a senha
            informada. As gravações de vídeo não fazem parte do backup (veja docs/BACKUP.md).
          </p>
          <Field label="Senha do backup" hint="Mínimo de 10 caracteres. Sem ela o arquivo não pode ser restaurado.">
            {(id, hint) => <Input id={id} aria-describedby={hint} type="password" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" icon={<ShieldCheck className="size-4" />} loading={creating} disabled={passphrase.length < 10} onClick={create}>
              Gerar e baixar backup
            </Button>
            <Button icon={<FileJson className="size-4" />} onClick={() => void downloadFile("/api/system/config/export", "configuracao.json").catch((err) => notify(errorMessage(err), "error"))}>
              Exportar configuração (sem senhas)
            </Button>
          </div>
        </div>
      </Card>

      <Card title="Restaurar backup">
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted">Substitui toda a configuração atual pela do arquivo. Todas as sessões serão encerradas e será necessário entrar novamente com os usuários do backup.</p>
          <input
            ref={fileRef}
            type="file"
            accept=".cvbackup"
            className="sr-only"
            aria-label="Selecionar arquivo de backup"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) setRestoreSource({ kind: "upload", file });
              e.target.value = "";
            }}
          />
          <Button icon={<Upload className="size-4" />} onClick={() => fileRef.current?.click()} className="self-start">
            Selecionar arquivo .cvbackup
          </Button>
        </div>
      </Card>

      <Card title="Backups automáticos" className="lg:col-span-2">
        {backups.isLoading ? (
          <Spinner />
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">
              Gerados diariamente às 03h no volume de backups do servidor (últimos 14). Criptografados com {backups.data?.automaticPassphraseSource === "BACKUP_PASSPHRASE" ? "BACKUP_PASSPHRASE" : "a ENCRYPTION_KEY do .env"}.
            </p>
            <Table>
              <thead>
                <tr>
                  <th>Arquivo</th>
                  <th>Data</th>
                  <th>Tamanho</th>
                  <th className="text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {!backups.data?.items.length && (
                  <tr>
                    <td colSpan={4} className="text-muted">
                      Nenhum backup automático ainda.
                    </td>
                  </tr>
                )}
                {backups.data?.items.map((b) => (
                  <tr key={b.name}>
                    <td className="text-xs">{b.name}</td>
                    <td className="tabular text-xs">{formatDateTime(b.createdAt)}</td>
                    <td className="tabular text-xs">{formatBytes(b.sizeBytes)}</td>
                    <td>
                      <div className="flex justify-end gap-2">
                        <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => void downloadFile(`/api/system/backups/${encodeURIComponent(b.name)}`, b.name).catch((err) => notify(errorMessage(err), "error"))}>
                          Baixar
                        </Button>
                        <Button size="sm" onClick={() => setRestoreSource({ kind: "server", name: b.name })}>
                          Restaurar
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </>
        )}
      </Card>

      <RestoreDialog source={restoreSource} onClose={() => setRestoreSource(null)} onRestored={() => void logout()} />
    </div>
  );
}

function RestoreDialog({ source, onClose, onRestored }: { source: { kind: "upload"; file: File } | { kind: "server"; name: string } | null; onClose: () => void; onRestored: () => void }) {
  const notify = useToast();
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (!source) return;
    setBusy(true);
    setError(null);
    try {
      if (source.kind === "upload") {
        await request("/api/system/restore", {
          method: "POST",
          binary: await source.file.arrayBuffer(),
          headers: { "X-Backup-Passphrase": encodeURIComponent(passphrase), "X-Confirm-Restore": confirm },
        });
      } else {
        await api.post(`/api/system/backups/${encodeURIComponent(source.name)}/restore`, { confirm, passphrase: passphrase || undefined });
      }
      notify("Backup restaurado. Entre novamente.", "success");
      onClose();
      onRestored();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={Boolean(source)}
      onClose={onClose}
      title="Confirmar restauração"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="danger" loading={busy} disabled={confirm !== "RESTAURAR" || (source?.kind === "upload" && !passphrase)} onClick={run}>
            Restaurar
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>
          Arquivo: <strong>{source?.kind === "upload" ? source.file.name : source?.name}</strong>
        </p>
        {error && <ErrorBox message={error} />}
        <Field label="Senha do backup" hint={source?.kind === "server" ? "Deixe em branco para backups automáticos" : undefined}>
          {(id, hint) => <Input id={id} aria-describedby={hint} type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="off" />}
        </Field>
        <Field label='Digite "RESTAURAR" para confirmar'>{(id) => <Input id={id} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />}</Field>
      </div>
    </Dialog>
  );
}

