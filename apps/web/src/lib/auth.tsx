"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type AppRole = "candidate" | "employer" | "admin" | "support";
export type AuthUser = { id: string; email: string; role: AppRole; roles: AppRole[] };
type AuthContextValue = {
  user: AuthUser | null;
  accessToken: string | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  activateRole: (role: "candidate" | "employer", fullName?: string) => Promise<void>;
  logout: () => Promise<void>;
};

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSession = useCallback(async () => {
    const response = await fetch(API + "/auth/refresh", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    });
    if (!response.ok) throw new Error("نشست منقضی شده است.");
    const refreshed = await response.json() as { accessToken: string };
    const me = await fetch(API + "/auth/me", {
      headers: { Authorization: "Bearer " + refreshed.accessToken },
      credentials: "include",
    });
    if (!me.ok) throw new Error("بازیابی نشست ناموفق بود.");
    const current = await me.json() as AuthUser;
    setAccessToken(refreshed.accessToken);
    setUser(current);
  }, []);

  const loadSession = useCallback(async () => {
    try {
      await refreshSession();
    } catch {
      setAccessToken(null);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [refreshSession]);

  useEffect(() => { void Promise.resolve().then(loadSession); }, [loadSession]);

  useEffect(() => {
    if (!user || !accessToken) return;
    const timer = window.setTimeout(() => {
      void refreshSession().catch(() => {
        setAccessToken(null);
        setUser(null);
      });
    }, 12 * 60 * 1000);
    return () => window.clearTimeout(timer);
  }, [user, accessToken, refreshSession]);

  const login = useCallback(async (email: string, password: string) => {
    const response = await fetch(API + "/auth/login", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await response.json() as { message?: string; accessToken?: string; user?: AuthUser };
    if (!response.ok || !data.accessToken || !data.user) {
      throw new Error(data.message ?? "ورود انجام نشد. اطلاعات را بررسی کنید.");
    }
    setAccessToken(data.accessToken);
    setUser(data.user);
  }, []);

  const activateRole = useCallback(async (role: "candidate" | "employer", fullName?: string) => {
    if (!accessToken) throw new Error("برای تغییر نقش ابتدا وارد حساب شوید.");
    const response = await fetch(API + "/auth/activate-role", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + accessToken,
      },
      body: JSON.stringify({ role, ...(fullName?.trim() ? { fullName: fullName.trim() } : {}) }),
    });
    const data = await response.json() as { message?: string; accessToken?: string; user?: AuthUser };
    if (!response.ok || !data.accessToken || !data.user) {
      throw new Error(data.message ?? "تغییر نقش انجام نشد. دوباره وارد شوید و تلاش کنید.");
    }
    setAccessToken(data.accessToken);
    setUser(data.user);
  }, [accessToken]);

  const logout = useCallback(async () => {
    try {
      await fetch(API + "/auth/logout", { method: "POST", credentials: "include" });
    } catch {
      // Local auth state is cleared even if the network is unavailable.
    } finally {
      setAccessToken(null);
      setUser(null);
    }
  }, []);

  const value = useMemo(() => ({ user, accessToken, loading, login, activateRole, logout }), [user, accessToken, loading, login, activateRole, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
