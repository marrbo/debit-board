import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import { Observation } from "@/models/Observation";
import { ApmSignal } from "@/models/ApmSignal";
import { Project } from "@/models/Project";
import { Repository } from "@/models/Repository";
import { Team } from "@/models/Team";
import { buildObservationFilters } from "@/lib/observation-filters";
import { sanitizeIso, sanitizePreset, presetToMillis } from "@/lib/range-options";
import { inferFindingLayer } from "@/lib/connectors/apm/apm-correlation";
import { normalizeSeverity } from "@/lib/connectors/connector-manifest";
import {
  buildInsightsSnapshot,
  type InsightApmItem,
  type InsightObservationItem,
  type InsightsSnapshot,
} from "@/lib/ai/insights-rag";

export interface InsightsScopeParams {
  tenantId: mongoose.Types.ObjectId;
  teamId?: string;
  q?: string;
  range?: string;
  from?: string;
  to?: string;
  project?: string;
  repository?: string;
}

function buildObservedAtRange(
  range?: string,
  from?: string,
  to?: string,
): Record<string, unknown> | null {
  const isoFrom = sanitizeIso(from);
  const isoTo = sanitizeIso(to);
  if (isoFrom && isoTo) {
    const gte = new Date(isoFrom);
    const lte = new Date(isoTo);
    if (gte < lte) return { observedAt: { $gte: gte, $lte: lte } };
  }
  const millis = presetToMillis(sanitizePreset(range));
  if (millis === 0) return null;
  return { observedAt: { $gte: new Date(Date.now() - millis) } };
}

export async function loadTenantInsightsSnapshot(
  params: InsightsScopeParams,
): Promise<InsightsSnapshot> {
  await connectToDatabase();

  const filters = await buildObservationFilters({
    tenantId: params.tenantId,
    dbqlId: params.q ?? null,
    teamId: params.teamId ?? null,
    range: params.range ?? null,
    rangeFrom: params.from ?? null,
    rangeTo: params.to ?? null,
  });

  const obsClauses: Record<string, unknown>[] = [
    filters.match,
    { status: { $in: ["open", "recurring"] } },
  ];
  if (params.project) obsClauses.push({ project: params.project });
  if (params.repository) obsClauses.push({ repository: params.repository });

  const apmFilter: Record<string, unknown> = { tenantId: params.tenantId };
  if (filters.allowedProjectNames !== null) {
    apmFilter.project = { $in: filters.allowedProjectNames };
  }
  if (filters.allowedRepositoryNames !== null) {
    apmFilter.repository = { $in: filters.allowedRepositoryNames };
  }
  if (params.project) apmFilter.project = params.project;
  if (params.repository) apmFilter.repository = params.repository;
  const apmRange = buildObservedAtRange(params.range, params.from, params.to);
  if (apmRange) Object.assign(apmFilter, apmRange);

  const projectCountFilter: Record<string, unknown> = {
    tenantId: params.tenantId,
  };
  if (filters.allowedProjectNames !== null) {
    projectCountFilter.name = { $in: filters.allowedProjectNames };
  }
  if (params.project) {
    projectCountFilter.name = params.project;
  }

  const repoCountFilter: Record<string, unknown> = {
    tenantId: params.tenantId,
  };
  if (filters.allowedRepositoryNames !== null) {
    repoCountFilter.name = { $in: filters.allowedRepositoryNames };
  }
  if (params.repository) {
    repoCountFilter.name = params.repository;
  }

  const [rawObs, rawApm, projectsCount, repositoriesCount] = await Promise.all([
    Observation.find(
      { $and: obsClauses },
      {
        _id: 1,
        tenantId: 1,
        teamId: 1,
        project: 1,
        repository: 1,
        severity: 1,
        category: 1,
        origin: 1,
        status: 1,
        slaDueAt: 1,
      },
    )
      .limit(1000)
      .lean(),
    ApmSignal.find(apmFilter).sort({ observedAt: -1 }).limit(200).lean(),
    Project.countDocuments(projectCountFilter),
    Repository.countDocuments(repoCountFilter),
  ]);

  const tenantIdStr = String(params.tenantId);

  const observations: InsightObservationItem[] = rawObs.map((o) => {
    const rec = o as unknown as Record<string, unknown>;
    return {
      id: String(rec._id),
      tenantId: String(rec.tenantId ?? tenantIdStr),
      teamId: rec.teamId ? String(rec.teamId) : undefined,
      project: typeof rec.project === "string" ? rec.project : undefined,
      repository:
        typeof rec.repository === "string" ? rec.repository : undefined,
      severity: normalizeSeverity(
        typeof rec.severity === "string" ? rec.severity : undefined,
      ),
      category: String(rec.category ?? "Geral"),
      source: inferFindingLayer(
        typeof rec.origin === "string" ? rec.origin : undefined,
        typeof rec.category === "string" ? rec.category : undefined,
      ),
      status: String(rec.status ?? "open"),
      slaDueAt: rec.slaDueAt as Date | string | undefined,
    };
  });

  const apmSignals: InsightApmItem[] = rawApm.map((s) => {
    const rec = s as unknown as Record<string, unknown>;
    const correlated = Array.isArray(rec.correlatedFindings)
      ? rec.correlatedFindings
      : [];
    return {
      signalId: String(rec.signalId ?? ""),
      tenantId: String(rec.tenantId ?? tenantIdStr),
      provider: rec.provider === "dynatrace" ? "dynatrace" : "datadog",
      kind: rec.kind === "log" ? "log" : "trace",
      service: String(rec.service ?? "unknown"),
      project: typeof rec.project === "string" ? rec.project : undefined,
      repository:
        typeof rec.repository === "string" ? rec.repository : undefined,
      severity: normalizeSeverity(
        typeof rec.severity === "string" ? rec.severity : undefined,
      ),
      message: String(rec.message ?? ""),
      correlatedCount: correlated.length,
      runtimeConfirmed:
        (typeof rec.statusCode === "number" && rec.statusCode >= 500) ||
        rec.severity === "critical" ||
        rec.severity === "high",
    };
  });

  const rangeLabel =
    params.from && params.to
      ? `${params.from} — ${params.to}`
      : sanitizePreset(params.range) || "30d";

  const cleanTeamId =
    params.teamId && params.teamId !== "all" ? params.teamId : undefined;
  let resolvedTeamName: string | undefined;
  if (cleanTeamId && mongoose.Types.ObjectId.isValid(cleanTeamId)) {
    const teamDoc = await Team.findOne({
      _id: cleanTeamId,
      tenantId: params.tenantId,
    })
      .select("name")
      .lean();
    if (teamDoc?.name) resolvedTeamName = teamDoc.name;
  }

  return buildInsightsSnapshot({
    tenantId: tenantIdStr,
    teamId: cleanTeamId,
    teamName: resolvedTeamName,
    project: params.project,
    repository: params.repository,
    dbql: params.q || undefined,
    rangeLabel,
    projectsCount,
    repositoriesCount,
    observations,
    apmSignals,
  });
}

