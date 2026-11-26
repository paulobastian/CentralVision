import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { keys, useGroups } from "../../api/queries";
import type { CameraGroup } from "../../api/types";
import { useToast } from "../../components/toast";
import { Button, Dialog, ErrorBox, Field, IconButton, Input } from "../../components/ui";

export function GroupsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const groups = useGroups();
  const queryClient = useQueryClient();
  const notify = useToast();
  const [editing, setEditing] = useState<CameraGroup | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [color, setColor] = useState("#3b82f6");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const reset = () => {
    setEditing(null);
    setName("");
    setDescription("");
    setColor("#3b82f6");
    setError(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const body = { name, description: description || null, color };
      if (editing) await api.patch(`/api/groups/${editing.id}`, body);
      else await api.post("/api/groups", body);
      await queryClient.invalidateQueries({ queryKey: keys.groups });
      notify(editing ? "Grupo atualizado" : "Grupo criado", "success");
      reset();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (g: CameraGroup) => {
    if (!window.confirm(`Excluir o grupo "${g.name}"? As câmeras ficarão sem grupo.`)) return;
    try {
      await api.delete(`/api/groups/${g.id}`);
      await queryClient.invalidateQueries({ queryKey: keys.groups });
      await queryClient.invalidateQueries({ queryKey: keys.cameras });
      notify("Grupo excluído", "success");
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  };

  return (
    <Dialog open={open} onClose={() => { reset(); onClose(); }} title="Grupos de câmeras" size="md">
      <div className="flex flex-col gap-5">
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {groups.data?.length === 0 && <li className="p-3 text-sm text-muted">Nenhum grupo cadastrado.</li>}
          {groups.data?.map((g) => (
            <li key={g.id} className="flex items-center gap-3 p-3">
              <span className="size-3 rounded-full" style={{ background: g.color }} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{g.name}</p>
                {g.description && <p className="truncate text-xs text-muted">{g.description}</p>}
              </div>
              <IconButton
                label={`Editar ${g.name}`}
                onClick={() => {
                  setEditing(g);
                  setName(g.name);
                  setDescription(g.description ?? "");
                  setColor(g.color);
                }}
              >
                <Pencil className="size-4" />
              </IconButton>
              <IconButton label={`Excluir ${g.name}`} onClick={() => void remove(g)}>
                <Trash2 className="size-4 text-danger" />
              </IconButton>
            </li>
          ))}
        </ul>

        <div className="flex flex-col gap-3 rounded-lg border border-border p-3">
          <p className="text-sm font-semibold">{editing ? `Editar "${editing.name}"` : "Novo grupo"}</p>
          {error && <ErrorBox message={error} />}
          <div className="grid grid-cols-[1fr_auto] gap-3">
            <Field label="Nome">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />}</Field>
            <Field label="Cor">{(id) => <input id={id} type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-10 w-14 rounded-lg border border-border bg-surface" />}</Field>
          </div>
          <Field label="Descrição">{(id) => <Input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={255} />}</Field>
          <div className="flex justify-end gap-2">
            {editing && (
              <Button variant="ghost" onClick={reset}>
                Cancelar edição
              </Button>
            )}
            <Button variant="primary" onClick={save} loading={saving} disabled={!name.trim()} icon={editing ? undefined : <Plus className="size-4" />}>
              {editing ? "Salvar grupo" : "Adicionar grupo"}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
