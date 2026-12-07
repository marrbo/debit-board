import { clampNumCtx, streamChat } from "@/lib/ollama";
import type { NormalizedSeverity } from "@/lib/connectors/connector-manifest";

export interface InsightObservationItem {
  id: string;
  tenantId: string;
  teamId?: string;
  teamName?: string;
  project?: string;
  repository?: string;
  severity: NormalizedSeverity;
  category: string;
  source: "sast" | "dast" | "iast" | "sca";
  status: string;
  slaDueAt?: Date | string;
}

export interface InsightApmItem {
  signalId: string;
  tenantId: string;
  provider: "datadog" | "dynatrace";
  kind: "trace" | "log";
  service: string;
  project?: string;
  repository?: string;
  severity: NormalizedSeverity;
  message: string;
  correlatedCount: number;
  runtimeConfirmed: boolean;
}

export interface CriticalityCorrelation {
  level: "critical" | "high" | "medium" | "low";
  label: string;
  score: number;
}

export interface InsightsRecommendation {
  id: string;
  priority: "P0" | "P1" | "P2";
  scope: string;
  title: string;
  rationale: string;
  action: string;
  complianceTag: string;
  criticalityCorrelation?: CriticalityCorrelation;
}

export interface InsightsSnapshot {
  tenantId: string;
  hierarchy: {
    tenantId: string;
    teamId?: string;
    project?: string;
    repository?: string;
    dbql?: string;
    rangeLabel?: string;
    projectsCount: number;
    repositoriesCount: number;
  };
  metrics: {
    totalOpenObservations: number;
    criticalCount: number;
    highCount: number;
    slaBreachedCount: number;
    apmSignalsCount: number;
    runtimeCorrelatedCount: number;
    byLayer: Record<"sast" | "dast" | "iast" | "sca", number>;
  };
  topRepositories: Array<{
    project: string;
    repository: string;
    openCount: number;
    criticalHighCount: number;
    apmCorrelations: number;
  }>;
  recommendations: InsightsRecommendation[];
}

function computeCriticalityCorrelation(params: {
  critical: number;
  high: number;
  total: number;
  apmCorrelations?: number;
}): CriticalityCorrelation {
  const { critical, high, total, apmCorrelations = 0 } = params;
  if (total === 0 && apmCorrelations === 0) {
    return { level: "low", label: "Correlação Baixa (0%)", score: 0 };
  }
  const weighted =
    total > 0 ? ((critical * 1.0 + high * 0.65) / total) * 85 : 0;
  const apmBoost = Math.min(25, apmCorrelations * 10);
  const score = Math.min(100, Math.round(weighted + apmBoost));

  if (critical > 0 && (score >= 70 || apmCorrelations > 0)) {
    return { level: "critical", label: `Correlação Crítica (${score}%)`, score };
  }
  if (score >= 45 || high > 0) {
    return { level: "high", label: `Correlação Alta (${score}%)`, score };
  }
  if (score >= 20) {
    return { level: "medium", label: `Correlação Média (${score}%)`, score };
  }
  return { level: "low", label: `Correlação Baixa (${score}%)`, score };
}

