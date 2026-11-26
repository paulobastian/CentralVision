import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History, KeyRound, LockOpen, Pencil, Plus, ShieldOff, ShieldPlus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { keys, useUsers } from "../../api/queries";
import type { Role, User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/toast";
import { Badge, Button, Dialog, ErrorBox, Field, IconButton, Input, PageHeader, Select, Spinner, Switch, Table } from "../../components/ui";
import { formatDateTime, ROLE_LABEL } from "../../lib/format";
import { PermissionsDialog } from "./PermissionsDialog";

function UserFormDialog({ user, open, onClose }: { user: User | null; open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const notify = useToast();
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [isActive, setIsActive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tempPassword, setTempPassword] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setUsername(user?.username ?? "");
    setName(user?.name ?? "");
    setEmail(user?.email ?? "");
    setRole(user?.role ?? "viewer");
    setIsActive(user?.isActive ?? true);
    setError(null);
    setTempPassword(null);
  }, [open, user]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (user) {
        await api.patch(`/api/users/${user.id}`, { name, email, role, isActive });
        notify("Usuário atualizado", "success");
        onClose();
      } else {
        const res = await api.post<{ temporaryPassword?: string }>("/api/users", { username, name, email, role, isActive });
        setTempPassword(res.temporaryPassword ?? null);
      }
      await queryClient.invalidateQueries({ queryKey: keys.users });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={user ? `Editar usuário — ${user.username}` : "Novo usuário"}
      size="sm"
      footer={
        tempPassword ? (
          <Button variant="primary" onClick={onClose}>
            Concluir
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" form="user-form" variant="primary" loading={saving}>
              Salvar
            </Button>
          </>
        )
      }
    >
      {tempPassword ? (
        <TemporaryPassword password={tempPassword} />
      ) : (
        <form id="user-form" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {error && <ErrorBox message={error} />}
          <Field label="Usuário (login)" hint={user ? undefined : "Letras minúsculas, números, ponto, hífen ou sublinhado"}>
            {(id, hint) => <Input id={id} aria-describedby={hint} value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} disabled={Boolean(user)} maxLength={64} autoComplete="off" />}
          </Field>
          <Field label="Nome completo">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />}</Field>
          <Field label="E-mail">{(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />}</Field>
          <Field label="Perfil de acesso" hint="Operadores e leitores só veem as câmeras liberadas em Permissões">
            {(id, hint) => (
              <Select id={id} aria-describedby={hint} value={role} onChange={(e) => setRole(e.target.value as Role)}>
                <option value="admin">Administrador — acesso total</option>
                <option value="operator">Operador — ao vivo, PTZ, gravação manual, eventos</option>
                <option value="viewer">Somente leitura — visualização</option>
              </Select>
            )}
          </Field>
          <Switch checked={isActive} onChange={setIsActive} label="Usuário ativo" />
        </form>
      )}
    </Dialog>
  );
}

function TemporaryPassword({ password }: { password: string }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>Senha temporária gerada. Entregue-a ao usuário por um canal seguro — ela não será exibida novamente e deverá ser trocada no primeiro acesso.</p>
      <code className="rounded-lg border border-border bg-surface-2 p-3 text-center text-lg font-semibold tracking-wide select-all">{password}</code>
    </div>
  );
}

function AccessLogDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const log = useQuery({
    queryKey: ["access-log", user?.id],
    queryFn: () => api.get<{ id: number; action: string; ip: string | null; createdAt: string; details: Record<string, unknown> | null }[]>(`/api/users/${user!.id}/access-log`),
    enabled: Boolean(user),
  });
  const labels: Record<string, string> = {
    "auth.login": "Login realizado",
    "auth.login_failed": "Tentativa de login inválida",
    "auth.change_password": "Senha alterada",
    "auth.change_password_failed": "Falha ao alterar senha",
    "auth.totp_enabled": "2FA ativado",
    "auth.totp_disabled": "2FA desativado",
    "auth.totp_failed": "Código 2FA inválido",
    "auth.refresh_reuse": "Reuso de sessão detectado",
  };
  return (
    <Dialog open={Boolean(user)} onClose={onClose} title={`Histórico de acessos — ${user?.username ?? ""}`} size="lg">
      {log.isLoading ? (
        <Spinner />
      ) : log.error ? (
        <ErrorBox message={errorMessage(log.error)} />
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Data</th>
              <th>Ação</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            {log.data?.length === 0 && (
              <tr>
                <td colSpan={3} className="text-muted">
                  Nenhum acesso registrado.
                </td>
              </tr>
            )}
            {log.data?.map((l) => (
              <tr key={l.id}>
                <td className="tabular whitespace-nowrap">{formatDateTime(l.createdAt)}</td>
                <td className={l.action.includes("failed") || l.action.includes("reuse") ? "text-danger" : ""}>{labels[l.action] ?? l.action}</td>
                <td className="tabular">{l.ip ?? (l.details?.ip as string | undefined) ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Dialog>
  );
}

export function UsersPage() {
  const { user: me } = useAuth();
  const users = useUsers();
  const queryClient = useQueryClient();
  const notify = useToast();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [permsUser, setPermsUser] = useState<User | null>(null);
  const [logUser, setLogUser] = useState<User | null>(null);
  const [tempPassword, setTempPassword] = useState<string | null>(null);

  const action = async (fn: () => Promise<unknown>, success: string) => {
    try {
      await fn();
      notify(success, "success");
      await queryClient.invalidateQueries({ queryKey: keys.users });
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Usuários"
        description="Contas, perfis de acesso e permissões por câmera ou grupo"
        actions={
          <Button
            variant="primary"
            icon={<Plus className="size-4" />}
            onClick={() => {
              setEditing(null);
              setFormOpen(true);
            }}
          >
            Novo usuário
          </Button>
        }
      />
      {users.isLoading ? (
        <Spinner />
      ) : users.error ? (
        <ErrorBox message={errorMessage(users.error)} />
      ) : (
        <Table>
          <thead>
            <tr>
              <th>Usuário</th>
              <th>Perfil</th>
              <th>Situação</th>
              <th>Último acesso</th>
              <th className="text-right">Ações</th>
            </tr>
          </thead>
          <tbody>
            {users.data?.map((u) => {
              const locked = u.lockedUntil && new Date(u.lockedUntil) > new Date();
              return (
                <tr key={u.id}>
                  <td>
                    <p className="font-medium">{u.name}</p>
                    <p className="text-xs text-muted">
                      {u.username}
                      {u.email ? ` · ${u.email}` : ""}
                    </p>
                  </td>
                  <td>
                    <Badge tone={u.role === "admin" ? "primary" : "neutral"}>{ROLE_LABEL[u.role]}</Badge>
                  </td>
                  <td>
                    <div className="flex flex-wrap gap-1">
                      {u.isActive ? <Badge tone="success">Ativo</Badge> : <Badge>Desativado</Badge>}
                      {locked && <Badge tone="danger">Bloqueado</Badge>}
                      {u.totpEnabled && <Badge tone="primary">2FA</Badge>}
                      {u.mustChangePassword && <Badge tone="warning">Troca de senha pendente</Badge>}
                    </div>
                  </td>
                  <td className="tabular text-xs">{formatDateTime(u.lastLoginAt)}</td>
                  <td>
                    <div className="flex justify-end gap-0.5">
                      {u.role !== "admin" && (
                        <IconButton label={`Permissões de ${u.username}`} onClick={() => setPermsUser(u)}>
                          <ShieldPlus className="size-4" />
                        </IconButton>
                      )}
                      <IconButton label={`Histórico de acessos de ${u.username}`} onClick={() => setLogUser(u)}>
                        <History className="size-4" />
                      </IconButton>
                      {locked && (
                        <IconButton label={`Desbloquear ${u.username}`} onClick={() => void action(() => api.post(`/api/users/${u.id}/unlock`), "Conta desbloqueada")}>
                          <LockOpen className="size-4" />
                        </IconButton>
                      )}
                      {u.totpEnabled && u.id !== me?.id && (
                        <IconButton
                          label={`Desativar 2FA de ${u.username}`}
                          onClick={() => window.confirm(`Desativar a verificação em duas etapas de ${u.username}?`) && void action(() => api.post(`/api/users/${u.id}/disable-totp`), "2FA desativado")}
                        >
                          <ShieldOff className="size-4" />
                        </IconButton>
                      )}
                      <IconButton
                        label={`Redefinir senha de ${u.username}`}
                        onClick={async () => {
                          if (!window.confirm(`Gerar uma nova senha temporária para ${u.username}? As sessões ativas serão encerradas.`)) return;
                          try {
                            const res = await api.post<{ temporaryPassword: string }>(`/api/users/${u.id}/reset-password`);
                            setTempPassword(res.temporaryPassword);
                            await queryClient.invalidateQueries({ queryKey: keys.users });
                          } catch (err) {
                            notify(errorMessage(err), "error");
                          }
                        }}
                      >
                        <KeyRound className="size-4" />
                      </IconButton>
                      <IconButton
                        label={`Editar ${u.username}`}
                        onClick={() => {
                          setEditing(u);
                          setFormOpen(true);
                        }}
                      >
                        <Pencil className="size-4" />
                      </IconButton>
                      {u.id !== me?.id && (
                        <IconButton
                          label={`Excluir ${u.username}`}
                          onClick={() => window.confirm(`Excluir definitivamente o usuário ${u.username}?`) && void action(() => api.delete(`/api/users/${u.id}`), "Usuário excluído")}
                        >
                          <Trash2 className="size-4 text-danger" />
                        </IconButton>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      <UserFormDialog open={formOpen} user={editing} onClose={() => setFormOpen(false)} />
      <PermissionsDialog user={permsUser} onClose={() => setPermsUser(null)} />
      <AccessLogDialog user={logUser} onClose={() => setLogUser(null)} />
      <Dialog open={Boolean(tempPassword)} onClose={() => setTempPassword(null)} title="Nova senha temporária" size="sm" footer={<Button variant="primary" onClick={() => setTempPassword(null)}>Concluir</Button>}>
        {tempPassword && <TemporaryPassword password={tempPassword} />}
      </Dialog>
    </div>
  );
}
