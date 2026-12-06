// hooks/useDashboardProfiles.ts
"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useSession } from "next-auth/react";
import type {
  DashboardProfileKind,
  DashboardProfileVisibility,
  IDashboardProfile,
  IDashboardWidgetRef,
} from "@/types/IDashboardProfile";

export interface CreateDashboardProfileInput {
  name: string;
  kind: DashboardProfileKind;
  visibility: DashboardProfileVisibility;
  layout: IDashboardWidgetRef[];
  tv?: {
    teamId?: string | null;
    refreshSec?: number;
    cycleTeams?: boolean;
  };
}

export interface UseDashboardProfilesResult {
  profiles: IDashboardProfile[];
  loading: boolean;
  /** Força refetch do servidor. */
  refresh: () => Promise<void>;
  favorite: (id: string) => Promise<void>;
  updateLayout: (id: string, layout: IDashboardWidgetRef[]) => Promise<void>;
  create: (input: CreateDashboardProfileInput) => Promise<IDashboardProfile>;
  /** Remove um perfil e invalida o cache global. */
  remove: (id: string) => Promise<void>;
}

// ============================================================
// Store singleton — compartilhado entre TODAS as instâncias do hook.
// ============================================================
let profilesCache: IDashboardProfile[] = [];
let loadingCache = false;
let loadedKey: string | null = null;
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;

const SERVER_PROFILES_SNAPSHOT: IDashboardProfile[] = [];
const SERVER_LOADING_SNAPSHOT = true;

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getProfilesSnapshot(): IDashboardProfile[] {
  return profilesCache;
}

function getLoadingSnapshot(): boolean {
  return loadingCache;
}

function getServerProfilesSnapshot(): IDashboardProfile[] {
  return SERVER_PROFILES_SNAPSHOT;
}

function getServerLoadingSnapshot(): boolean {
  return SERVER_LOADING_SNAPSHOT;
}

function resetProfilesCache() {
  if (profilesCache.length === 0 && !loadingCache && loadedKey === null) return;
  profilesCache = [];
  loadingCache = false;
  loadedKey = null;
  emit();
}

/**
 * Refetch dos perfis. Coalescido: chamadas concorrentes reaproveitam
 * o mesmo request in-flight. Só marca `loadedKey` quando `res.ok`,
 * permitindo retry automático se a sessão ainda não estava pronta.
 */
async function fetchProfiles(sessionKey?: string | null): Promise<void> {
  if (inflight) return inflight;

  loadingCache = true;
  emit();

  inflight = fetch("/api/dashboard-profiles", { cache: "no-store" })
    .then(async (r) => {
      if (!r.ok) {
        loadedKey = null;
        return;
      }
      const json = (await r.json()) as { data?: IDashboardProfile[] };
      profilesCache = Array.isArray(json.data) ? json.data : [];
      if (sessionKey) loadedKey = sessionKey;
    })
    .catch(() => {
      loadedKey = null;
    })
    .finally(() => {
      loadingCache = false;
      inflight = null;
      emit();
    });

  return inflight;
}

// ============================================================
// Hook público
// ============================================================
export function useDashboardProfiles(): UseDashboardProfilesResult {
  const { data: session, status } = useSession();
  const profiles = useSyncExternalStore(
    subscribe,
    getProfilesSnapshot,
    getServerProfilesSnapshot,
  );
  const loading = useSyncExternalStore(
    subscribe,
    getLoadingSnapshot,
    getServerLoadingSnapshot,
  );

  const userSub = session?.user?.sub ?? "";
  const tenantId = session?.user?.tenantId ?? "";
  const sessionKey =
    status === "authenticated" && userSub ? `${userSub}:${tenantId}` : null;

  useEffect(() => {
    if (status === "unauthenticated") {
      resetProfilesCache();
      return;
    }
    if (status === "authenticated" && sessionKey && loadedKey !== sessionKey) {
      void fetchProfiles(sessionKey);
    }
  }, [status, sessionKey]);

  const refresh = useCallback(async () => {
    await fetchProfiles(sessionKey);
  }, [sessionKey]);

  const favorite = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/dashboard-profiles/${id}/favorite`, {
        method: "PUT",
      });
      if (!res.ok) return;
      await fetchProfiles(sessionKey);
    },
    [sessionKey],
  );

  const updateLayout = useCallback(
    async (id: string, layout: IDashboardWidgetRef[]) => {
      const res = await fetch(`/api/dashboard-profiles/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ layout }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao salvar layout no perfil.");
      }
      await fetchProfiles(sessionKey);
    },
    [sessionKey],
  );

  const create = useCallback(
    async (input: CreateDashboardProfileInput): Promise<IDashboardProfile> => {
      const res = await fetch("/api/dashboard-profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Erro ao criar perfil.");
      }
      await fetchProfiles(sessionKey);
      return data as IDashboardProfile;
    },
    [sessionKey],
  );

  const remove = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/dashboard-profiles/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erro ao remover perfil.");
      }
      await fetchProfiles(sessionKey);
    },
    [sessionKey],
  );

  return { profiles, loading, refresh, favorite, updateLayout, create, remove };
}
