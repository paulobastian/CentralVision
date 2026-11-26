import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError, hasSessionHint, onSessionLost, refreshSession, setAccessToken } from "../api/client";
import type { Role, User } from "../api/types";

type LoginResult = { status: "ok" } | { status: "totp" };

type AuthState = {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string, totpCode?: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  reloadUser: () => Promise<void>;
  hasRole: (...roles: Role[]) => boolean;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  const reloadUser = useCallback(async () => {
    setUser(await api.get<User>("/api/auth/me"));
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (hasSessionHint() && (await refreshSession())) await reloadUser();
      } catch {
        setUser(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadUser]);

  useEffect(
    () =>
      onSessionLost(() => {
        setAccessToken(null);
        setUser(null);
        queryClient.clear();
      }),
    [queryClient],
  );

  const login = useCallback(async (username: string, password: string, totpCode?: string): Promise<LoginResult> => {
    try {
      const data = await api.post<{ accessToken: string; expiresIn: number; user: User }>("/api/auth/login", { username, password, totpCode });
      setAccessToken(data.accessToken, data.expiresIn);
      setUser(data.user);
      return { status: "ok" };
    } catch (err) {
      if (err instanceof ApiError && err.code === "TOTP_REQUIRED") return { status: "totp" };
      throw err;
    }
  }, []);

  const logout = useCallback(async () => {
    await api.post("/api/auth/logout").catch(() => undefined);
    setAccessToken(null);
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  const value = useMemo<AuthState>(
    () => ({ user, loading, login, logout, reloadUser, hasRole: (...roles) => Boolean(user && roles.includes(user.role)) }),
    [user, loading, login, logout, reloadUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth fora do AuthProvider");
  return ctx;
}
