// app/projects/page.tsx
"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { RefreshCw, FolderPlus } from "lucide-react";
import PageHeader from "@/components/PageHeader/Header";
import HeaderActions from "@/components/PageHeader/HeaderActions";
import { DataTable, type Column } from "@/components/DataTable";
import { projectColumns } from "@/components/dashboard/projectColumns";
import ProjectDrawer from "@/components/ProjectDrawer";
import BulkAssignTeamModal from "@/components/BulkAssignTeamModal";
import TeamSelector from "@/components/TeamSelector";
import RangeSelector from "@/components/RangeSelector";
import Loading from "@/components/Loading";
import { useTeam } from "@/hooks/useLocalSettings";
import { useTeams } from "@/hooks/useTeams";
import { useRangeState } from "@/hooks/useRangeState";
import type { IProject } from "@/types/IProject";

interface MergedProject {
  _id: string;
  name: string;
  repositoryCount?: number;
  observationSeverityCounts?: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  riskScore?: number;
  scans?: number;
  [key: string]: unknown;
}

function ProjectsDashboardContent() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [teamId] = useTeam();
  const { teams } = useTeams();
  const { state: rangeState, rangeKey } = useRangeState();

  const [projects, setProjects] = useState<MergedProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [selectedProject, setSelectedProject] = useState<IProject | null>(null);
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const [filterColumn, setFilterColumn] = useState<string | null>(null);
  const [filterValue, setFilterValue] = useState("");

  useEffect(() => {
    if (status === "loading" || !session) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      try {
        const projQs = new URLSearchParams({ all: "true" });
        if (teamId) projQs.set("teamId", teamId);

        const statsQs = new URLSearchParams();
        if (rangeState.mode === "preset") {
          statsQs.set("range", rangeState.preset);
        } else {
          if (rangeState.from) statsQs.set("from", rangeState.from);
          if (rangeState.to) statsQs.set("to", rangeState.to);
        }

        const [projRes, statsRes] = await Promise.all([
          fetch(`/api/projects?${projQs.toString()}`),
          fetch(`/api/projects/stats?${statsQs.toString()}`),
        ]);

        const projJson = await projRes.json().catch(() => ({}));
        const statsJson = await statsRes.json().catch(() => ({}));

        const baseProjects: MergedProject[] = Array.isArray(projJson?.data)
          ? projJson.data
          : [];
        const statsList: Array<Record<string, unknown>> = Array.isArray(
          statsJson?.data,
        )
          ? statsJson.data
          : [];

        const statsByName = new Map<string, Record<string, unknown>>();
        for (const s of statsList) {
          if (typeof s.name === "string") statsByName.set(s.name, s);
        }

        const merged: MergedProject[] = baseProjects.map((p) => {
          const st = statsByName.get(p.name);
          return {
            ...p,
            observationSeverityCounts: (st?.observationSeverityCounts as MergedProject["observationSeverityCounts"]) ?? {
              critical: 0,
              high: 0,
              medium: 0,
              low: 0,
            },
            riskScore: typeof st?.riskScore === "number" ? st.riskScore : 0,
            scans: typeof st?.scans === "number" ? st.scans : 0,
          };
        });

        if (!cancelled) setProjects(merged);
      } catch {
        if (!cancelled) setProjects([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [session, status, teamId, rangeKey, rangeState, refreshKey]);

  const columns: Column<MergedProject>[] = useMemo(
    () => [
      ...(projectColumns as Column<MergedProject>[]),
      {
        key: "repositoryCount",
        label: "Repositórios",
        sortable: true,
        width: "120px",
        render: (item: MergedProject) => (
          <span className="font-mono text-xs font-medium text-heading">
            {item.repositoryCount || 0}
          </span>
        ),
      },
      {
        key: "actions",
        label: "Ações",
        sortable: false,
        width: "160px",
        render: (item: MergedProject) => (
          <Link
            href={`/settings/repositories?projectId=${item._id}`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-2 bg-page dark:bg-surface border border-default dark:border-strong text-heading hover:bg-apple-tertiary-light/10 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
          >
            Ver Repositórios
          </Link>
        ),
      },
    ],
    [],
  );

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await fetch("/api/azure/sync", { method: "POST" });
      if (res.ok) {
        setRefreshKey((prev) => prev + 1);
      }
    } finally {
      setSyncing(false);
    }
  };

  if (status === "loading") return <Loading />;
  if (!session) {
    router.push("/login");
    return null;
  }

  return (
    <div className="w-full p-8 space-y-4">
      <PageHeader
        search={{
          type: "simple",
          onSearch: (col, val) => {
            setFilterColumn(col);
            setFilterValue(val);
          },
          userSub: session?.user?.sub ?? "",
          columns: [
            { key: "name", label: "Projeto", sortable: true },
            { key: "repositoryCount", label: "Repositórios", sortable: true },
          ],
          placeholder: "Buscar projeto...",
        }}
        actions={
          <div className="flex items-center gap-1">
            <RangeSelector />
            <HeaderActions
              onClick={handleSync}
              disabled={syncing}
              tooltip={syncing ? "Sincronizando..." : "Sincronizar Azure"}
              color="brand"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? "animate-spin" : ""}`} />
            </HeaderActions>
            {selectedProjectIds.length > 0 && (
              <HeaderActions
                onClick={() => setShowAssignModal(true)}
                tooltip={`Atribuir ${selectedProjectIds.length} a Time`}
                color="success"
              >
                <FolderPlus className="w-4 h-4" />
              </HeaderActions>
            )}
            <div className="w-px h-5 border-r mx-1" aria-hidden="true" />
            <TeamSelector teams={teams} />
          </div>
        }
      />

      {loading && projects.length === 0 ? (
        <Loading />
      ) : (
        <DataTable<MergedProject>
          data={projects}
          columns={columns}
          filterValue={filterValue}
          filterColumn={filterColumn}
          onRowClick={(item) => setSelectedProject(item as unknown as IProject)}
          selectable
          onSelectionChange={setSelectedProjectIds}
        />
      )}

      <ProjectDrawer
        project={selectedProject}
        onClose={() => setSelectedProject(null)}
      />

      {showAssignModal && (
        <BulkAssignTeamModal
          projectIds={selectedProjectIds}
          onClose={() => setShowAssignModal(false)}
          onSuccess={() => {
            setSelectedProjectIds([]);
            setRefreshKey((prev) => prev + 1);
          }}
        />
      )}
    </div>
  );
}

export default function ProjectsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <ProjectsDashboardContent />
    </Suspense>
  );
}
