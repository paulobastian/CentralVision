import { useSearchParams } from "react-router-dom";
import { Activity, Bell, DatabaseBackup, FileText, ScrollText } from "lucide-react";
import { cx, PageHeader } from "../../components/ui";
import { BackupTab } from "./BackupTab";
import { AuditTab, LogsTab } from "./LogsTab";
import { NotificationsTab } from "./NotificationsTab";
import { SystemTab } from "./SystemTab";

const TABS = [
  { id: "sistema", label: "Sistema", icon: Activity, Component: SystemTab },
  { id: "notificacoes", label: "Notificações", icon: Bell, Component: NotificationsTab },
  { id: "backup", label: "Backup", icon: DatabaseBackup, Component: BackupTab },
  { id: "logs", label: "Logs", icon: ScrollText, Component: LogsTab },
  { id: "auditoria", label: "Auditoria", icon: FileText, Component: AuditTab },
] as const;

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const active = TABS.find((t) => t.id === params.get("aba")) ?? TABS[0];
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Configurações" description="Administração do sistema" />
      <div role="tablist" aria-label="Seções de configuração" className="mb-5 flex flex-wrap gap-1 border-b border-border">
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            role="tab"
            type="button"
            aria-selected={active.id === t.id}
            aria-controls="settings-panel"
            onClick={() => setParams({ aba: t.id })}
            className={cx("-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium", active.id === t.id ? "border-primary text-primary" : "border-transparent text-muted hover:text-text")}
          >
            <t.icon className="size-4" aria-hidden />
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="settings-panel" aria-labelledby={`tab-${active.id}`}>
        <active.Component />
      </div>
    </div>
  );
}
