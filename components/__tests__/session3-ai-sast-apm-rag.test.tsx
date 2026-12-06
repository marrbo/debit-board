import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { AI_SAST_DOMAIN_LIST } from "@/lib/sast/ai-domains";
import { buildAiSastSeedRules } from "@/scripts/seed-ai-sast-patterns";
import {
  preFilterFiles,
  runAiSastAnalysis,
  verifyLiteralEvidence,
} from "@/lib/sast/ai-sast-engine";
import { getScannerByOrigin } from "@/lib/scanner/scanner-registry";
import { normalizeDatadogEvents } from "@/lib/connectors/apm/datadog-connector";
import { normalizeDynatraceEvents } from "@/lib/connectors/apm/dynatrace-connector";
import { correlateApmSignalsWithFindings } from "@/lib/connectors/apm/apm-correlation";
import {
  answerInsightsWithRag,
  buildInsightsSnapshot,
} from "@/lib/ai/insights-rag";
import { clampNumCtx, MAX_NUM_CTX } from "@/lib/ollama";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        tenantId: "67a1b2c3d4e5f6a7b8c9d0e1",
        organization: "SEFAZ-BA",
      },
    },
  }),
}));

const mockSearchParams = new URLSearchParams(
  "project=GDSAT_ADM_TRIB&repository=dscre-webforms",
);
vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
  usePathname: () => "/insights",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const mockSetTeam = vi.fn();
const mockUpdateSettings = vi.fn();
const mockLocalSettingsValue = { settings: {}, update: mockUpdateSettings };
const mockTeamsValue = {
  teams: [{ _id: "team-1", name: "AppSec Core", isGlobal: false }],
};

vi.mock("@/hooks/useLocalSettings", () => ({
  useTeam: () => ["team-1", mockSetTeam],
  useSearchVisible: () => ({ visible: false, toggle: vi.fn() }),
  useLocalSettings: () => mockLocalSettingsValue,
}));

vi.mock("@/hooks/useTeams", () => ({
  useTeams: () => mockTeamsValue,
}));

vi.mock("@/components/dbql/DBQLAdvancedSearch", () => ({
  default: () => <div data-testid="mock-dbql-search" />,
}));

import InsightsClient from "@/app/insights/InsightsClient";

describe("Sessão 3 — Evolução de vulnerabilitypatterns & 5 Domínios AI SAST", () => {
  it("gera 5 regras AI SAST idempotentes preservando legacyDbId, category e histórico", () => {
    expect(AI_SAST_DOMAIN_LIST).toHaveLength(5);
    const rules = buildAiSastSeedRules();
    expect(rules).toHaveLength(5);

    const domains = new Set(rules.map((r) => r.promptDomain));
    expect(domains).toEqual(
      new Set([
        "injection_access",
        "auth_access_control",
        "crypto_secrets_fips",
        "ssrf_deserialization_xss",
        "supply_chain_iac_cves",
      ]),
    );

    for (const r of rules) {
      expect(r.engine).toBe("ai_sast");
      expect(r.origin).toBe("ai-sast");
      expect(r.dbId).toMatch(/^AI-[A-Z]{2,5}-\d{3}$/);
      expect(r.legacyDbId).toMatch(/^DB-[A-Z]{2,5}-\d{3}$/);
      expect(r.deprecated).toBe(false);
      expect(r.enabled).toBe(true);
    }
  });
});

