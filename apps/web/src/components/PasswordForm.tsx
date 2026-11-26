import { useState, type FormEvent } from "react";
import { api, errorMessage } from "../api/client";
import { Button, ErrorBox, Field, Input } from "./ui";

export function passwordIssues(password: string): string[] {
  const issues: string[] = [];
  if (password.length < 10) issues.push("pelo menos 10 caracteres");
  if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) issues.push("letras e números");
  return issues;
}

export function PasswordForm({ onDone, submitLabel = "Alterar senha" }: { onDone: () => void; submitLabel?: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const issues = passwordIssues(next);
  const mismatch = confirm.length > 0 && confirm !== next;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (issues.length || mismatch) return;
    setLoading(true);
    setError(null);
    try {
      await api.post("/api/auth/change-password", { currentPassword: current, newPassword: next });
      setCurrent("");
      setNext("");
      setConfirm("");
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      {error && <ErrorBox message={error} />}
      <Field label="Senha atual">{(id) => <Input id={id} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
      <Field label="Nova senha" hint={next ? (issues.length ? `Falta: ${issues.join(" e ")}` : "Senha forte o suficiente") : "Mínimo de 10 caracteres, com letras e números"}>
        {(id, hint) => <Input id={id} type="password" autoComplete="new-password" aria-describedby={hint} value={next} onChange={(e) => setNext(e.target.value)} />}
      </Field>
      <Field label="Confirmar nova senha" error={mismatch ? "As senhas não coincidem" : undefined}>
        {(id, hint) => <Input id={id} type="password" autoComplete="new-password" aria-describedby={hint} aria-invalid={mismatch} value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
      </Field>
      <Button type="submit" variant="primary" loading={loading} disabled={!current || issues.length > 0 || confirm !== next}>
        {submitLabel}
      </Button>
    </form>
  );
}
