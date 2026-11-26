import { LockKeyhole } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { PasswordForm } from "../components/PasswordForm";
import { useToast } from "../components/toast";
import { Button } from "../components/ui";

export function ForcePasswordChangePage() {
  const { user, reloadUser, logout } = useAuth();
  const notify = useToast();
  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-sm">
        <div className="mb-5 flex items-start gap-3">
          <LockKeyhole className="mt-1 size-6 text-primary" aria-hidden />
          <div>
            <h1 className="text-lg font-semibold">Defina uma nova senha</h1>
            <p className="text-sm text-muted">
              Olá, {user?.name}. Por segurança, a senha temporária precisa ser trocada antes de continuar.
            </p>
          </div>
        </div>
        <PasswordForm
          submitLabel="Salvar e continuar"
          onDone={async () => {
            notify("Senha alterada com sucesso", "success");
            await reloadUser();
          }}
        />
        <Button variant="ghost" className="mt-2 w-full" onClick={() => void logout()}>
          Sair
        </Button>
      </div>
    </div>
  );
}
