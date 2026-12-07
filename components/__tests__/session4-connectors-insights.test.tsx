import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
} from "@/lib/security/secret-box";
import { buildInsightsSnapshot } from "@/lib/ai/insights-rag";
import { NAVIGATION } from "@/lib/navigation";

describe("Sessão 4 — Segurança FIPS 140-3, Navegação e Insights Dinâmicos", () => {
  it("criptografa, descriptografa e mascara segredos com AES-256-GCM", () => {
    const raw = "sk-proj-super-secret-token-9876";
    const enc = encryptSecret(raw);
    expect(enc.startsWith("enc:v1:")).toBe(true);
    expect(enc).not.toContain(raw);
    expect(decryptSecret(enc)).toBe(raw);
    expect(maskSecret(enc)).toBe("••••9876");
  });

  it("removeu o item legado 'Integrations (Azure)' da navegação", () => {
    const azureLegacy = NAVIGATION.find(
      (item) => item.label === "Integrations (Azure)",
    );
    expect(azureLegacy).toBeUndefined();
  });

  it("gera recomendações dinâmicas reativas a DBQL, Time, Período e correlação de criticidade", () => {
    const snapshot = buildInsightsSnapshot({
      tenantId: "t1",
      teamId: "team-sec",
      dbql: "severity:critical",
      rangeLabel: "7d",
      observations: [
        {
          id: "o1",
          tenantId: "t1",
          teamId: "team-sec",
          project: "payments-api",
          repository: "checkout-svc",
          severity: "critical",
          category: "SQL Injection",
          source: "sast",
          status: "open",
        },
        {
          id: "o2",
          tenantId: "t1",
          teamId: "team-sec",
          project: "payments-api",
          repository: "checkout-svc",
          severity: "high",
          category: "SQL Injection",
          source: "dast",
          status: "open",
        },
      ],
      apmSignals: [],
    });

    expect(snapshot.hierarchy.dbql).toBe("severity:critical");
    expect(snapshot.hierarchy.rangeLabel).toBe("7d");
    expect(snapshot.recommendations.length).toBeGreaterThan(0);

    const hasSqlRec = snapshot.recommendations.some(
      (r) =>
        r.title.includes("SQL Injection") &&
        r.criticalityCorrelation?.level === "critical",
    );
    expect(hasSqlRec).toBe(true);
  });
});
