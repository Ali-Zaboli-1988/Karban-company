"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type AppRole = "candidate" | "employer" | "admin" | "support";
export type AuthUser = { id: string; email: string; role: AppRole; roles: AppRole[]; status?: 'active' | 'suspended' | 'deletion_pending' };
export type LoginOutcome =
  | { kind: "authenticated" }
  | { kind: "mfa_setup"; challengeToken: string }
  | { kind: "mfa_verify"; challengeToken: string };

export type MfaSetupInfo = {
  secret: string;
  otpauthUri: string;
  expiresInSeconds: number;
};

type AuthContextValue = {
  user: AuthUser | null;
  accessToken: string | null;
  loading: boolean;
  refreshCurrentUser: () => Promise<void>;
  login: (email: string, password: string) => Promise<LoginOutcome>;
  beginMfaSetup: (challengeToken: string) => Promise<MfaSetupInfo>;
  completeMfaSetup: (challengeToken: string, code: string) => Promise<string[]>;
  verifyMfa: (challengeToken: string, input: { code?: string; recoveryCode?: string }) => Promise<void>;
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
    const authHeaders = { Authorization: "Bearer " + refreshed.accessToken };
    const me = await fetch(API + "/auth/me", { headers: authHeaders, credentials: "include" });
    let current: AuthUser;
    if (me.ok) {
      current = await me.json() as AuthUser;
    } else {
      const appealMe = await fetch(API + "/auth/appeal-me", { headers: authHeaders, credentials: "include" });
      if (!appealMe.ok) throw new Error("بازیابی نشست ناموفق بود.");
      current = await appealMe.json() as AuthUser;
    }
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
    if (user?.status === 'suspended' && window.location.pathname !== '/appeals') {
      window.location.replace('/appeals');
    }
  }, [user]);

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

  const login = useCallback(async (email: string, password: string): Promise<LoginOutcome> => {
    const response = await fetch(API + "/auth/login", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await response.json() as {
      message?: string;
      accessToken?: string;
      user?: AuthUser;
      mfaRequired?: boolean;
      mfaSetupRequired?: boolean;
      challengeToken?: string;
    };
    if (!response.ok) {
      throw new Error(data.message ?? "ورود انجام نشد. اطلاعات را بررسی کنید.");
    }
    if (data.mfaRequired) {
      if (!data.challengeToken) throw new Error("پاسخ مرحله دوم ورود معتبر نیست.");
      return {
        kind: data.mfaSetupRequired ? "mfa_setup" : "mfa_verify",
        challengeToken: data.challengeToken,
      };
    }
    if (!data.accessToken || !data.user) {
      throw new Error(data.message ?? "پاسخ ورود معتبر نیست.");
    }
    setAccessToken(data.accessToken);
    setUser(data.user);
    return { kind: "authenticated" };
  }, []);

  const beginMfaSetup = useCallback(async (challengeToken: string): Promise<MfaSetupInfo> => {
    const response = await fetch(API + "/auth/mfa/setup", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeToken }),
    });
    const data = await response.json() as MfaSetupInfo & { message?: string };
    if (!response.ok || !data.secret || !data.otpauthUri) {
      throw new Error(data.message ?? "راه‌اندازی MFA انجام نشد.");
    }
    return data;
  }, []);

  const completeMfaSetup = useCallback(async (challengeToken: string, code: string): Promise<string[]> => {
    const response = await fetch(API + "/auth/mfa/enable", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeToken, code }),
    });
    const data = await response.json() as {
      message?: string;
      accessToken?: string;
      user?: AuthUser;
      recoveryCodes?: string[];
    };
    if (!response.ok || !data.accessToken || !data.user || !data.recoveryCodes) {
      throw new Error(data.message ?? "فعال‌سازی MFA انجام نشد.");
    }
    setAccessToken(data.accessToken);
    setUser(data.user);
    return data.recoveryCodes;
  }, []);

  const verifyMfa = useCallback(async (
    challengeToken: string,
    input: { code?: string; recoveryCode?: string },
  ): Promise<void> => {
    const response = await fetch(API + "/auth/mfa/verify", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeToken, ...input }),
    });
    const data = await response.json() as {
      message?: string;
      accessToken?: string;
      user?: AuthUser;
    };
    if (!response.ok || !data.accessToken || !data.user) {
      throw new Error(data.message ?? "تأیید MFA انجام نشد.");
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

  const value = useMemo(() => ({
    user,
    accessToken,
    loading,
    refreshCurrentUser: refreshSession,
    login,
    beginMfaSetup,
    completeMfaSetup,
    verifyMfa,
    activateRole,
    logout,
  }), [
    user,
    accessToken,
    loading,
    refreshSession,
    login,
    beginMfaSetup,
    completeMfaSetup,
    verifyMfa,
    activateRole,
    logout,
  ]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
