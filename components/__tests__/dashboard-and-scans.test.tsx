import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NAVIGATION } from "@/lib/navigation";
import { Scan, buildScanId } from "@/models/Scan";
import { Repository } from "@/models/Repository";
import { ZapClient, resolveZapConfig } from "@/lib/dast/zap-client";
import { executeDastScanById } from "@/lib/dast/run-dast-job";
import { streamChat } from "@/lib/ollama";

function bridgeZapHttpToFetch(baseUrl: string): void {
  vi.spyOn(http, "request").mockImplementation(((
    options: RequestOptions | URL | string,
    callback?: (response: IncomingMessage) => void,
  ) => {
    const request = new EventEmitter();
    Object.assign(request, {
      setTimeout: vi.fn(),
      destroy: (error?: Error) => {
        if (error) request.emit("error", error);
        return request;
      },
      end: () => {
        const requestPath =
          typeof options === "string"
            ? options
            : options instanceof URL
              ? `${options.pathname}${options.search}`
              : (options.path ?? "/");
        void global
          .fetch(new URL(requestPath, baseUrl))
          .then(async (fetchResponse) => {
            const response = new EventEmitter();
            Object.assign(response, {
              statusCode: fetchResponse.status,
              statusMessage: fetchResponse.statusText,
              setEncoding: vi.fn(),
            });
            callback?.(response as IncomingMessage);
            const body = await fetchResponse.text();
            if (body) response.emit("data", body);
            response.emit("end");
          })
          .catch((error: unknown) => request.emit("error", error));
        return request;
      },
    });
    return request as unknown as ClientRequest;
  }) as typeof http.request);
}

const mockPush = vi.fn();
const mockReplace = vi.fn();
let mockTabParam: string | null = null;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  usePathname: () => "/scans",
  useSearchParams: () =>
    new URLSearchParams(mockTabParam ? `tab=${mockTabParam}` : ""),
}));

const mockSession = {
  user: {
    sub: "user-sub-1",
    name: "Test User",
    email: "test@example.com",
    tenantId: "507f1f77bcf86cd799439011",
    isAdmin: true,
    isActive: true,
    azureSettings: {
      instanceUrl: "https://dev.azure.com",
      azureCollection: "Collection",
    },
  },
  expires: "2099-01-01",
};

const mockUseSession = vi.fn(() => ({
  data: mockSession,
  status: "authenticated" as const,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
}));

import DashboardProfileBar from "@/components/dashboard/DashboardProfileBar";
import DASTScanDrawer from "@/components/dast/DASTScanDrawer";
import ObservationDrawer from "@/components/ObservationDrawer";
import RepositoryDastModal from "@/components/repositories/RepositoryDastModal";
import ScansPage from "@/app/scans/page";

describe("Scan model scanId generation", () => {
  it("gera scanId automaticamente antes da validação do Mongoose", async () => {
    const doc = new Scan({
      tenantId: "507f1f77bcf86cd799439011",
      type: "dast",
      origin: "zap",
      targetUrl: "http://dev.debitboard.com:3000/api",
      projectId: "507f1f77bcf86cd799439022",
      projectName: "GDSAT_ADM_TRIB",
      repositoryId: "507f1f77bcf86cd799439033",
      repositoryName: "dscre-webforms",
      ignoreSsl: true,
    });

    await expect(doc.validate()).resolves.toBeUndefined();
    expect(doc.scanId).toMatch(/^SCAN-\d{8}-[A-Z0-9]{6}$/);
    expect(doc.scanId).toBe(buildScanId(doc._id, doc.scanDate));
    expect(doc.repositoryName).toBe("dscre-webforms");

    const repo = new Repository({
      tenantId: "507f1f77bcf86cd799439011",
      projectId: "507f1f77bcf86cd799439022",
      azureProjectId: "az-proj-1",
      azureRepoId: "az-repo-1",
      name: "dscre-webforms",
      url: "https://dev.azure.com/org/proj/_git/dscre-webforms",
      scanTargetBaseUrl: "https://dscre.empresa.com",
      dastIgnoreSsl: true,
    });
    expect(repo.scanTargetBaseUrl).toBe("https://dscre.empresa.com");
    expect(repo.dastIgnoreSsl).toBe(true);
  });
});

