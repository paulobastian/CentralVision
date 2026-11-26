import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { keys } from "../../api/queries";
import type { Camera } from "../../api/types";
import { useToast } from "../../components/toast";
import { Button, Dialog, ErrorBox, Field, IconButton, Input, Select, Spinner } from "../../components/ui";

type Range = { start: string; end: string };
type Schedule = Partial<Record<"0" | "1" | "2" | "3" | "4" | "5" | "6", Range[]>>;
type Policy = { mode: "off" | "continuous" | "motion" | "scheduled"; schedule: Schedule | null; retentionDays: number; preSeconds: number; postSeconds: number };

const DAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"] as const;

export function RecordingPolicyDialog({ camera, onClose }: { camera: Camera | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const notify = useToast();
  const [form, setForm] = useState<Policy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const policy = useQuery({
    queryKey: ["recording-policy", camera?.id],
    queryFn: () => api.get<Policy>(`/api/cameras/${camera!.id}/recording-policy`),
    enabled: Boolean(camera),
  });

  useEffect(() => {
    if (policy.data && camera) setForm({ ...policy.data, schedule: policy.data.schedule ?? {} });
    setError(null);
  }, [policy.data, camera]);

  const setRanges = (day: keyof Schedule, ranges: Range[]) => setForm((f) => (f ? { ...f, schedule: { ...f.schedule, [day]: ranges } } : f));

  const save = async () => {
    if (!form || !camera) return;
    setSaving(true);
    setError(null);
    try {
      await api.put(`/api/cameras/${camera.id}/recording-policy`, form);
      notify("Política de gravação salva", "success");
      await queryClient.invalidateQueries({ queryKey: keys.cameras });
      await policy.refetch();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={Boolean(camera)}
      onClose={onClose}
      title={`Gravação — ${camera?.name ?? ""}`}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={save} loading={saving} disabled={!form}>
            Salvar
          </Button>
        </>
      }
    >
      {!form ? (
        <Spinner />
      ) : (
        <div className="flex flex-col gap-5">
          {error && <ErrorBox message={error} />}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Modo de gravação">
              {(id) => (
                <Select id={id} value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as Policy["mode"] })}>
                  <option value="off">Desligada (apenas manual)</option>
                  <option value="continuous">Contínua (24 horas)</option>
                  <option value="motion">Por movimento (com pré e pós-evento)</option>
                  <option value="scheduled">Agendada por dia e horário</option>
                </Select>
              )}
            </Field>
            <Field label="Retenção (dias)" hint="Gravações mais antigas são excluídas automaticamente, exceto as protegidas">
              {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={1} max={3650} value={form.retentionDays} onChange={(e) => setForm({ ...form, retentionDays: Number(e.target.value) })} />}
            </Field>
            {form.mode === "motion" && (
              <>
                <Field label="Segundos antes do evento" hint="Até 120 s">
                  {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={0} max={120} value={form.preSeconds} onChange={(e) => setForm({ ...form, preSeconds: Number(e.target.value) })} />}
                </Field>
                <Field label="Segundos depois do evento" hint="Até 600 s">
                  {(id, hint) => <Input id={id} aria-describedby={hint} type="number" min={0} max={600} value={form.postSeconds} onChange={(e) => setForm({ ...form, postSeconds: Number(e.target.value) })} />}
                </Field>
                <p className="text-xs text-muted sm:col-span-2">
                  No modo por movimento a câmera grava continuamente em um buffer de 5 minutos, e só os trechos próximos de eventos de movimento são mantidos. Configure a detecção em Câmeras › Movimento.
                </p>
              </>
            )}
          </div>

          {form.mode === "scheduled" && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-semibold">Agenda semanal (horário do servidor)</legend>
              {DAYS.map((label, i) => {
                const day = String(i) as keyof Schedule;
                const ranges = form.schedule?.[day] ?? [];
                return (
                  <div key={day} className="flex flex-wrap items-center gap-2 border-b border-border py-2 last:border-0">
                    <span className="w-20 text-sm font-medium">{label}</span>
                    {ranges.length === 0 && <span className="text-xs text-muted">Sem gravação</span>}
                    {ranges.map((r, idx) => (
                      <div key={idx} className="flex items-center gap-1 rounded-lg bg-surface-2 p-1">
                        <Input
                          type="time"
                          aria-label={`${label}: início do intervalo ${idx + 1}`}
                          className="h-8 w-28"
                          value={r.start}
                          onChange={(e) => setRanges(day, ranges.map((x, j) => (j === idx ? { ...x, start: e.target.value } : x)))}
                        />
                        <span className="text-xs text-muted">até</span>
                        <Input
                          type="time"
                          aria-label={`${label}: fim do intervalo ${idx + 1}`}
                          className="h-8 w-28"
                          value={r.end}
                          onChange={(e) => setRanges(day, ranges.map((x, j) => (j === idx ? { ...x, end: e.target.value } : x)))}
                        />
                        <IconButton label="Remover intervalo" className="size-7" onClick={() => setRanges(day, ranges.filter((_, j) => j !== idx))}>
                          <X className="size-3.5" />
                        </IconButton>
                      </div>
                    ))}
                    <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => setRanges(day, [...ranges, { start: "08:00", end: "18:00" }])} disabled={ranges.length >= 6}>
                      Intervalo
                    </Button>
                  </div>
                );
              })}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setForm({ ...form, schedule: Object.fromEntries(["1", "2", "3", "4", "5"].map((d) => [d, [{ start: "08:00", end: "18:00" }]])) })}>
                  Dias úteis 08–18h
                </Button>
                <Button size="sm" onClick={() => setForm({ ...form, schedule: Object.fromEntries(["0", "1", "2", "3", "4", "5", "6"].map((d) => [d, [{ start: "19:00", end: "07:00" }]])) })}>
                  Todas as noites 19–07h
                </Button>
              </div>
            </fieldset>
          )}
        </div>
      )}
    </Dialog>
  );
}
