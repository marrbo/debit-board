"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import {
  Sparkles,
  Activity,
  AlertTriangle,
  ShieldAlert,
  Layers,
} from "lucide-react";
import { FaFilePdf } from "react-icons/fa";
import PageHeader from "@/components/PageHeader/Header";
import HeaderActions from "@/components/PageHeader/HeaderActions";
import TeamSelector from "@/components/TeamSelector";
import RangeSelector from "@/components/RangeSelector";
import { useTeam } from "@/hooks/useLocalSettings";
import { useTeams } from "@/hooks/useTeams";
import { useRangeState } from "@/hooks/useRangeState";
import { writeRangeState, RANGE_PRESETS } from "@/lib/range-options";
import type { InsightsSnapshot } from "@/lib/ai/insights-rag";

export default function InsightsClient() {
  const { data: session } = useSession();
  const searchParams = useSearchParams();
  const [teamId] = useTeam();
  const { teams } = useTeams();
  const { state: rangeState, rangeKey } = useRangeState();

  const [searchDbqlId, setSearchDbqlId] = useState(
    () => searchParams.get("q") || "",
  );
  const [snapshot, setSnapshot] = useState<InsightsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  const effectiveTeamId = useMemo(() => {
    if (!teamId) return "all";
    const selected = teams.find((t) => t._id === teamId);
    return selected?.isGlobal ? "all" : teamId;
  }, [teamId, teams]);

  const teamName = useMemo(() => {
    if (!teamId) return "Todos os times";
    const selected = teams.find((t) => t._id === teamId);
    if (!selected) return "Todos os times";
    return selected.isGlobal ? "Todos os times" : selected.name;
  }, [teams, teamId]);

  const aiFilters = useMemo(
    () => ({
      teamId: effectiveTeamId !== "all" ? effectiveTeamId : undefined,
      q: searchDbqlId || undefined,
      range: rangeState.mode === "preset" ? rangeState.preset : undefined,
      from: rangeState.mode === "custom" ? rangeState.from : undefined,
      to: rangeState.mode === "custom" ? rangeState.to : undefined,
    }),
    [effectiveTeamId, searchDbqlId, rangeState],
  );

  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams();
    if (effectiveTeamId && effectiveTeamId !== "all") {
      qs.set("teamId", effectiveTeamId);
    }
    if (searchDbqlId) {
      qs.set("q", searchDbqlId);
    }
    writeRangeState(rangeState, qs);

    fetch(`/api/ai/insights?${qs.toString()}`)
      .then((res) => res.json())
      .then((json) => {
        if (!cancelled && json?.data) {
          setSnapshot(json.data);
        }
      })
      .catch(() => {
        // erro silencioso na UI; card mantém estado anterior
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveTeamId, searchDbqlId, rangeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSearch = useCallback((newQuery: string) => {
    setSearchDbqlId(newQuery);
  }, []);

  const handleExportPDF = useCallback(async () => {
    if (!snapshot) return;
    const { exportInsightsPDF } = await import("@/utils/exportInsightsPDF");
    const rangeLabel =
      rangeState.mode === "preset"
        ? (RANGE_PRESETS.find((p) => p.value === rangeState.preset)?.label ??
          rangeState.preset)
        : `${rangeState.from ?? ""} — ${rangeState.to ?? ""}`;
    await exportInsightsPDF({
      teamName,
      rangeLabel,
      dbqlQuery: searchDbqlId || undefined,
      generatedAt: new Date(),
      snapshot,
    });
  }, [snapshot, teamName, rangeState, searchDbqlId]);

  return (
    <div className="w-full p-8 space-y-6">
      <PageHeader
        title="Insights (beta)"
        subtitle="Correlação de Observações, APM (Datadog/Dynatrace) e Hierarquia ASPM"
        icon={<Sparkles className="w-6 h-6" />}
        hideBreadcrumb
        aiContext="insights"
        aiFilters={aiFilters}
        search={{
          type: "advanced",
          onSearch: handleSearch,
          userSub: session?.user?.sub ?? "",
          placeholder:
            "Filtrar insights via DBQL, ex: severity:critical OR project:my-api",
          context: "observations",
        }}
        actions={
          <div className="flex items-center gap-1">
            <RangeSelector />

            <HeaderActions
              onClick={handleExportPDF}
              disabled={!snapshot || loading}
              tooltip="Exportar Insights (PDF)"
              color="error"
            >
              <FaFilePdf />
            </HeaderActions>

            <div className="w-px h-5 border-r mx-1" aria-hidden="true" />

            <TeamSelector teams={teams} />
          </div>
        }
      />

      {loading || !snapshot ? (
        <p className="text-xs font-mono text-muted">
          Carregando insights ASPM + telemetria APM...
        </p>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Observações Abertas</span>
                <ShieldAlert className="w-4 h-4 text-brand" />
              </div>
              <p className="mt-2 text-2xl font-bold text-heading">
                {snapshot.metrics.totalOpenObservations}
              </p>
              <p className="mt-1 text-[11px] font-mono text-muted">
                SAST {snapshot.metrics.byLayer.sast} · DAST{" "}
                {snapshot.metrics.byLayer.dast} · IAST{" "}
                {snapshot.metrics.byLayer.iast} · SCA{" "}
                {snapshot.metrics.byLayer.sca}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Críticas / Altas</span>
                <AlertTriangle className="w-4 h-4 text-danger" />
              </div>
              <p className="mt-2 text-2xl font-bold text-heading">
                {snapshot.metrics.criticalCount} / {snapshot.metrics.highCount}
              </p>
              <p className="mt-1 text-[11px] font-mono text-muted">
                SLAs vencidos: {snapshot.metrics.slaBreachedCount}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Correlações APM</span>
                <Activity className="w-4 h-4 text-success" />
              </div>
              <p className="mt-2 text-2xl font-bold text-heading">
                {snapshot.metrics.runtimeCorrelatedCount}
              </p>
              <p className="mt-1 text-[11px] font-mono text-muted">
                Sinais Datadog/Dynatrace: {snapshot.metrics.apmSignalsCount}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Cobertura Hierárquica</span>
                <Layers className="w-4 h-4 text-brand" />
              </div>
              <p className="mt-2 text-2xl font-bold text-heading">
                {snapshot.hierarchy.projectsCount} /{" "}
                {snapshot.hierarchy.repositoriesCount}
              </p>
              <p className="mt-1 text-[11px] font-mono text-muted">
                Projetos / Repositórios ativos
              </p>
            </div>
          </div>

          {/* Recomendações acionáveis + Hotspots */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded-xl border border-border bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-heading">
                  Recomendações Acionáveis
                </h2>
                <span className="text-[10px] font-mono text-muted">
                  {teamName}
                  {snapshot.hierarchy.rangeLabel ? ` · ${snapshot.hierarchy.rangeLabel}` : ""}
                  {searchDbqlId ? ` · DBQL ativa` : ""}
                </span>
              </div>
              <div className="space-y-2.5">
                {snapshot.recommendations.map((rec) => {
                  const corr = rec.criticalityCorrelation;
                  const corrTone =
                    corr?.level === "critical"
                      ? "bg-danger/10 text-danger"
                      : corr?.level === "high"
                        ? "bg-warning/10 text-warning"
                        : corr?.level === "medium"
                          ? "bg-brand/10 text-brand"
                          : "bg-success/10 text-success";
                  return (
                    <div
                      key={rec.id}
                      className="rounded-lg border border-border/70 bg-elevated p-3 space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-heading">
                          [{rec.priority}] {rec.title}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {corr && (
                            <span
                              className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${corrTone}`}
                            >
                              {corr.label}
                            </span>
                          )}
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-brand/15 text-brand">
                            {rec.complianceTag}
                          </span>
                        </div>
                      </div>
                      <p className="text-[11px] font-mono text-muted">
                        Escopo: {rec.scope}
                      </p>
                      <p className="text-xs text-body">{rec.rationale}</p>
                      <p className="text-xs font-medium text-heading">
                        Ação: {rec.action}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-xl border border-border bg-surface p-4 space-y-3">
              <h2 className="text-sm font-semibold text-heading">
                Top Repositórios (Risco + Runtime APM)
              </h2>
              {snapshot.topRepositories.length === 0 ? (
                <p className="text-xs text-muted">
                  Nenhum repositório com observações abertas neste recorte.
                </p>
              ) : (
                <div className="divide-y divide-border/60">
                  {snapshot.topRepositories.map((repo) => (
                    <div
                      key={`${repo.project}/${repo.repository}`}
                      className="py-2 flex items-center justify-between text-xs"
                    >
                      <div>
                        <p className="font-medium text-heading">
                          {repo.repository}
                        </p>
                        <p className="text-[11px] font-mono text-muted">
                          {repo.project}
                        </p>
                      </div>
                      <div className="text-right font-mono text-[11px]">
                        <span className="text-heading">
                          {repo.openCount} abertas
                        </span>
                        <span className="ml-2 text-danger">
                          {repo.criticalHighCount} crit/high
                        </span>
                        <span className="ml-2 text-brand">
                          {repo.apmCorrelations} APM
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