describe("DAST ZAP config & runner (porta 8090 e atomic claim)", () => {
  const prevZapUrl = process.env.ZAP_URL;
  const prevContainer = process.env.RUNNING_IN_CONTAINER;
  const originalFetch = global.fetch;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevZapUrl === undefined) delete process.env.ZAP_URL;
    else process.env.ZAP_URL = prevZapUrl;
    if (prevContainer === undefined) delete process.env.RUNNING_IN_CONTAINER;
    else process.env.RUNNING_IN_CONTAINER = prevContainer;
    global.fetch = originalFetch;
  });

  it("resolve a porta 8090 (local e container) sem colidir com Keycloak na 8080", () => {
    delete process.env.ZAP_URL;
    process.env.RUNNING_IN_CONTAINER = "true";
    expect(resolveZapConfig().baseUrl).toBe("http://debitboard-zap:8090");
  });

  it("marca o scan como failed com errorMessage quando o ZAP está inacessível", async () => {
    process.env.ZAP_URL = "http://debitboard-zap:8090";
    vi.spyOn(ZapClient.prototype, "runFullScan").mockRejectedValue(
      new Error("OWASP ZAP indisponível (simulado)"),
    );

    const updateOne = vi.fn().mockResolvedValue({ modifiedCount: 1 });
    const fakeDb = {
      collection: () => ({
        findOneAndUpdate: vi.fn().mockResolvedValue({
          _id: "507f1f77bcf86cd799439012",
          scanId: "SCAN-20261202-TEST01",
          targetUrl: "http://localhost:3000/api",
          ignoreSsl: true,
          startedAt: new Date(),
        }),
        updateOne,
      }),
    } as any;

    const claimed = await executeDastScanById(
      fakeDb,
      "507f1f77bcf86cd799439012",
    );
    expect(claimed).toBe(true);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "507f1f77bcf86cd799439012" },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "failed",
          errorMessage: expect.stringContaining("OWASP ZAP indisponível"),
        }),
      }),
    );
  });

  it("executa runFullScan completo com spider e active scan sem chamar endpoint inválido setOptionFailOnUnsupportedSslCert", async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);

      if (url.includes("/JSON/core/view/version")) {
        return new Response(JSON.stringify({ version: "2.15.0" }), {
          status: 200,
        });
      }
      if (url.includes("/JSON/core/action/accessUrl")) {
        return new Response(JSON.stringify({ Result: "OK" }), { status: 200 });
      }
      if (url.includes("/JSON/spider/action/scan")) {
        return new Response(JSON.stringify({ scan: "42" }), { status: 200 });
      }
      if (url.includes("/JSON/spider/view/status")) {
        return new Response(JSON.stringify({ status: "100" }), { status: 200 });
      }
      if (url.includes("/JSON/ajaxSpider/")) {
        return new Response(JSON.stringify({ status: "stopped" }), {
          status: 200,
        });
      }
      if (url.includes("/JSON/pscan/view/recordsToScan")) {
        return new Response(JSON.stringify({ recordsToScan: "0" }), {
          status: 200,
        });
      }
      if (url.includes("/JSON/ascan/action/scan")) {
        return new Response(JSON.stringify({ scan: "7" }), { status: 200 });
      }
      if (url.includes("/JSON/ascan/view/status")) {
        return new Response(JSON.stringify({ status: "100" }), { status: 200 });
      }
      if (url.includes("/JSON/core/view/alerts")) {
        return new Response(
          JSON.stringify({
            alerts: [
              {
                name: "Missing Anti-clickjacking Header",
                risk: "Medium",
                confidence: "Medium",
                cweid: "1021",
                url: "http://192.168.31.22:3000/api",
                evidence: "",
                description: "<p>Missing X-Frame-Options</p>",
                solution: "<p>Set header</p>",
                reference: "https://owasp.org",
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    });

    global.fetch = fetchMock as unknown as typeof fetch;
    bridgeZapHttpToFetch("http://debitboard-zap:8090");

    const client = new ZapClient("http://debitboard-zap:8090", "secret-key");
    const progressLog: Array<{ pct: number; message: string }> = [];
    const alerts = await client.runFullScan(
      "http://192.168.31.22:3000/api",
      true,
      (pct, message) => {
        progressLog.push({ pct, message });
      },
    );

    expect(
      requestedUrls.some((u) =>
        u.includes("setOptionFailOnUnsupportedSslCert"),
      ),
    ).toBe(false);
    expect(
      requestedUrls.some((u) => u.includes("/JSON/core/action/accessUrl")),
    ).toBe(true);
    expect(
      requestedUrls.some((u) => u.includes("/JSON/spider/action/scan")),
    ).toBe(true);
    expect(
      requestedUrls.some((u) => u.includes("/JSON/ascan/action/scan")),
    ).toBe(true);
    expect(progressLog.some((p) => p.pct >= 90)).toBe(true);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].name).toBe("Missing Anti-clickjacking Header");
  }, 15000);
});