export function formatInsightsSnapshotForAI(snapshot: InsightsSnapshot): string {
  const { metrics, hierarchy, topRepositories, recommendations } = snapshot;
  const lines: string[] = [
    "[[COPY]]",
    "### Panorama ASPM — Insights & Correlação APM",
    `- **Escopo:** ${hierarchy.projectsCount} projeto(s) · ${hierarchy.repositoriesCount} repositório(s)`,
    `- **Observações abertas:** ${metrics.totalOpenObservations} (Críticas: ${metrics.criticalCount} | Altas: ${metrics.highCount} | SLAs vencidos: ${metrics.slaBreachedCount})`,
    `- **Distribuição por camada:** SAST ${metrics.byLayer.sast} · DAST ${metrics.byLayer.dast} · IAST ${metrics.byLayer.iast} · SCA ${metrics.byLayer.sca}`,
    `- **Telemetria APM (Datadog/Dynatrace):** ${metrics.runtimeCorrelatedCount} correlação(ões) em ${metrics.apmSignalsCount} sinais ingeridos`,
  ];

  if (topRepositories.length > 0) {
    lines.push("", "#### Top Repositórios (Risco + Runtime APM)");
    lines.push("| Projeto | Repositório | Abertas | Crít/Altas | APM |");
    lines.push("|---|---|---:|---:|---:|");
    for (const r of topRepositories) {
      lines.push(
        `| ${r.project} | ${r.repository} | ${r.openCount} | ${r.criticalHighCount} | ${r.apmCorrelations} |`,
      );
    }
  }
  lines.push("[[/COPY]]");

  if (recommendations.length > 0) {
    lines.push("", "[[ANALYZE]]", "#### Recomendações Acionáveis");
    for (const rec of recommendations) {
      const corr = rec.criticalityCorrelation
        ? ` · ${rec.criticalityCorrelation.label}`
        : "";
      lines.push(
        `- **[${rec.priority}] ${rec.title}** (${rec.scope} · ${rec.complianceTag}${corr}): ${rec.rationale} Ação: ${rec.action}`,
      );
    }
    lines.push("[[/ANALYZE]]");
  }

  return lines.join("\n");
}
