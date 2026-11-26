import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck, ShieldOff } from "lucide-react";
import { api, errorMessage } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { PasswordForm } from "../components/PasswordForm";
import { useToast } from "../components/toast";
import { Badge, Button, Card, ErrorBox, Field, Input, PageHeader, Spinner } from "../components/ui";
import { formatDateTime, ROLE_LABEL } from "../lib/format";

function TwoFactorCard() {
  const { user, reloadUser } = useAuth();
  const notify = useToast();
  const [setup, setSetup] = useState<{ secret: string; qrCodeDataUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setLoading(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card title="Verificação em duas etapas (2FA)">
      <div className="flex flex-col gap-4 text-sm">
        {error && <ErrorBox message={error} />}
        {user?.totpEnabled ? (
          <>
            <p className="flex items-center gap-2 text-success">
              <ShieldCheck className="size-4" aria-hidden /> Ativada. Seu login exige o código do aplicativo autenticador.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Senha atual">{(id) => <Input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />}</Field>
              <Field label="Código atual">{(id) => <Input id={id} inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />}</Field>
            </div>
            <Button
              variant="danger"
              icon={<ShieldOff className="size-4" />}
              loading={loading}
              disabled={!password || code.length !== 6}
              onClick={() =>
                run(async () => {
                  await api.post("/api/auth/totp/disable", { password, code });
                  setPassword("");
                  setCode("");
                  await reloadUser();
                  notify("Verificação em duas etapas desativada", "success");
                })
              }
            >
              Desativar 2FA
            </Button>
          </>
        ) : setup ? (
          <>
            <p>1. Escaneie o QR code com Google Authenticator, Microsoft Authenticator, Authy ou similar.</p>
            <img src={setup.qrCodeDataUrl} alt="QR code para configurar o aplicativo autenticador" className="size-44 self-center rounded-lg bg-white p-2" />
            <p className="text-xs text-muted">
              Ou digite a chave manualmente: <code className="font-semibold break-all select-all">{setup.secret}</code>
            </p>
            <p>2. Informe o código de 6 dígitos gerado pelo aplicativo:</p>
            <div className="flex gap-2">
              <Input aria-label="Código de verificação" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className="max-w-40 text-center tracking-[0.3em]" />
              <Button
                variant="primary"
                loading={loading}
                disabled={code.length !== 6}
                onClick={() =>
                  run(async () => {
                    await api.post("/api/auth/totp/enable", { code });
                    setSetup(null);
                    setCode("");
                    await reloadUser();
                    notify("Verificação em duas etapas ativada", "success");
                  })
                }
              >
                Ativar
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-muted">Proteja sua conta exigindo um código temporário do celular além da senha.</p>
            <Button variant="primary" icon={<ShieldCheck className="size-4" />} loading={loading} onClick={() => run(async () => setSetup(await api.post("/api/auth/totp/setup")))} className="self-start">
              Configurar 2FA
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}

export function ProfilePage() {
  const { user } = useAuth();
  const notify = useToast();
  const sessions = useQuery({
    queryKey: ["sessions"],
    queryFn: () => api.get<{ id: string; ip: string | null; userAgent: string | null; createdAt: string; lastUsedAt: string; current: boolean }[]>("/api/auth/sessions"),
  });

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Meu perfil" description={`${user?.name} · ${user?.username} · ${user ? ROLE_LABEL[user.role] : ""}`} />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card title="Alterar senha">
          <PasswordForm onDone={() => notify("Senha alterada. Outras sessões foram encerradas.", "success")} />
        </Card>
        <TwoFactorCard />
        <Card title="Sessões ativas" className="lg:col-span-2">
          {sessions.isLoading ? (
            <Spinner />
          ) : (
            <ul className="divide-y divide-border">
              {sessions.data?.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate">{s.userAgent ?? "Navegador desconhecido"}</p>
                    <p className="text-xs text-muted">
                      IP {s.ip ?? "—"} · desde {formatDateTime(s.createdAt)} · último uso {formatDateTime(s.lastUsedAt)}
                    </p>
                  </div>
                  {s.current && <Badge tone="success">Esta sessão</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