describe("Sessão 3 — Motor AI SAST (Pré-filtro, 6GB RAM, Anti-FP Literal & SARIF)", () => {
  it("respeita teto de contexto para container de 6 GB RAM", () => {
    expect(clampNumCtx(65536)).toBe(MAX_NUM_CTX);
    expect(clampNumCtx(8192)).toBe(8192);
  });

  it("pré-filtra arquivos relevantes, descarta alucinações sem snippet literal e gera SARIF 2.1.0", async () => {
    const files = [
      {
        filePath: "src/UserRepository.cs",
        project: "GDSAT_ADM_TRIB",
        repository: "repo-api",
        content: [
          "public User GetUser(string id) {",
          '  string query = "SELECT * FROM Users WHERE Id = " + id;',
          "  return Execute(query);",
          "}",
        ].join("\n"),
      },
      {
        filePath: "src/HealthCheck.cs",
        project: "GDSAT_ADM_TRIB",
        repository: "repo-health",
        content: "public string Ping() => \"pong\";",
      },
    ];

    const preFiltered = preFilterFiles(files, ["injection_access"]);
    expect(preFiltered).toHaveLength(1);
    expect(preFiltered[0].file.filePath).toBe("src/UserRepository.cs");

    const result = await runAiSastAnalysis({
      tenantId: "tenant-1",
      scope: "project",
      project: "GDSAT_ADM_TRIB",
      files,
      domains: ["injection_access"],
      inferenceFn: async () =>
        JSON.stringify({
          findings: [
            {
              file: "src/UserRepository.cs",
              line: 2,
              snippet: 'string query = "SELECT * FROM Users WHERE Id = " + id;',
              cwe: "CWE-89",
              owasp: "A03:2021",
              cve: null,
              confidence: 0.94,
              severity: "critical",
              title: "SQL Injection via concatenação",
              remediation: "Usar SqlParameter parametrizado.",
            },
            {
              file: "src/UserRepository.cs",
              line: 2,
              snippet: "eval(req.body.nonExistentPayload)",
              cwe: "CWE-94",
              owasp: "A03:2021",
              cve: null,
              confidence: 0.99,
              severity: "critical",
              title: "Alucinação sem evidência literal",
              remediation: "N/A",
            },
          ],
        }),
    });

    expect(result.scannedFilesCount).toBe(2);
    expect(result.preFilteredCandidatesCount).toBe(1);
    expect(result.discardedWithoutLiteralEvidence).toBe(1);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].cwe).toBe("CWE-89");
    expect(result.sarif.version).toBe("2.1.0");
    expect(result.sarif.runs[0].results).toHaveLength(1);
    expect(verifyLiteralEvidence({ line: 2, snippet: result.findings[0].snippet }, files[0].content)).toBe(true);
    expect(getScannerByOrigin("ai-sast")).toBeDefined();
  });
});

describe("Sessão 3 — Conectores APM (Datadog & Dynatrace) & Correlação Multi-Tenant", () => {
  it("ingere traces/logs por tenantId e correlaciona com DAST, SAST, IAST e SCA sem vazamento entre tenants", () => {
    const ddSignals = normalizeDatadogEvents("tenant-1", [
      {
        trace_id: "dd-trace-1",
        service: "repo-api",
        project: "GDSAT_ADM_TRIB",
        repository: "repo-api",
        http: { url: "/api/users/search", method: "GET", status_code: 500 },
        error: {
          message: "SqlException near UserRepository.cs",
          stack: "at UserRepository.cs:line 2",
        },
        tags: ["CWE-89"],
      },
    ]);

    const dtSignals = normalizeDynatraceEvents("tenant-1", [
      {
        eventId: "dt-log-1",
        kind: "log",
        serviceName: "repo-api",
        project: "GDSAT_ADM_TRIB",
        repository: "repo-api",
        severityLevel: "critical",
        content: "Exploit attempt CVE-2021-44228 detected in log4j",
      },
    ]);

    const findings = [
      {
        id: "obs-sast-1",
        tenantId: "tenant-1",
        source: "sast" as const,
        title: "SQL Injection",
        severity: "critical" as const,
        project: "GDSAT_ADM_TRIB",
        repository: "repo-api",
        filePath: "src/UserRepository.cs",
        cwe: "CWE-89",
      },
      {
        id: "obs-dast-1",
        tenantId: "tenant-1",
        source: "dast" as const,
        title: "500 Error on /api/users/search",
        severity: "high" as const,
        url: "https://app.gov.br/api/users/search",
      },
      {
        id: "obs-sca-1",
        tenantId: "tenant-1",
        source: "sca" as const,
        title: "Log4Shell",
        severity: "critical" as const,
        repository: "repo-api",
        cve: "CVE-2021-44228",
      },
      {
        id: "obs-other-tenant",
        tenantId: "tenant-2",
        source: "iast" as const,
        title: "Tenant 2 isolated finding",
        severity: "critical" as const,
        repository: "repo-api",
        filePath: "src/UserRepository.cs",
      },
    ];

    const matches = correlateApmSignalsWithFindings(
      "tenant-1",
      [...ddSignals, ...dtSignals],
      findings,
    );

    expect(matches.some((m) => m.findingId === "obs-sast-1" && m.runtimeConfirmed)).toBe(true);
    expect(matches.some((m) => m.findingId === "obs-dast-1")).toBe(true);
    expect(matches.some((m) => m.findingId === "obs-sca-1")).toBe(true);
    expect(matches.some((m) => m.findingId === "obs-other-tenant")).toBe(false);
  });
});