describe("DASTScanDrawer (exibição completa do erro e repositório associado)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("exibe o texto completo do erro, repositório associado e desabilita Re-executar quando em andamento", async () => {
    const fullError =
      'ZAP API Error: 400 Bad Request - {"code":"bad_action","message":"Bad Action - detalhe completo do erro que não deve ser cortado"}';
    let currentStatus: "failed" | "running" = "failed";

    global.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        _id: "507f1f77bcf86cd799439099",
        targetUrl: "http://192.168.31.22:3000/api",
        teamName: "GDSAT",
        projectName: "GDSAT_ADM_TRIB",
        repositoryId: "507f1f77bcf86cd799439033",
        repositoryName: "dscre-webforms",
        ignoreSsl: true,
        status: currentStatus,
        createdAt: "2026-12-02T20:58:57.000Z",
        error: currentStatus === "failed" ? fullError : undefined,
        progress:
          currentStatus === "running"
            ? {
                completed: 35,
                total: 100,
                stage: "spider",
                message: "Spider: 35%",
              }
            : undefined,
        findings: [],
      }),
    })) as unknown as typeof fetch;

    const { rerender } = render(
      <DASTScanDrawer
        scanId="507f1f77bcf86cd799439099"
        onClose={vi.fn()}
        onRerun={vi.fn()}
        rerunning={false}
      />,
    );

    expect(await screen.findByText("Motivo da falha")).toBeTruthy();
    expect(screen.getByText(fullError)).toBeTruthy();
    expect(
      screen.getByText("GDSAT / GDSAT_ADM_TRIB / dscre-webforms"),
    ).toBeTruthy();
    const rerunBtn = screen.getByRole("button", { name: /Re-executar/i });
    expect(rerunBtn).toBeEnabled();

    currentStatus = "running";
    rerender(
      <DASTScanDrawer
        key="running-check"
        scanId="507f1f77bcf86cd799439099"
        onClose={vi.fn()}
        onRerun={vi.fn()}
        rerunning={false}
      />,
    );

    expect(await screen.findByText(/Spider: 35%/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Re-executar/i })).toBeDisabled();
  });
});

describe("DashboardProfileBar & useDashboardProfiles", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockUseSession.mockReturnValue({
      data: mockSession,
      status: "authenticated",
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("carrega e exibe os layouts salvos do dashboard após autenticação", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          {
            _id: "prof-1",
            name: "Visão Executiva",
            kind: "dashboard",
            visibility: "shared",
            sub: "user-sub-1",
            favorites: ["user-sub-1"],
            layout: [],
          },
          {
            _id: "prof-2",
            name: "Painel TV NOC",
            kind: "tv",
            visibility: "public",
            sub: "other-sub",
            favorites: [],
            layout: [],
          },
        ],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<DashboardProfileBar />);

    const trigger = await screen.findByRole("button");
    await user.click(trigger);

    expect(await screen.findByText("Visão Executiva")).toBeTruthy();
    expect(screen.getByText("Painel TV NOC")).toBeTruthy();
    expect(screen.queryByText("Nenhum Layout salvo ainda.")).not.toBeTruthy();
  });
});

