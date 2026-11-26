import { useState, type ComponentType } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  BarChart3,
  Bell,
  Cctv,
  Film,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  MonitorPlay,
  Settings,
  Sun,
  UserCircle,
  Users,
  X,
} from "lucide-react";
import { useEventsSummary } from "../api/queries";
import type { Role } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ROLE_LABEL } from "../lib/format";
import { useNow, useOnline, useTheme } from "../lib/hooks";
import { useRealtime } from "../lib/realtime";
import { cx, IconButton } from "./ui";

type NavItem = { to: string; label: string; icon: ComponentType<{ className?: string }>; roles?: Role[]; badge?: number };

export function Layout() {
  const { user, logout } = useAuth();
  const { dark, toggle } = useTheme();
  const { connected, serverOffsetMs } = useRealtime();
  const now = useNow(1000, serverOffsetMs);
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const summary = useEventsSummary();
  const online = useOnline();

  const nav: NavItem[] = [
    { to: "/", label: "Painel", icon: LayoutDashboard },
    { to: "/ao-vivo", label: "Ao vivo", icon: MonitorPlay },
    { to: "/gravacoes", label: "Gravações", icon: Film },
    { to: "/eventos", label: "Eventos", icon: Bell, badge: summary.data?.unacknowledged },
    { to: "/cameras", label: "Câmeras", icon: Cctv },
    { to: "/relatorios", label: "Relatórios", icon: BarChart3, roles: ["admin", "operator"] },
    { to: "/usuarios", label: "Usuários", icon: Users, roles: ["admin"] },
    { to: "/configuracoes", label: "Configurações", icon: Settings, roles: ["admin"] },
  ];
  const visible = nav.filter((n) => !n.roles || (user && n.roles.includes(user.role)));
  const immersive = location.pathname === "/ao-vivo";

  return (
    <div className="flex h-full">
      <a href="#conteudo" className="sr-only-focusable fixed top-2 left-2 z-50 rounded bg-primary px-3 py-2 text-primary-fg">
        Pular para o conteúdo
      </a>

      {open && <div className="fixed inset-0 z-30 bg-black/50 lg:hidden" onClick={() => setOpen(false)} aria-hidden />}

      <aside
        className={cx(
          "fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-border bg-surface transition-transform lg:static lg:translate-x-0",
          open ? "translate-x-0" : "-translate-x-full",
        )}
        aria-label="Menu principal"
      >
        <div className="flex h-14 items-center justify-between gap-2 border-b border-border px-4">
          <div className="flex items-center gap-2">
            <img src="/icon.svg" alt="" className="size-7" />
            <span className="font-semibold tracking-tight">Central Vision</span>
          </div>
          <IconButton label="Fechar menu" className="lg:hidden" onClick={() => setOpen(false)}>
            <X className="size-4" />
          </IconButton>
        </div>
        <nav className="flex-1 overflow-y-auto p-3">
          <ul className="flex flex-col gap-1">
            {visible.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.to === "/"}
                  onClick={() => setOpen(false)}
                  className={({ isActive }) =>
                    cx("flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition", isActive ? "bg-primary-soft text-primary" : "text-muted hover:bg-surface-2 hover:text-text")
                  }
                >
                  <item.icon className="size-4.5" aria-hidden />
                  <span className="flex-1">{item.label}</span>
                  {item.badge ? (
                    <span className="rounded-full bg-danger px-1.5 text-xs font-semibold text-white" aria-label={`${item.badge} pendentes`}>
                      {item.badge > 99 ? "99+" : item.badge}
                    </span>
                  ) : null}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="border-t border-border p-3">
          <NavLink to="/perfil" onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-surface-2">
            <UserCircle className="size-8 text-muted" aria-hidden />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{user?.name}</p>
              <p className="truncate text-xs text-muted">{user ? ROLE_LABEL[user.role] : ""}</p>
            </div>
          </NavLink>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 lg:px-5">
          <IconButton label="Abrir menu" className="lg:hidden" onClick={() => setOpen(true)}>
            <Menu className="size-5" />
          </IconButton>
          <div className="flex-1" />
          <span className="hidden items-center gap-2 text-xs text-muted sm:flex" title={connected ? "Atualizações em tempo real ativas" : "Sem conexão em tempo real — tentando reconectar"}>
            <span className={cx("size-2 rounded-full", connected ? "bg-success" : "animate-pulse bg-warning")} aria-hidden />
            {connected ? "Tempo real" : "Reconectando…"}
          </span>
          <time className="tabular hidden text-sm text-muted md:block" dateTime={new Date(now).toISOString()}>
            {new Date(now).toLocaleString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </time>
          <IconButton label={dark ? "Usar tema claro" : "Usar tema escuro"} onClick={toggle}>
            {dark ? <Sun className="size-4.5" /> : <Moon className="size-4.5" />}
          </IconButton>
          <IconButton label="Sair" onClick={() => void logout()}>
            <LogOut className="size-4.5" />
          </IconButton>
        </header>
        {!online && (
          <div role="alert" className="bg-warning px-4 py-1.5 text-center text-sm font-medium text-black">
            Sem conexão com a internet/rede. As imagens e alertas serão retomados automaticamente.
          </div>
        )}
        <main id="conteudo" className={cx("min-h-0 flex-1 overflow-y-auto", immersive ? "p-2 sm:p-3" : "p-4 lg:p-6")} tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
