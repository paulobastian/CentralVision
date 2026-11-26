import { lazy, Suspense, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import type { Role } from "./api/types";
import { useAuth } from "./auth/AuthContext";
import { Layout } from "./components/Layout";
import { EmptyState, Spinner } from "./components/ui";
import { RealtimeProvider } from "./lib/realtime";
import { ForcePasswordChangePage } from "./pages/ForcePasswordChangePage";
import { LoginPage } from "./pages/LoginPage";

const HomePage = lazy(() => import("./pages/HomePage").then((m) => ({ default: m.HomePage })));
const LivePage = lazy(() => import("./pages/LivePage").then((m) => ({ default: m.LivePage })));
const CamerasPage = lazy(() => import("./pages/cameras/CamerasPage").then((m) => ({ default: m.CamerasPage })));
const EventsPage = lazy(() => import("./pages/EventsPage").then((m) => ({ default: m.EventsPage })));
const UsersPage = lazy(() => import("./pages/users/UsersPage").then((m) => ({ default: m.UsersPage })));
const ProfilePage = lazy(() => import("./pages/ProfilePage").then((m) => ({ default: m.ProfilePage })));
const RecordingsPage = lazy(() => import("./pages/recordings/RecordingsPage").then((m) => ({ default: m.RecordingsPage })));
const ReportsPage = lazy(() => import("./pages/ReportsPage").then((m) => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() => import("./pages/settings/SettingsPage").then((m) => ({ default: m.SettingsPage })));

function Protected({ children, roles }: { children: ReactNode; roles?: Role[] }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Spinner label="Verificando sessão…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (user.mustChangePassword) return <ForcePasswordChangePage />;
  if (roles && !roles.includes(user.role)) return <EmptyState title="Acesso negado" description="Seu perfil não tem permissão para acessar esta página." />;
  return <>{children}</>;
}

export function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<Spinner />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            element={
              <Protected>
                <RealtimeProvider>
                  <Layout />
                </RealtimeProvider>
              </Protected>
            }
          >
            <Route index element={<HomePage />} />
            <Route path="ao-vivo" element={<LivePage />} />
            <Route path="gravacoes" element={<RecordingsPage />} />
            <Route path="eventos" element={<EventsPage />} />
            <Route path="cameras" element={<CamerasPage />} />
            <Route
              path="relatorios"
              element={
                <Protected roles={["admin", "operator"]}>
                  <ReportsPage />
                </Protected>
              }
            />
            <Route
              path="usuarios"
              element={
                <Protected roles={["admin"]}>
                  <UsersPage />
                </Protected>
              }
            />
            <Route
              path="configuracoes"
              element={
                <Protected roles={["admin"]}>
                  <SettingsPage />
                </Protected>
              }
            />
            <Route path="perfil" element={<ProfilePage />} />
            <Route path="*" element={<EmptyState title="Página não encontrada" description="O endereço acessado não existe." />} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
