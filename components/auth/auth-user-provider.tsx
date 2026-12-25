"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiClientError, apiRequest } from "@/lib/api-client";
import type { AuthUser, AuthUserProfile } from "@/lib/auth-user";

type AuthUserContextValue = {
  user: AuthUser | null;
  loading: boolean;
  error: string;
  refresh: () => void;
  updateProfile: (profile: AuthUserProfile) => void;
};

const AuthUserContext = createContext<AuthUserContextValue | null>(null);

/**
 * Loads the authenticated account once per protected layout and shares it
 * with the shell (sidebar, header, profile) so every surface renders the
 * same real user details instead of hard-coded placeholders.
 */
export function AuthUserProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<AuthUser>("auth/me", {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setUser(result);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(
        cause instanceof ApiClientError
          ? cause.message
          : cause instanceof Error && cause.message
            ? cause.message
            : "Could not load your account details.",
      );
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    return () => controllerRef.current?.abort();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  const updateProfile = useCallback((profile: AuthUserProfile) => {
    setUser((current) =>
      current
        ? {
            ...current,
            profile: { ...(current.profile ?? {}), ...profile },
          }
        : current,
    );
  }, []);

  const value = useMemo<AuthUserContextValue>(
    () => ({ user, loading, error, refresh, updateProfile }),
    [user, loading, error, refresh, updateProfile],
  );

  return (
    <AuthUserContext.Provider value={value}>{children}</AuthUserContext.Provider>
  );
}

export function useAuthUser(): AuthUserContextValue {
  const context = useContext(AuthUserContext);
  if (!context) {
    throw new Error("useAuthUser must be used within an AuthUserProvider");
  }
  return context;
}
