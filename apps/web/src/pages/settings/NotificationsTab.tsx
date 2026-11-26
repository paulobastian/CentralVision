import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail, Pencil, Plus, Send, Trash2, Webhook } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { useToast } from "../../components/toast";
import { Badge, Button, Card, Checkbox, Dialog, EmptyState, ErrorBox, Field, IconButton, Input, Select, Spinner, Switch, Table } from "../../components/ui";
import { formatDateTime } from "../../lib/format";

type ChannelType = "email" | "telegram" | "webhook";
type Channel = { id: string; type: ChannelType; name: string; enabled: boolean; eventTypes: string[]; minSeverity: "info" | "warning" | "critical"; config: Record<string, unknown> };
type Delivery = { id: number; channelName: string; eventId: number | null; status: string; error: string | null; createdAt: string };

const TYPE_LABEL: Record<ChannelType, string> = { email: "E-mail", telegram: "Telegram", webhook: "Webhook" };

function defaults(type: ChannelType): Record<string, unknown> {
  if (type === "email") return { host: "", port: 587, secure: false, username: "", password: "", from: "", to: [] };
  if (type === "telegram") return { botToken: "", chatId: "" };
  return { url: "", secret: "", includeSnapshot: false };
}

function ChannelDialog({ channel, open, onClose }: { channel: Channel | null; open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const notify = useToast();
  const types = useQuery({ queryKey: ["event-types"], queryFn: () => api.get<{ id: string; label: string }[]>("/api/events/types"), staleTime: Infinity });
  const [type, setType] = useState<ChannelType>("email");
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [minSeverity, setMinSeverity] = useState<Channel["minSeverity"]>("warning");
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [config, setConfig] = useState<Record<string, unknown>>(defaults("email"));
  const [toText, setToText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setType(channel?.type ?? "email");
    setName(channel?.name ?? "");
    setEnabled(channel?.enabled ?? true);
    setMinSeverity(channel?.minSeverity ?? "warning");
    setEventTypes(channel?.eventTypes ?? []);
    setConfig(channel ? { ...channel.config } : defaults("email"));
    setToText(Array.isArray(channel?.config.to) ? (channel.config.to as string[]).join(", ") : "");
    setError(null);
  }, [open, channel]);

  const set = (k: string, v: unknown) => setConfig((c) => ({ ...c, [k]: v }));
  const text = (k: string) => (typeof config[k] === "string" ? (config[k] as string) : String(config[k] ?? ""));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const finalConfig =
        type === "email"
          ? {
              ...config,
              to: toText
                .split(/[,;\s]+/)
                .map((s) => s.trim())
                .filter(Boolean),
            }
          : config;
      const body = { name, enabled, minSeverity, eventTypes, config: finalConfig };
      if (channel) await api.patch(`/api/notifications/channels/${channel.id}`, body);
      else await api.post("/api/notifications/channels", { ...body, type });
      await queryClient.invalidateQueries({ queryKey: ["channels"] });
      notify("Canal salvo", "success");
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const secretHint = (k: string) => (config[`has_${k}`] ? "Deixe como está para manter o valor salvo" : undefined);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={channel ? `Editar canal — ${channel.name}` : "Novo canal de notificação"}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={save} loading={saving}>
            Salvar
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {error && <ErrorBox message={error} />}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Tipo">
            {(id) => (
              <Select
                id={id}
                value={type}
                disabled={Boolean(channel)}
                onChange={(e) => {
                  const t = e.target.value as ChannelType;
                  setType(t);
                  setConfig(defaults(t));
                }}
              >
                <option value="email">E-mail (SMTP)</option>
                <option value="telegram">Telegram</option>
                <option value="webhook">Webhook (JSON)</option>
              </Select>
            )}
          </Field>
          <Field label="Nome" className="sm:col-span-2">
            {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Ex.: Equipe de segurança" />}
          </Field>
        </div>

        {type === "email" && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <Field label="Servidor SMTP" className="sm:col-span-2">{(id) => <Input id={id} value={text("host")} onChange={(e) => set("host", e.target.value)} placeholder="smtp.gmail.com" />}</Field>
            <Field label="Porta">{(id) => <Input id={id} type="number" value={text("port")} onChange={(e) => set("port", Number(e.target.value))} />}</Field>
            <div className="flex items-end pb-2">
              <Checkbox checked={Boolean(config.secure)} onChange={(v) => set("secure", v)} label="SSL/TLS direto (465)" />
            </div>
            <Field label="Usuário" className="sm:col-span-2">{(id) => <Input id={id} value={text("username")} onChange={(e) => set("username", e.target.value)} autoComplete="off" />}</Field>
            <Field label="Senha" className="sm:col-span-2" hint={secretHint("password")}>
              {(id, hint) => <Input id={id} aria-describedby={hint} type="password" value={text("password")} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" />}
            </Field>
            <Field label="Remetente" className="sm:col-span-2">{(id) => <Input id={id} value={text("from")} onChange={(e) => set("from", e.target.value)} placeholder="Central Vision <alertas@empresa.com>" />}</Field>
            <Field label="Destinatários (separados por vírgula)" className="sm:col-span-2">
              {(id) => (
                <Input id={id} value={toText} onChange={(e) => setToText(e.target.value)} placeholder="seguranca@empresa.com, gerente@empresa.com" />
              )}
            </Field>
          </div>
        )}

        {type === "telegram" && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Token do bot" hint={secretHint("botToken") ?? "Crie um bot com o @BotFather"}>
              {(id, hint) => <Input id={id} aria-describedby={hint} type="password" value={text("botToken")} onChange={(e) => set("botToken", e.target.value)} autoComplete="off" />}
            </Field>
            <Field label="Chat ID" hint="ID numérico do chat/grupo ou @canal">
              {(id, hint) => <Input id={id} aria-describedby={hint} value={text("chatId")} onChange={(e) => set("chatId", e.target.value)} />}
            </Field>
          </div>
        )}

        {type === "webhook" && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="URL" className="sm:col-span-2" hint="Recebe um POST JSON por evento (use para integrar WhatsApp, Home Assistant, n8n etc.)">
              {(id, hint) => <Input id={id} aria-describedby={hint} value={text("url")} onChange={(e) => set("url", e.target.value)} placeholder="https://" />}
            </Field>
            <Field label="Segredo de assinatura (HMAC)" hint={secretHint("secret") ?? "Enviado como X-CV-Signature"}>
              {(id, hint) => <Input id={id} aria-describedby={hint} type="password" value={text("secret")} onChange={(e) => set("secret", e.target.value)} autoComplete="off" />}
            </Field>
            <div className="flex items-end pb-2">
              <Checkbox checked={Boolean(config.includeSnapshot)} onChange={(v) => set("includeSnapshot", v)} label="Incluir imagem (base64)" />
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Gravidade mínima">
            {(id) => (
              <Select id={id} value={minSeverity} onChange={(e) => setMinSeverity(e.target.value as Channel["minSeverity"])}>
                <option value="info">Todas (inclui informativos)</option>
                <option value="warning">Atenção e críticos</option>
                <option value="critical">Somente críticos</option>
              </Select>
            )}
          </Field>
          <div className="flex items-end pb-2">
            <Switch checked={enabled} onChange={setEnabled} label="Canal ativo" />
          </div>
        </div>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Tipos de evento {eventTypes.length === 0 && <span className="text-muted">(nenhum marcado = todos)</span>}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {types.data?.map((t) => (
              <Checkbox key={t.id} label={t.label} checked={eventTypes.includes(t.id)} onChange={(v) => setEventTypes((s) => (v ? [...s, t.id] : s.filter((x) => x !== t.id)))} />
            ))}
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}

export function NotificationsTab() {
  const notify = useToast();
  const queryClient = useQueryClient();
  const channels = useQuery({ queryKey: ["channels"], queryFn: () => api.get<Channel[]>("/api/notifications/channels") });
  const deliveries = useQuery({ queryKey: ["deliveries"], queryFn: () => api.get<Delivery[]>("/api/notifications/deliveries", { limit: 50 }), refetchInterval: 15_000 });
  const settings = useQuery({ queryKey: ["notification-settings"], queryFn: () => api.get<{ cooldownSeconds: number; motionCooldownSeconds: number }>("/api/notifications/settings") });
  const [editing, setEditing] = useState<Channel | null>(null);
  const [open, setOpen] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [cooldowns, setCooldowns] = useState<{ cooldownSeconds: number; motionCooldownSeconds: number } | null>(null);

  useEffect(() => {
    if (settings.data) setCooldowns(settings.data);
  }, [settings.data]);

  const icon = (t: ChannelType) => (t === "email" ? <Mail className="size-4" /> : t === "telegram" ? <Send className="size-4" /> : <Webhook className="size-4" />);

  return (
    <div className="flex flex-col gap-5">
      <Card
        title="Canais de notificação"
        actions={
          <Button
            size="sm"
            variant="primary"
            icon={<Plus className="size-4" />}
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            Novo canal
          </Button>
        }
      >
        {channels.isLoading ? (
          <Spinner />
        ) : !channels.data?.length ? (
          <EmptyState title="Nenhum canal configurado" description="Alertas aparecem no painel em tempo real. Adicione e-mail, Telegram ou webhook para recebê-los fora do sistema." />
        ) : (
          <ul className="divide-y divide-border">
            {channels.data.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <span className="text-muted">{icon(c.type)}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{c.name}</p>
                  <p className="text-xs text-muted">
                    {TYPE_LABEL[c.type]} · {c.eventTypes.length ? `${c.eventTypes.length} tipos de evento` : "todos os eventos"} · gravidade mínima: {c.minSeverity}
                  </p>
                </div>
                {!c.enabled && <Badge>Desativado</Badge>}
                <Button
                  size="sm"
                  loading={testing === c.id}
                  onClick={async () => {
                    setTesting(c.id);
                    try {
                      await api.post(`/api/notifications/channels/${c.id}/test`);
                      notify("Mensagem de teste enviada", "success");
                    } catch (err) {
                      notify(errorMessage(err), "error");
                    } finally {
                      setTesting(null);
                      void deliveries.refetch();
                    }
                  }}
                >
                  Testar
                </Button>
                <IconButton
                  label={`Editar ${c.name}`}
                  onClick={() => {
                    setEditing(c);
                    setOpen(true);
                  }}
                >
                  <Pencil className="size-4" />
                </IconButton>
                <IconButton
                  label={`Excluir ${c.name}`}
                  onClick={async () => {
                    if (!window.confirm(`Excluir o canal "${c.name}"?`)) return;
                    await api.delete(`/api/notifications/channels/${c.id}`).catch((err) => notify(errorMessage(err), "error"));
                    await queryClient.invalidateQueries({ queryKey: ["channels"] });
                  }}
                >
                  <Trash2 className="size-4 text-danger" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {cooldowns && (
        <Card title="Controle de excesso de alertas">
          <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-3">
            <Field label="Intervalo mínimo entre alertas iguais (s)" hint="Mesmo tipo e mesma câmera">
              {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={0} max={3600} value={cooldowns.cooldownSeconds} onChange={(e) => setCooldowns({ ...cooldowns, cooldownSeconds: Number(e.target.value) })} />}
            </Field>
            <Field label="Intervalo entre alertas de movimento (s)" hint="Por câmera">
              {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={0} max={3600} value={cooldowns.motionCooldownSeconds} onChange={(e) => setCooldowns({ ...cooldowns, motionCooldownSeconds: Number(e.target.value) })} />}
            </Field>
            <Button
              className="mb-5 self-end"
              onClick={async () => {
                try {
                  await api.put("/api/notifications/settings", cooldowns);
                  notify("Intervalos salvos", "success");
                } catch (err) {
                  notify(errorMessage(err), "error");
                }
              }}
            >
              Salvar intervalos
            </Button>
          </div>
        </Card>
      )}

      <Card title="Últimos envios">
        {deliveries.isLoading ? (
          <Spinner />
        ) : (
          <Table>
            <thead>
              <tr>
                <th>Data</th>
                <th>Canal</th>
                <th>Evento</th>
                <th>Situação</th>
              </tr>
            </thead>
            <tbody>
              {!deliveries.data?.length && (
                <tr>
                  <td colSpan={4} className="text-muted">
                    Nenhum envio registrado.
                  </td>
                </tr>
              )}
              {deliveries.data?.map((d) => (
                <tr key={d.id}>
                  <td className="tabular text-xs whitespace-nowrap">{formatDateTime(d.createdAt)}</td>
                  <td>{d.channelName}</td>
                  <td className="text-xs">{d.eventId ? `#${d.eventId}` : "teste"}</td>
                  <td>
                    <Badge tone={d.status === "sent" ? "success" : d.status === "skipped" ? "neutral" : "danger"}>{d.status === "sent" ? "Enviado" : d.status === "skipped" ? "Agrupado" : "Falhou"}</Badge>
                    {d.error && d.error !== "teste" && <p className="mt-1 max-w-md text-xs text-muted">{d.error}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <ChannelDialog open={open} channel={editing} onClose={() => setOpen(false)} />
    </div>
  );
}

