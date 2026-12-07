import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  DEFAULT_CICD_POLICY,
  evaluateBreakBuildPolicy,
  hashWebhookSecret,
  verifyWebhookSignature,
} from "@/lib/cicd/policy-evaluator";
import {
  normalizeFindingsBatch,
  normalizeSeverity,
} from "@/lib/connectors/connector-manifest";
import { listConnectorManifests } from "@/lib/scanner/scanner-registry";

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { tenantId: "67a1b2c3d4e5f6a7b8c9d0e1", organization: "SEFAZ-BA" } },
  }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("project=GDSAT_ADM_TRIB&repository=dscre-webforms"),
}));

vi.mock("@/hooks/useLocalSettings", () => ({
  useTeam: () => ["team-1"],
}));

vi.mock("@/hooks/useTeams", () => ({
  useTeams: () => ({
    teams: [{ _id: "team-1", name: "AppSec Core", isGlobal: false }],
  }),
}));

import TenantHierarchyBreadcrumb from "@/components/aspm/TenantHierarchyBreadcrumb";

describe("Sessão 2 — Política CI/CD & PR Gate", () => {
  it("bloqueia build quando excede limite de severidade e ignora baixa confiança", () => {
    const result = evaluateBreakBuildPolicy(
      { ...DEFAULT_CICD_POLICY, maxHigh: 0, minConfidence: 0.7 },
      [
        {
          title: "SQL Injection",
          severity: "high",
          file: "app/api/users/route.ts",
          line: 14,
          confidence: 0.91,
          remediation: "Parametrizar consulta SQL.",
        },
        {
          title: "Falso positivo provável",
          severity: "critical",
          confidence: 0.4,
        },
      ],
      { repository: "dscre-webforms", prId: "42", branch: "feat/auth" },
    );

    expect(result.breakBuild).toBe(true);
    expect(result.status).toBe("failed");
    expect(result.counts.high).toBe(1);
    expect(result.counts.critical).toBe(0);
    expect(result.ignoredLowConfidenceCount).toBe(1);
    expect(result.commentMarkdown).toContain("BREAK BUILD");
    expect(result.commentMarkdown).toContain("PR #42");
  });

  it("valida assinatura HMAC-SHA256 de webhook de PR", () => {
    const raw = '{"prId":"42"}';
    const secret = "super-secret-token";
    const hash = hashWebhookSecret(secret);

    expect(verifyWebhookSignature(raw, secret, hash)).toBe(true);
    expect(verifyWebhookSignature(raw, "wrong-secret", hash)).toBe(false);
  });
});

describe("Sessão 2 — Conectores Versionados & Normalização Unificada", () => {
  it("expõe manifestos versionados e normaliza achados com fingerprint por tenantId", () => {
    const manifests = listConnectorManifests();
    expect(manifests.some((m) => m.id === "datadog-security" && m.version === "1.0.0")).toBe(true);
    expect(manifests.some((m) => m.id === "dynatrace-appsec")).toBe(true);
    expect(normalizeSeverity("BLOCKER")).toBe("critical");

    const t1 = normalizeFindingsBatch({
      tenantId: "tenant-1",
      connectorId: "ai-sast",
      findings: [{ title: "XSS", severity: "error", file: "a.tsx", line: 10 }],
    });
    const t2 = normalizeFindingsBatch({
      tenantId: "tenant-2",
      connectorId: "ai-sast",
      findings: [{ title: "XSS", severity: "error", file: "a.tsx", line: 10 }],
    });

    expect(t1[0].severity).toBe("high");
    expect(t1[0].fingerprint).not.toBe(t2[0].fingerprint);
  });
});

describe("Sessão 2 — Navegação ASPM (Tenant > Team > Project > Repository)", () => {
  it("renderiza breadcrumb acessível com os 4 níveis da hierarquia", () => {
    render(<TenantHierarchyBreadcrumb />);
    const nav = screen.getByRole("navigation", { name: "Hierarquia ASPM" });
    expect(nav).toHaveTextContent("SEFAZ-BA");
    expect(nav).toHaveTextContent("AppSec Core");
    expect(nav).toHaveTextContent("GDSAT_ADM_TRIB");
    expect(nav).toHaveTextContent("dscre-webforms");
  });
});