describe("Sessão 3 — Dashboard de Insights com RAG", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        json: async () => ({
          data: buildInsightsSnapshot({
            tenantId: "tenant-1",
            project: "GDSAT_ADM_TRIB",
            observations: [
              {
                id: "1",
                tenantId: "tenant-1",
                project: "GDSAT_ADM_TRIB",
                repository: "repo-api",
                severity: "critical",
                category: "Injeção SQL",
                source: "sast",
                status: "open",
              },
            ],
            apmSignals: [
              {
                signalId: "dd-1",
                tenantId: "tenant-1",
                provider: "datadog",
                kind: "trace",
                service: "repo-api",
                project: "GDSAT_ADM_TRIB",
                repository: "repo-api",
                severity: "critical",
                message: "500 SQL error",
                correlatedCount: 1,
                runtimeConfirmed: true,
              },
            ],
          }),
        }),
      }),
    );
  });

  it("cruza observações, APM e hierarquia ASPM com recomendações acionáveis no RAG", async () => {
    const snapshot = buildInsightsSnapshot({
      tenantId: "tenant-1",
      project: "GDSAT_ADM_TRIB",
      observations: [
        {
          id: "1",
          tenantId: "tenant-1",
          project: "GDSAT_ADM_TRIB",
          repository: "repo-api",
          severity: "critical",
          category: "Injeção SQL",
          source: "sast",
          status: "open",
          slaDueAt: new Date("2025-01-01T00:00:00Z"),
        },
      ],
      apmSignals: [
        {
          signalId: "dd-1",
          tenantId: "tenant-1",
          provider: "datadog",
          kind: "trace",
          service: "repo-api",
          project: "GDSAT_ADM_TRIB",
          repository: "repo-api",
          severity: "critical",
          message: "500 error",
          correlatedCount: 1,
          runtimeConfirmed: true,
        },
      ],
    });

    expect(snapshot.metrics.criticalCount).toBe(1);
    expect(snapshot.metrics.slaBreachedCount).toBe(1);
    expect(snapshot.metrics.runtimeCorrelatedCount).toBe(1);
    expect(snapshot.recommendations[0].priority).toBe("P0");

    const rag = await answerInsightsWithRag({
      question: "O que priorizar hoje?",
      snapshot,
      llmFn: async () => {
        throw new Error("Ollama offline in test");
      },
    });
    expect(rag).toContain("Diagnóstico ASPM");
    expect(rag).toContain("repo-api");
  });

  it("renderiza tela de Insights com KPIs, recomendações e Top Repositórios sem bloco RAG inline", async () => {
    render(<InsightsClient />);
    await waitFor(() => {
      expect(screen.getByText("Recomendações Acionáveis")).toBeInTheDocument();
    });
    expect(
      screen.getByText("Top Repositórios (Risco + Runtime APM)"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Copiloto RAG — Análise Cruzada"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("repo-api")).toBeInTheDocument();
  });
});