describe("ScansPage unificada (SAST, DAST e Azure Code Search)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockTabParam = null;
    mockPush.mockReset();
    mockReplace.mockReset();
    mockUseSession.mockReturnValue({
      data: mockSession,
      status: "authenticated",
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("exige associação a Projeto/Repositório ao iniciar DAST, sem seleção Angular/HTML/API, e atualiza o grid imediatamente", async () => {
    const user = userEvent.setup();
    let dastCreated = false;
    let reconciled = false;

    const fetchMock = vi
      .fn()
      .mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
        const u = url.toString();

        if (u.includes("/api/teams")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              data: [
                {
                  _id: "team-1",
                  name: "GDSAT",
                  isGlobal: false,
                  projectIds: ["proj-1"],
                },
              ],
            }),
          });
        }
        if (u.includes("/api/projects")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              data: [
                { _id: "proj-1", name: "GDSAT_ADM_TRIB", teamId: "team-1" },
              ],
            }),
          });
        }
        if (u.includes("/api/repositories")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              data: [
                {
                  _id: "repo-1",
                  name: "dscre-webforms",
                  projectId: "proj-1",
                  scanTargetBaseUrl: null,
                  project: {
                    _id: "proj-1",
                    name: "GDSAT_ADM_TRIB",
                    teamId: "team-1",
                  },
                  team: { _id: "team-1", name: "GDSAT" },
                },
              ],
            }),
          });
        }

        if (u.includes("/api/dast/reconcile") && init?.method === "POST") {
          reconciled = true;
          return Promise.resolve({
            ok: true,
            json: async () => ({ success: true }),
          });
        }

        if (u.includes("/api/dast/run") && init?.method === "POST") {
          dastCreated = true;
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              jobId: "scan-dast-new",
              scanId: "SCAN-20261202-CCCCCC",
            }),
          });
        }

        if (u.includes("/api/scans")) {
          const baseRows = [
            {
              _id: "scan-sast-1",
              scanId: "SCAN-20261201-AAAAAA",
              type: "sast",
              origin: "azure-search-code",
              scanDate: "2026-12-01T12:00:00.000Z",
              status: "running",
              totalOccurrences: 4,
              patternCount: 10,
              failedPatterns: 0,
              profileName: "Padrão SAST",
              progress: {
                completed: 5,
                total: 10,
                stage: "searching",
                message: "Buscando 5/10 patterns...",
              },
            },
            {
              _id: "scan-dast-fail",
              scanId: "SCAN-20261201-BBBBBB",
              type: "dast",
              origin: "zap",
              scanDate: "2026-12-01T13:00:00.000Z",
              status: "failed",
              totalOccurrences: 0,
              patternCount: 0,
              failedPatterns: 0,
              targetUrl: "https://app.debitboard.local",
              errorMessage: "Timeout ao conectar ao OWASP ZAP",
            },
          ];

          const rows = dastCreated
            ? [
                {
                  _id: "scan-dast-new",
                  scanId: "SCAN-20261202-CCCCCC",
                  type: "dast",
                  origin: "zap",
                  scanDate: "2026-12-02T13:45:00.000Z",
                  status: "pending",
                  totalOccurrences: 0,
                  patternCount: 0,
                  failedPatterns: 0,
                  teamId: "team-1",
                  teamName: "GDSAT",
                  projectId: "proj-1",
                  projectName: "GDSAT_ADM_TRIB",
                  repositoryId: "repo-1",
                  repositoryName: "dscre-webforms",
                  targetUrl: "http://dev.debitboard.com:3000/api",
                  progress: {
                    completed: 0,
                    total: 100,
                    stage: "queued",
                    message: "Aguardando worker DAST",
                  },
                },
                ...baseRows,
              ]
            : baseRows;

          return Promise.resolve({
            ok: true,
            json: async () => ({
              data: rows,
              total: rows.length,
              page: 1,
              limit: 10,
              totalPages: 1,
              hasActive: true,
              inconsistentDastScanCount: reconciled ? 0 : 1,
              orphanDastObservationCount: 0,
              activeScans: rows.filter(
                (r) => r.status === "running" || r.status === "pending",
              ),
            }),
          });
        }

        return Promise.resolve({ ok: true, json: async () => ({}) });
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<ScansPage />);

    expect(
      (await screen.findAllByText("SCAN-20261201-AAAAAA")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(/Executando · 50%/)).toBeTruthy();
    expect(screen.getByText("Buscando 5/10 patterns...")).toBeTruthy();
    expect(screen.getByText("Timeout ao conectar ao OWASP ZAP")).toBeTruthy();
    expect(
      screen.getByText(/Registros DAST legados sem Projeto\/Repositório real/i),
    ).toBeTruthy();

    // Abre o modal unificado de Novo Scan e escolhe DAST
    await user.click(screen.getByLabelText("Novo Scan"));
    const dialog = screen.getByRole("dialog", {
      name: "Novo Scan de Segurança",
    });
    expect(dialog).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: /DAST/i }));

    // Não existe seleção de Angular/HTML/API
    expect(within(dialog).queryByText("Angular / SPA")).not.toBeTruthy();
    expect(within(dialog).queryByText("HTML / SSR")).not.toBeTruthy();
    expect(within(dialog).queryByText("API / REST")).not.toBeTruthy();

    await user.type(
      within(dialog).getByLabelText("URL Alvo"),
      "http://dev.debitboard.com:3000/api",
    );

    // Sem repositório selecionado, botão Iniciar Scan DAST permanece desabilitado
    const startBtn = within(dialog).getByRole("button", {
      name: /Iniciar Scan DAST/i,
    });
    expect((startBtn as HTMLButtonElement).disabled).toBe(true);

    // Seleciona Time > Projeto > Repositório
    const teamSelect = within(dialog).getByRole("combobox", { name: "Time" });
    await waitFor(() =>
      expect((teamSelect as HTMLSelectElement).disabled).toBe(false),
    );
    await user.selectOptions(teamSelect, "team-1");
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Projeto" }),
      "proj-1",
    );
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Repositório" }),
      "repo-1",
    );

    await user.click(
      within(dialog).getByLabelText(/Ignorar erros de certificado/i),
    );
    expect((startBtn as HTMLButtonElement).disabled).toBe(false);
    await user.click(startBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/dast/run",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            targetUrl: "http://dev.debitboard.com:3000/api",
            ignoreSsl: true,
            teamId: "team-1",
            projectId: "proj-1",
            repositoryId: "repo-1",
          }),
        }),
      );
    });

    // Novo scan e seu Projeto / Repositório aparecem imediatamente no grid
    expect(
      (await screen.findAllByText("SCAN-20261202-CCCCCC")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("GDSAT_ADM_TRIB / dscre-webforms")).toBeTruthy();

    // Testa limpeza de registros legados inconsistentes via botão do banner
    await user.click(
      screen.getByRole("button", { name: /Limpar inconsistentes/i }),
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/dast/reconcile",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "cleanup" }),
        }),
      );
    });
  });

  it("permite alternar para a aba Azure Code Search a partir do modal", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [],
        total: 0,
        hasActive: false,
        activeScans: [],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<ScansPage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    await user.click(screen.getByLabelText("Novo Scan"));
    const dialog = screen.getByRole("dialog", {
      name: "Novo Scan de Segurança",
    });
    await user.click(
      within(dialog).getByRole("button", { name: /Azure Code Search/i }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: /Abrir Azure Code Search/i }),
    );

    expect(mockReplace).toHaveBeenCalledWith("/scans?tab=azure-search-code", {
      scroll: false,
    });
  });

  it("mantém NAVIGATION sincronizado com as rotas de scan existentes", () => {
    const primaryScans = NAVIGATION.filter(
      (n) =>
        n.slot === "primary" &&
        (n.href === "/scans" || n.href === "/sast" || n.href === "/dast"),
    );
    expect(primaryScans.map((n) => n.href)).toEqual(["/scans"]);

    for (const item of NAVIGATION) {
      if (item.href === "#") continue;
      const rel =
        item.href === "/" ? "page.tsx" : `${item.href.slice(1)}/page.tsx`;
      expect(fs.existsSync(path.join(process.cwd(), "app", rel))).toBe(true);
    }
  });
});