export function buildInsightsSnapshot(params: {
  tenantId: string;
  teamId?: string;
  teamName?: string;
  project?: string;
  repository?: string;
  dbql?: string;
  rangeLabel?: string;
  projectsCount?: number;
  repositoriesCount?: number;
  observations: InsightObservationItem[];
  apmSignals: InsightApmItem[];
  now?: Date;
}): InsightsSnapshot {
  const now = params.now ?? new Date();

  const scopedObs = params.observations.filter((o) => {
    if (o.tenantId !== params.tenantId) return false;
    if (params.teamId && o.teamId && o.teamId !== params.teamId) return false;
    if (params.project && o.project !== params.project) return false;
    if (params.repository && o.repository !== params.repository) return false;
    return true;
  });

  const scopedApm = params.apmSignals.filter((a) => {
    if (a.tenantId !== params.tenantId) return false;
    if (params.project && a.project && a.project !== params.project) return false;
    if (params.repository && a.repository && a.repository !== params.repository) return false;
    return true;
  });

  const byLayer: Record<"sast" | "dast" | "iast" | "sca", number> = {
    sast: 0,
    dast: 0,
    iast: 0,
    sca: 0,
  };

  let criticalCount = 0;
  let highCount = 0;
  let slaBreachedCount = 0;

  const repoMap = new Map<
    string,
    {
      project: string;
      repository: string;
      openCount: number;
      criticalHighCount: number;
      apmCorrelations: number;
    }
  >();

  const projectSet = new Set<string>();
  const repoSet = new Set<string>();

  const categoryMap = new Map<
    string,
    {
      category: string;
      total: number;
      critical: number;
      high: number;
      repos: Set<string>;
      layers: Set<string>;
    }
  >();

  const repoCriticalMap = new Map<
    string,
    { project: string; repository: string; critical: number; high: number; slaBreached: number }
  >();

  for (const obs of scopedObs) {
    byLayer[obs.source] = (byLayer[obs.source] ?? 0) + 1;
    if (obs.severity === "critical") criticalCount++;
    if (obs.severity === "high") highCount++;
    const isSlaBreached = Boolean(
      obs.slaDueAt && new Date(obs.slaDueAt).getTime() < now.getTime(),
    );
    if (isSlaBreached) {
      slaBreachedCount++;
    }

    const proj = obs.project || "Sem Projeto";
    const repo = obs.repository || "Sem Repositório";
    projectSet.add(proj);
    repoSet.add(`${proj}/${repo}`);

    const key = `${proj}|${repo}`;
    const current = repoMap.get(key) ?? {
      project: proj,
      repository: repo,
      openCount: 0,
      criticalHighCount: 0,
      apmCorrelations: 0,
    };
    current.openCount++;
    if (obs.severity === "critical" || obs.severity === "high") {
      current.criticalHighCount++;
    }
    repoMap.set(key, current);

    const critEntry = repoCriticalMap.get(key) ?? {
      project: proj,
      repository: repo,
      critical: 0,
      high: 0,
      slaBreached: 0,
    };
    if (obs.severity === "critical") critEntry.critical++;
    if (obs.severity === "high") critEntry.high++;
    if (isSlaBreached) critEntry.slaBreached++;
    repoCriticalMap.set(key, critEntry);

    const catName = obs.category || "Geral";
    const catEntry = categoryMap.get(catName) ?? {
      category: catName,
      total: 0,
      critical: 0,
      high: 0,
      repos: new Set<string>(),
      layers: new Set<string>(),
    };
    catEntry.total++;
    if (obs.severity === "critical") catEntry.critical++;
    if (obs.severity === "high") catEntry.high++;
    catEntry.repos.add(`${proj}/${repo}`);
    catEntry.layers.add(obs.source.toUpperCase());
    categoryMap.set(catName, catEntry);
  }

  let runtimeCorrelatedCount = 0;
  for (const sig of scopedApm) {
    if (sig.correlatedCount > 0) {
      runtimeCorrelatedCount += sig.correlatedCount;
      const proj = sig.project || "Sem Projeto";
      const repo = sig.repository || sig.service;
      const key = `${proj}|${repo}`;
      const existing = repoMap.get(key);
      if (existing) {
        existing.apmCorrelations += sig.correlatedCount;
      }
    }
  }

  const topRepositories = Array.from(repoMap.values())
    .sort(
      (a, b) =>
        b.apmCorrelations * 3 +
        b.criticalHighCount * 2 +
        b.openCount -
        (a.apmCorrelations * 3 + a.criticalHighCount * 2 + a.openCount),
    )
    .slice(0, 8);

  const sliceTags = [
    params.repository ??
      params.project ??
      (params.teamName
        ? `Time ${params.teamName}`
        : params.teamId
          ? `Time ${params.teamId}`
          : "Tenant"),
    params.rangeLabel ? `Período: ${params.rangeLabel}` : null,
    params.dbql ? `DBQL: ${params.dbql}` : null,
  ].filter(Boolean);
  const defaultScopeLabel = sliceTags.join(" · ");

  const recommendations: InsightsRecommendation[] = [];

  if (runtimeCorrelatedCount > 0) {
    const topHotspot = topRepositories.find((r) => r.apmCorrelations > 0) ?? topRepositories[0];
    const hotspotScope = topHotspot
      ? `${topHotspot.project} > ${topHotspot.repository}`
      : defaultScopeLabel;
    recommendations.push({
      id: "rec-apm-runtime",
      priority: "P0",
      scope: hotspotScope,
      title: `Priorizar ${runtimeCorrelatedCount} correlação(ões) confirmadas em runtime (APM)`,
      rationale: `${runtimeCorrelatedCount} vínculo(s) ativo(s) entre traces/logs (Datadog/Dynatrace) e achados no recorte (${topHotspot?.criticalHighCount ?? criticalCount + highCount} críticos/altos).`,
      action:
        "Aplicar hotfix imediato nos endpoints presentes nos stack traces de erro 5xx e ativar bloqueio no PR Gate.",
      complianceTag: "ISO 27001 A.8.8 / CNCF",
      criticalityCorrelation: computeCriticalityCorrelation({
        critical: criticalCount,
        high: highCount,
        total: scopedObs.length || 1,
        apmCorrelations: runtimeCorrelatedCount,
      }),
    });
  }

  if (criticalCount > 0 || slaBreachedCount > 0) {
    const hottestRepo = Array.from(repoCriticalMap.values()).sort(
      (a, b) =>
        b.critical * 4 + b.slaBreached * 3 + b.high -
        (a.critical * 4 + a.slaBreached * 3 + a.high),
    )[0];
    const critScope = hottestRepo
      ? `${hottestRepo.project} > ${hottestRepo.repository}`
      : defaultScopeLabel;
    recommendations.push({
      id: "rec-sla-critical",
      priority: "P0",
      scope: critScope,
      title: `Mitigar ${criticalCount} achado(s) crítico(s) e ${slaBreachedCount} SLA(s) vencido(s)`,
      rationale: hottestRepo
        ? `Maior concentração em ${hottestRepo.repository} (${hottestRepo.critical} crítico(s), ${hottestRepo.high} alto(s), ${hottestRepo.slaBreached} SLA vencido(s)).`
        : `${criticalCount} achado(s) críticos abertos e ${slaBreachedCount} com SLA vencido no recorte.`,
      action:
        "Priorizar remediação antes do próximo merge e validar com re-scan SAST/DAST no repositório afetado.",
      complianceTag: "FIPS 140-3 / OWASP ASVS",
      criticalityCorrelation: computeCriticalityCorrelation({
        critical: hottestRepo?.critical ?? criticalCount,
        high: hottestRepo?.high ?? highCount,
        total: scopedObs.length || 1,
      }),
    });
  }

  const topCategories = Array.from(categoryMap.values()).sort(
    (a, b) =>
      b.critical * 4 + b.high * 2 + b.total -
      (a.critical * 4 + a.high * 2 + a.total),
  );
  const topCat = topCategories[0];
  if (topCat) {
    const isCrypto = /crypt|cipher|hash|tls|ssl|md5|sha1/i.test(topCat.category);
    const isSupplyChain = topCat.layers.has("SCA");
    recommendations.push({
      id: `rec-cat-${topCat.category.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      priority: topCat.critical > 0 ? "P0" : "P1",
      scope: `${topCat.repos.size} repositório(s) · ${Array.from(topCat.layers).join("/")}`,
      title: `Tratar recorrência de "${topCat.category}" (${topCat.total} ocorrência(s))`,
      rationale: `Categoria líder no recorte atual com ${topCat.critical} crítico(s) e ${topCat.high} alto(s) em ${topCat.repos.size} repositório(s).`,
      action: isCrypto
        ? "Substituir algoritmos legados por SHA-256/AES-GCM em conformidade FIPS 140-3."
        : isSupplyChain
          ? "Atualizar dependências vulneráveis e validar SBOM no pipeline CI/CD."
          : `Aplicar correção estrutural para ${topCat.category} e reforçar regra no PR Gate.`,
      complianceTag: isCrypto
        ? "FIPS 140-3 / ISO 27001"
        : isSupplyChain
          ? "SLSA / CNCF"
          : "OWASP ASVS / ISO 27001",
      criticalityCorrelation: computeCriticalityCorrelation({
        critical: topCat.critical,
        high: topCat.high,
        total: topCat.total,
      }),
    });
  }

  const dominantLayer = (["dast", "sca", "sast", "iast"] as const)
    .map((layer) => ({ layer, count: byLayer[layer] }))
    .sort((a, b) => b.count - a.count)[0];
  if (dominantLayer && dominantLayer.count > 0 && recommendations.length < 3) {
    recommendations.push({
      id: `rec-layer-${dominantLayer.layer}`,
      priority: highCount > 0 ? "P1" : "P2",
      scope: defaultScopeLabel,
      title: `Cobertura ${dominantLayer.layer.toUpperCase()} concentra ${dominantLayer.count} achado(s) no recorte`,
      rationale: `Distribuição ativa: SAST=${byLayer.sast}, DAST=${byLayer.dast}, IAST=${byLayer.iast}, SCA=${byLayer.sca}.`,
      action:
        dominantLayer.layer === "dast"
          ? "Revisar endpoints expostos no OWASP ZAP e validar headers/autenticação."
          : "Consolidar triagem na camada dominante e automatizar verificação contínua.",
      complianceTag: "ISO 27001 A.8.28",
      criticalityCorrelation: computeCriticalityCorrelation({
        critical: criticalCount,
        high: highCount,
        total: scopedObs.length,
      }),
    });
  }

  if (recommendations.length === 0) {
    recommendations.push({
      id: "rec-posture-healthy",
      priority: "P2",
      scope: defaultScopeLabel,
      title: "Manter monitoramento contínuo AI Engine + APM",
      rationale: `Nenhum achado aberto ou correlação runtime ativa para o recorte (${defaultScopeLabel}).`,
      action: "Manter varreduras automáticas em PRs e ingestão contínua de telemetria APM.",
      complianceTag: "ISO 27001 A.8.28",
      criticalityCorrelation: { level: "low", label: "Correlação Baixa (0%)", score: 0 },
    });
  }

  return {
    tenantId: params.tenantId,
    hierarchy: {
      tenantId: params.tenantId,
      teamId: params.teamId,
      project: params.project,
      repository: params.repository,
      dbql: params.dbql,
      rangeLabel: params.rangeLabel,
      projectsCount: params.projectsCount ?? projectSet.size,
      repositoriesCount: params.repositoriesCount ?? repoSet.size,
    },
    metrics: {
      totalOpenObservations: scopedObs.length,
      criticalCount,
      highCount,
      slaBreachedCount,
      apmSignalsCount: scopedApm.length,
      runtimeCorrelatedCount,
      byLayer,
    },
    topRepositories,
    recommendations,
  };
}

export type InsightsLlmFn = (systemPrompt: string, userPrompt: string) => Promise<string>;

async function defaultInsightsLlm(
  systemPrompt: string,
  userPrompt: string,
): Promise<string> {
  let out = "";
  for await (const chunk of streamChat(
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    { num_ctx: clampNumCtx(8192), temperature: 0.1, num_predict: 900 },
  )) {
    out += chunk;
  }
  return out.trim();
}

export async function answerInsightsWithRag(params: {
  question: string;
  snapshot: InsightsSnapshot;
  llmFn?: InsightsLlmFn;
}): Promise<string> {
  const { question, snapshot } = params;
  const systemPrompt = [
    "Você é o copiloto ASPM do Debit-Board para a tela de Insights.",
    "Responda em português objetivo, citando apenas os números, repositórios, camadas (SAST/DAST/IAST/SCA) e sinais APM presentes no contexto.",
    "Estruture em: Diagnóstico Rápido, Correlação APM x Achados e Próximos Passos Acionáveis (P0/P1/P2).",
  ].join(" ");

  const userPrompt = [
    `Pergunta do usuário: ${question}`,
    "",
    "Contexto ASPM (Tenant > Team > Project > Repository):",
    JSON.stringify(snapshot, null, 2),
  ].join("\n");

  try {
    const fn = params.llmFn ?? defaultInsightsLlm;
    const answer = await fn(systemPrompt, userPrompt);
    if (answer) return answer;
  } catch {
    // Fallback determinístico quando Ollama estiver indisponível
  }

  const top = snapshot.topRepositories[0];
  const recList = snapshot.recommendations
    .map((r) => `- **[${r.priority}] ${r.title}** (${r.scope}): ${r.action}`)
    .join("\n");

  return [
    `### Diagnóstico ASPM (${snapshot.hierarchy.project ?? "Todos os Projetos"})`,
    `- **Observações abertas:** ${snapshot.metrics.totalOpenObservations} (Críticas: ${snapshot.metrics.criticalCount}, Altas: ${snapshot.metrics.highCount}, SLA vencido: ${snapshot.metrics.slaBreachedCount})`,
    `- **Correlações APM (Datadog/Dynatrace):** ${snapshot.metrics.runtimeCorrelatedCount} em ${snapshot.metrics.apmSignalsCount} sinais ingeridos`,
    top
      ? `- **Principal hotspot:** \`${top.project} > ${top.repository}\` (${top.openCount} achados, ${top.apmCorrelations} correlações APM)`
      : "- **Hotspots:** nenhum repositório com achados abertos no filtro atual.",
    "",
    "### Recomendações Acionáveis",
    recList,
  ].join("\n");
}
