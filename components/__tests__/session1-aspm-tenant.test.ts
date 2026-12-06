import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import { clampNumCtx, DEFAULT_NUM_CTX, MAX_NUM_CTX } from "@/lib/ollama";
import {
  chunkSourceForSast,
  toSarifLog,
  validateSastFindings,
} from "@/lib/scanner/sast-anti-fp";
import { parseDBQL } from "@/lib/parseDBQL";
import { resolveEffectiveTenantId } from "@/lib/tenant";

describe("Sessão 1 — Memória 6 GB RAM (Ollama)", () => {
  it("limita num_ctx ao teto de 16384 para caber em 6 GB RAM", () => {
    expect(MAX_NUM_CTX).toBe(16384);
    expect(clampNumCtx()).toBe(DEFAULT_NUM_CTX);
    expect(clampNumCtx(32768)).toBe(16384);
    expect(clampNumCtx(4096)).toBe(4096);
    expect(clampNumCtx(-10)).toBe(DEFAULT_NUM_CTX);
  });
});

describe("Sessão 1 — SAST Anti-Falso Positivo & SARIF", () => {
  const sampleFile = "app/api/users/route.ts";
  const sampleCode = [
    'import { NextRequest } from "next/server";',
    "export async function GET(req: NextRequest) {",
    '  const id = req.nextUrl.searchParams.get("id");',
    '  const query = `SELECT * FROM users WHERE id = ${id}`;',
    "  return Response.json({ query });",
    "}",
  ].join("\n");

  it("aceita achado com evidência literal no código e rejeita alucinações", () => {
    const result = validateSastFindings(
      {
        findings: [
          {
            file: sampleFile,
            line: 4,
            snippet: "SELECT * FROM users WHERE id = ${id}",
            confidence: 0.92,
            remediation: "Usar query parametrizada.",
            severity: "high",
            cwe: "CWE-89",
          },
          {
            file: sampleFile,
            line: 4,
            snippet: "eval(req.body.cmd)",
            confidence: 0.95,
            remediation: "Remover eval.",
          },
          {
            file: sampleFile,
            line: 4,
            snippet: "SELECT * FROM users",
            confidence: 0.3,
            remediation: "Baixa confiança.",
          },
          {
            file: "outro/arquivo.ts",
            line: 1,
            snippet: "anything",
            confidence: 0.9,
            remediation: "Fora do escopo.",
          },
        ],
      },
      { [sampleFile]: sampleCode },
    );

    expect(result.verified).toHaveLength(1);
    expect(result.verified[0].cwe).toBe("CWE-89");
    expect(result.rejected).toHaveLength(3);

    const sarif = toSarifLog("SCAN-1", "ai-sast", result.verified);
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].results).toHaveLength(1);
    expect(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe(
      sampleFile,
    );
  });

  it("divide arquivos grandes em chunks com overlap controlado", () => {
    const bigSource = Array.from({ length: 250 }, (_, i) => `const l${i + 1} = ${i + 1};`).join(
      "\n",
    );
    const chunks = chunkSourceForSast("big.ts", bigSource, {
      maxLines: 100,
      overlapLines: 10,
    });
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[0].endLine).toBe(100);
    expect(chunks[1].startLine).toBe(91);
  });
});

describe("Sessão 1 — Multi-Tenant & DBQL", () => {
  it("permite troca de tenant apenas para admin ativo", () => {
    const t1 = new mongoose.Types.ObjectId().toString();
    const t2 = new mongoose.Types.ObjectId().toString();

    expect(resolveEffectiveTenantId(t1, { requestedTenantId: t2, isAdmin: false })?.toString()).toBe(
      t1,
    );
    expect(resolveEffectiveTenantId(t1, { requestedTenantId: t2, isAdmin: true })?.toString()).toBe(
      t2,
    );
  });

  it("suporta aliases DBQL (repo, proj, sev) e bloqueia injeção de operadores $", () => {
    const parsed = parseDBQL("repo:debit-board AND sev:critical");
    expect(parsed).toEqual({
      $and: [{ repository: "debit-board" }, { severity: "critical" }],
    });

    const blocked = parseDBQL("$where:true");
    expect(blocked).not.toHaveProperty("$where");
  });
});

describe("Sessão 1 — Isolamento de tenantId em buildObservationFilters", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("propaga tenantId para Team, Project e Repository sem vazamento cross-tenant", async () => {
    const tenantId = new mongoose.Types.ObjectId();
    const teamId = new mongoose.Types.ObjectId();
    const projectId = new mongoose.Types.ObjectId();

    const teamFindOne = vi.fn().mockReturnValue({
      select: () => ({
        lean: async () => ({ _id: teamId, isGlobal: false, projectIds: [projectId] }),
      }),
    });
    const projectFind = vi.fn().mockReturnValue({
      select: () => ({
        lean: async () => [{ _id: projectId, name: "CORE-APP" }],
      }),
    });

    vi.doMock("@/models/Team", () => ({ Team: { findOne: teamFindOne } }));
    vi.doMock("@/models/Project", () => ({ Project: { find: projectFind, findOne: vi.fn() } }));
    vi.doMock("@/models/Repository", () => ({ Repository: { findOne: vi.fn() } }));
    vi.doMock("@/models/Tenant", () => ({ Tenant: { findById: vi.fn(), findOne: vi.fn() } }));
    vi.doMock("@/models/User", () => ({ User: { findOne: vi.fn() } }));
    vi.doMock("@/models/VulnerabilityPattern", () => ({
      VulnerabilityPattern: { find: vi.fn() },
    }));
    vi.doMock("@/lib/dbql", () => ({ resolveDbqlString: vi.fn(async () => null) }));

    const { buildObservationFilters } = await import("@/lib/observation-filters");
    const res = await buildObservationFilters({
      tenantId,
      teamId: teamId.toString(),
      range: "all",
    });

    expect(teamFindOne).toHaveBeenCalledWith({ _id: teamId, tenantId });
    expect(projectFind).toHaveBeenCalledWith({ _id: { $in: [projectId] }, tenantId });
    expect(res.allowedProjectNames).toEqual(["CORE-APP"]);
    expect(res.match).toEqual({
      $and: [{ tenantId }, { project: { $in: ["CORE-APP"] } }],
    });
  });
});