describe("ObservationDrawer & RepositoryDastModal (fluxo DAST)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("exibe origem OWASP ZAP (DAST), evidência e Acessar repositório no ObservationDrawer", () => {
    render(
      <ObservationDrawer
        observation={
          {
            _id: "6b10d7656ea3a2395ceba30a" as any,
            fileName: "Multiple X-Frame-Options Header Entries",
            filePath: "/sistemas/DSCRE/SSL/ASLibrary/Login",
            project: "GDSAT_ADM_TRIB",
            repository: "dscre-webforms",
            branch: "live",
            category: "DAST",
            severity: "high",
            status: "open",
            hitCount: 1,
            slaHours: 72,
            scanOrigin: "zap",
            scanType: "dast",
            targetUrl:
              "https://servicos.sefaz.ba.gov.br/sistemas/DSCRE/SSL/ASLibrary/",
            repositoryUrl:
              "https://dev.azure.com/org/GDSAT_ADM_TRIB/_git/dscre-webforms",
            snippet:
              "**URL:** https://servicos.sefaz.ba.gov.br/Login\n\n**Evidência (OWASP ZAP):**\n```text\nX-Frame-Options: SAMEORIGIN\n```",
            pattern: {
              name: "Multiple X-Frame-Options Header Entries",
              score: 6,
              description: "Header duplicado.",
              recommendation: "Unificar header.",
            },
          } as any
        }
        users={[]}
        azureSettings={null}
        onClose={vi.fn()}
        onUpdateAssignee={vi.fn()}
      />,
    );

    expect(screen.getByText("OWASP ZAP (DAST)")).toBeTruthy();
    expect(screen.queryByText(/Azure DevOps Search Code/i)).not.toBeTruthy();
    expect(screen.getByText("Evidência OWASP ZAP")).toBeTruthy();
    expect(screen.getByText(/X-Frame-Options: SAMEORIGIN/)).toBeTruthy();

    const repoLink = screen.getByRole("link", { name: /Acessar repositório/i });
    expect(repoLink).toHaveAttribute(
      "href",
      "https://dev.azure.com/org/GDSAT_ADM_TRIB/_git/dscre-webforms",
    );
    expect(
      screen.queryByRole("link", { name: /Ver no Azure DevOps/i }),
    ).not.toBeTruthy();
  });

  it("RepositoryDastModal salva URL via PATCH e envia targetUrl/ignoreSsl ao iniciar DAST", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        repository: {
          _id: "repo-1",
          scanTargetBaseUrl: "https://app.teste.com",
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const onSaved = vi.fn();
    const onRunDast = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <RepositoryDastModal
        repository={{
          _id: "repo-1",
          name: "dscre-webforms",
          project: { _id: "proj-1", name: "GDSAT_ADM_TRIB" },
          team: { _id: "team-1", name: "GDSAT" },
        }}
        onClose={onClose}
        onSaved={onSaved}
        onRunDast={onRunDast}
      />,
    );

    await user.type(screen.getByLabelText("URL Alvo"), "https://app.teste.com");
    await user.click(screen.getByLabelText(/Ignorar erros de certificado/i));
    await user.click(
      screen.getByRole("button", { name: /Salvar e Iniciar DAST/i }),
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/repositories/repo-1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            scanTargetBaseUrl: "https://app.teste.com",
            dastIgnoreSsl: true,
          }),
        }),
      );
      expect(onSaved).toHaveBeenCalled();
      expect(onRunDast).toHaveBeenCalledWith("repo-1", {
        targetUrl: "https://app.teste.com",
        ignoreSsl: true,
      });
    });
  });

  it("executeDastScanById resolve scanTargetBaseUrl do repositório e marca observations ausentes como resolved", async () => {
    const bulkWrite = vi.fn().mockResolvedValue({ modifiedCount: 1 });
    const insertManyEvents = vi.fn().mockResolvedValue({ insertedCount: 1 });

    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/JSON/core/view/version")) {
        return new Response(JSON.stringify({ version: "2.15.0" }), {
          status: 200,
        });
      }
      if (url.includes("/JSON/core/action/accessUrl")) {
        return new Response(JSON.stringify({ Result: "OK" }), { status: 200 });
      }
      if (url.includes("/JSON/spider/action/scan")) {
        return new Response(JSON.stringify({ scan: "1" }), { status: 200 });
      }
      if (url.includes("/JSON/spider/view/status")) {
        return new Response(JSON.stringify({ status: "100" }), { status: 200 });
      }
      if (url.includes("/JSON/ajaxSpider/")) {
        return new Response(JSON.stringify({ status: "stopped" }), {
          status: 200,
        });
      }
      if (url.includes("/JSON/pscan/view/recordsToScan")) {
        return new Response(JSON.stringify({ recordsToScan: "0" }), {
          status: 200,
        });
      }
      if (url.includes("/JSON/ascan/action/scan")) {
        return new Response(JSON.stringify({ scan: "2" }), { status: 200 });
      }
      if (url.includes("/JSON/ascan/view/status")) {
        return new Response(JSON.stringify({ status: "100" }), { status: 200 });
      }
      if (url.includes("/JSON/core/view/alerts")) {
        return new Response(JSON.stringify({ alerts: [] }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;
    bridgeZapHttpToFetch("http://debitboard-zap:8090");

    const fakeDb = {
      collection: (name: string) => {
        if (name === "scans") {
          return {
            findOneAndUpdate: vi.fn().mockResolvedValue({
              _id: "507f1f77bcf86cd799439055",
              tenantId: "507f1f77bcf86cd799439011",
              scanId: "SCAN-20261203-RESOLV",
              repositoryId: "507f1f77bcf86cd799439033",
              projectName: "GDSAT_ADM_TRIB",
              repositoryName: "dscre-webforms",
              startedAt: new Date(),
            }),
            updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
          };
        }
        if (name === "repositories") {
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: "507f1f77bcf86cd799439033",
              name: "dscre-webforms",
              scanTargetBaseUrl: "https://servicos.empresa.gov.br/app",
              dastIgnoreSsl: true,
            }),
          };
        }
        if (name === "connectorconfigs") {
          return { findOne: vi.fn().mockResolvedValue(null) };
        }
        if (name === "observations") {
          return {
            find: () => ({
              project: () => ({
                toArray: vi.fn().mockResolvedValue([
                  {
                    _id: "obs-open-1",
                    patternId: "pat-1",
                    query: "Missing X-Frame-Options",
                    filePath: "/Login",
                    status: "open",
                    recurrenceCount: 0,
                  },
                  {
                    _id: "obs-wontfix-1",
                    patternId: "pat-2",
                    query: "Server Header",
                    filePath: "/",
                    status: "wont_fix",
                    recurrenceCount: 0,
                  },
                ]),
              }),
            }),
            bulkWrite,
          };
        }
        if (name === "observationevents") {
          return { insertMany: insertManyEvents };
        }
        return {};
      },
    } as any;

    const claimed = await executeDastScanById(
      fakeDb,
      "507f1f77bcf86cd799439055",
    );
    expect(claimed).toBe(true);
    expect(bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { _id: "obs-open-1" },
            update: {
              $set: expect.objectContaining({
                status: "resolved",
                resolvedReason: "scan-not-found",
              }),
            },
          },
        },
      ],
      { ordered: false },
    );
    expect(insertManyEvents).toHaveBeenCalledWith([
      expect.objectContaining({
        type: "resolved",
        observationIds: ["obs-open-1"],
        reason: "scan-not-found",
      }),
    ]);
  }, 15000);

  it("streamChat reporta erro HTTP real do Ollama sem lançar Invalid state: ReadableStream is locked", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response('{"error":"model llama3.2 not found"}', {
        status: 404,
        statusText: "Not Found",
      }),
    ) as unknown as typeof fetch;

    const gen = streamChat([{ role: "user", content: "analise" }]);
    await expect(gen.next()).rejects.toThrow(
      /Ollama HTTP 404:.*llama3\.2 not found/,
    );
  });
});
