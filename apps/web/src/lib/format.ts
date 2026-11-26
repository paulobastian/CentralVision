const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium" });
const time = new Intl.DateTimeFormat("pt-BR", { timeStyle: "medium" });
const relative = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });

export const formatDateTime = (value: string | Date | null | undefined) => (value ? dateTime.format(new Date(value)) : "—");
export const formatTime = (value: string | Date) => time.format(new Date(value));

export function formatRelative(value: string | Date | null | undefined, now = Date.now()) {
  if (!value) return "nunca";
  const diff = (new Date(value).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return relative.format(Math.round(diff), "second");
  if (abs < 3600) return relative.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return relative.format(Math.round(diff / 3600), "hour");
  return relative.format(Math.round(diff / 86400), "day");
}

export function formatBytes(bytes: number | null | undefined) {
  if (bytes === null || bytes === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString("pt-BR", { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 })} ${units[i]}`;
}

export function formatDuration(ms: number) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}min` : m ? `${m}min ${String(sec).padStart(2, "0")}s` : `${sec}s`;
}

export const STATUS_LABEL: Record<string, string> = {
  online: "Online",
  offline: "Offline",
  error: "Com falha",
  unknown: "Conectando",
  disabled: "Desativada",
};

export const ROLE_LABEL: Record<string, string> = { admin: "Administrador", operator: "Operador", viewer: "Somente leitura" };

export const RECORDING_MODE_LABEL: Record<string, string> = {
  off: "Desligada",
  continuous: "Contínua",
  motion: "Por movimento",
  scheduled: "Agendada",
};
