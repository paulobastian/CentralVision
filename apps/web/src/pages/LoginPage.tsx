import { useRef, useState, type FormEvent } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { KeyRound, ShieldCheck } from "lucide-react";
import { errorMessage } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Button, ErrorBox, Field, Input } from "../components/ui";

export function LoginPage() {
  const { user, login } = useAuth();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const totpRef = useRef<HTMLInputElement>(null);

  if (user) return <Navigate to={(location.state as { from?: string } | null)?.from ?? "/"} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const result = await login(username, password, needTotp ? totp : undefined);
      if (result.status === "totp") {
        setNeedTotp(true);
        setTimeout(() => totpRef.current?.focus(), 0);
      }
    } catch (err) {
      setError(errorMessage(err));
      if (needTotp) setTotp("");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-bg p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <img src="/icon.svg" alt="" className="size-14" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Central Vision</h1>
            <p className="text-sm text-muted">Monitoramento de câmeras IP</p>
          </div>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-6 shadow-sm" noValidate>
          {error && <ErrorBox message={error} />}
          {!needTotp ? (
            <>
              <Field label="Usuário">
                {(id) => <Input id={id} autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} required maxLength={64} />}
              </Field>
              <Field label="Senha">
                {(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required maxLength={256} />}
              </Field>
              <Button type="submit" variant="primary" loading={loading} disabled={!username || !password} icon={<KeyRound className="size-4" />}>
                Entrar
              </Button>
            </>
          ) : (
            <>
              <div className="flex items-start gap-3 rounded-lg bg-primary-soft p-3 text-sm text-primary">
                <ShieldCheck className="mt-0.5 size-5 shrink-0" aria-hidden />
                <p>Digite o código de 6 dígitos do seu aplicativo autenticador.</p>
              </div>
              <Field label="Código de verificação">
                {(id) => (
                  <Input
                    id={id}
                    ref={totpRef}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    value={totp}
                    onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))}
                    className="text-center text-lg tracking-[0.4em]"
                  />
                )}
              </Field>
              <Button type="submit" variant="primary" loading={loading} disabled={totp.length !== 6}>
                Verificar
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setNeedTotp(false);
                  setTotp("");
                  setError(null);
                }}
              >
                Voltar
              </Button>
            </>
          )}
        </form>
        <p className="mt-4 text-center text-xs text-muted">Acesso restrito. Todas as tentativas são registradas.</p>
      </div>
    </div>
  );
}
