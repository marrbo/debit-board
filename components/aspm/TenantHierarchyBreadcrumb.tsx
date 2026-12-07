"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, Building2, Users, FolderKanban, GitBranch } from "lucide-react";
import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { useTeam } from "@/hooks/useLocalSettings";
import { useTeams } from "@/hooks/useTeams";

const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

export interface TenantHierarchyBreadcrumbProps {
  projectName?: string | null;
  repositoryName?: string | null;
}

/**
 * Breadcrumb acessível da hierarquia ASPM (`Tenant > Team > Project > Repository`).
 */
export default function TenantHierarchyBreadcrumb({
  projectName,
  repositoryName,
}: TenantHierarchyBreadcrumbProps) {
  const { data: session } = useSession();
  const searchParams = useSearchParams();
  const [teamId] = useTeam();
  const { teams } = useTeams();
  const [resolvedTenantName, setResolvedTenantName] = useState<string | null>(
    null,
  );

  const activeTenantId = session?.user?.tenantId;

  useEffect(() => {
    if (!activeTenantId) return;
    let cancelled = false;

    fetch("/api/tenants")
      .then((res) => res.json())
      .then((json) => {
        if (cancelled || !Array.isArray(json?.data)) return;
        const match = (
          json.data as Array<{ _id?: string; uuid?: string; name?: string }>
        ).find((t) => t._id === activeTenantId || t.uuid === activeTenantId);
        if (match?.name) {
          setResolvedTenantName(match.name);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeTenantId]);

  const rawOrg = session?.user?.organization;
  const safeOrg =
    typeof rawOrg === "string" && rawOrg.trim() && !OBJECT_ID_RE.test(rawOrg.trim())
      ? rawOrg.trim()
      : null;

  const tenantLabel = resolvedTenantName || safeOrg || "Tenant";

  const activeTeam = teams.find((t) => t._id === teamId);
  const teamLabel = activeTeam
    ? activeTeam.isGlobal
      ? "Todos os times"
      : activeTeam.name
    : "Todos os times";

  const resolvedProject = projectName || searchParams.get("project");
  const resolvedRepo = repositoryName || searchParams.get("repository");

  return (
    <nav
      aria-label="Hierarquia ASPM"
      className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-muted mt-1"
    >
      <Link
        href="/settings/admin"
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-elevated/60 hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand transition-colors"
      >
        <Building2 className="w-3 h-3 text-brand" aria-hidden="true" />
        <span>{tenantLabel}</span>
      </Link>

      <ChevronRight className="w-3 h-3 opacity-50" aria-hidden="true" />

      <Link
        href="/settings/teams"
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-elevated/60 hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand transition-colors"
      >
        <Users className="w-3 h-3 text-info" aria-hidden="true" />
        <span>{teamLabel}</span>
      </Link>

      {resolvedProject && (
        <>
          <ChevronRight className="w-3 h-3 opacity-50" aria-hidden="true" />
          <Link
            href="/projects"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-elevated/60 hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand transition-colors"
          >
            <FolderKanban className="w-3 h-3 text-warning" aria-hidden="true" />
            <span>{resolvedProject}</span>
          </Link>
        </>
      )}

      {resolvedRepo && (
        <>
          <ChevronRight className="w-3 h-3 opacity-50" aria-hidden="true" />
          <Link
            href="/settings/repositories"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-elevated/60 hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand transition-colors"
          >
            <GitBranch className="w-3 h-3 text-success" aria-hidden="true" />
            <span>{resolvedRepo}</span>
          </Link>
        </>
      )}
    </nav>
  );
}
