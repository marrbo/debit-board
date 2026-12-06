// app/api/sast/run/route.ts
import { NextResponse, type NextRequest } from "next/server";
import {
  connectToDatabase,
  insertManyBatched,
  bulkWriteBatched,
} from "@/lib/mongodb";
import { User } from "@/models/User";
import { Tenant } from "@/models/Tenant";
import { VulnerabilityPattern } from "@/models/VulnerabilityPattern";
import { ScanProfile } from "@/models/ScanProfile";
import { Scan, buildScanId } from "@/models/Scan";
import { SASTScanResult } from "@/models/SASTScanResult";
import { Observation } from "@/models/Observation";
import { executeSearch } from "@/lib/azureSearch";
import mongoose from "mongoose";
import type { SearchItem } from "@/lib/types";
import type { IScanProfile } from "@/types/IScanProfile";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";
import { aggregateRisk, type RiskFinding, type RiskSeverity } from "@/lib/risk";
import { resolveScanScope } from "@/lib/scan-context";
import {
  recordScanEvents,
  type ScanEventSource,
} from "@/lib/observation-events";
import https from "node:https";
import {
  runAiSastAnalysis,
  type AiSastSourceFile,
} from "@/lib/sast/ai-sast-engine";
import type { AiSastDomain } from "@/types/IVulnerabilityPattern";
import { buildAzureCollectionBaseUrl } from "@/lib/azure-url";

// ============================================================
// CONSTANTES DE EXCLUSÃO
// ============================================================
const EXCLUDED_DIRS = [
  "node_modules",
  "bin",
  "obj",
  "dist",
  "build",
  ".git",
  "__pycache__",
  "venv",
  "vendor",
  ".next",
  ".nuxt",
  "coverage",
  ".gradle",
  ".idea",
  ".vscode",
  "target",
  "tmp",
  "temp",
  "logs",
  "log",
  "packages",
  "files",
  "uploads",
  "bower_components",
  ".cache",
  "public/assets",
];

const EXCLUDED_FILE_EXTENSIONS = [
  ".min.js",
  ".min.css",
  ".map",
  ".lock",
  ".bundle.js",
  ".bundle.min.js",
  ".minified.js",
  ".minified.css",
];

// ============================================================
// PARALELISMO
// ============================================================
const SEARCH_CONCURRENCY = 8;

const AI_DOMAIN_SEARCH_TERMS: Record<AiSastDomain, string> = {
  injection_access: "eval OR exec OR query OR select",
  auth_access_control: "jwt OR auth OR role OR session",
  crypto_secrets_fips: "secret OR password OR apiKey OR md5",
  ssrf_deserialization_xss: "fetch OR axios OR innerHTML OR dangerouslySetInnerHTML",
  supply_chain_iac_cves: "FROM OR dependency OR dependencies OR version",
};

function deriveSearchFallback(pattern: Record<string, any>): string {
  const preFilter =
    typeof pattern.preFilterRegex === "string" ? pattern.preFilterRegex : "";
  if (preFilter) {
    const tokens = preFilter
      .split(/[^a-zA-Z0-9_]+/)
      .map((t: string) => t.trim())
      .filter((t: string) => t.length >= 3)
      .slice(0, 4);
    if (tokens.length > 0) return tokens.join(" OR ");
  }
  const domain = pattern.promptDomain as AiSastDomain | undefined;
  if (domain && AI_DOMAIN_SEARCH_TERMS[domain]) {
    return AI_DOMAIN_SEARCH_TERMS[domain];
  }
  return "";
}

async function fetchAzureFileText(
  urlString: string,
  authHeader: string,
  ignoreTls: boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const agent = new https.Agent({ rejectUnauthorized: !ignoreTls });
    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        method: "GET",
        headers: { Authorization: authHeader },
        agent,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          if (data.length < 16384) data += chunk;
        });
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve(data.slice(0, 16384));
          } else {
            reject(new Error(`HTTP ${res.statusCode}`));
          }
        });
      },
    );
    req.setTimeout(10000, () => {
      req.destroy(new Error("Timeout fetching Azure file"));
    });
    req.on("error", reject);
    req.end();
  });
}

function createLimiter(concurrency: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  const release = () => {
    active--;
    const next = queue.shift();
    if (next && active < concurrency) next();
  };

  return <T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const start = () => {
        active++;
        Promise.resolve()
          .then(() => fn())
          .then(
            (value) => {
              resolve(value);
              release();
            },
            (error) => {
              reject(error);
              release();
            },
          );
      };
      if (active < concurrency) start();
      else queue.push(start);
    });
}

function isExcludedPath(filePath: string): boolean {
  if (!filePath) return false;
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const parts = normalized.split("/");
  if (parts.some((part) => EXCLUDED_DIRS.includes(part))) return true;
  const lowerPath = normalized.toLowerCase();
  if (EXCLUDED_FILE_EXTENSIONS.some((ext) => lowerPath.endsWith(ext)))
    return true;
  return false;
}

function observationKey(
  patternId: string,
  project: string,
  repository: string,
  filePath: string,
): string {
  return `${patternId}|${project}|${repository}|${filePath}`;
}

/**
 * Sobrevivente em empate de duplicatas: prefere status ativo (`open`);
 * em caso de mesmo status, prefere `firstSeen` mais antigo. Preserva
 * histórico (a observação original), descarta a duplicata tardia.
 */
function pickSurvivor(current: any, challenger: any): boolean {
  const currentActive = current.status === "open";
  const challengerActive = challenger.status === "open";
  if (currentActive !== challengerActive) return currentActive;
  return (
    new Date(current.firstSeen).getTime() <=
    new Date(challenger.firstSeen).getTime()
  );
}

interface PatternFetchOutcome {
  patternIdStr: string;
  query: string;
  category: string;
  severity: string;
  slaHours: number;
  name: string;
  results: SearchItem[] | null;
  error: string | null;
}

/**
 * Executa o SAST Scanner sobre os patterns selecionados.
 *
 * Modos de seleção (ordem de prioridade):
 *   1. `patternIds` → lista explícita de patterns.
 *   2. `rerunOfScanId` + `mode` → reexecuta a partir de um scan anterior.
 *      - `mode: "failed"` → apenas patterns que falharam.
 *      - `mode: "full"`   → todos os patterns do scan (default).
 *   3. `profileId` → patterns do perfil escolhido.
 *   4. Nenhum → todos os patterns ativos (Default).
 *
 * @summary Executa SAST Scanner
 * @tags Sast, Run
 * @route POST /api/sast/run
 * @async
 * @function POST
 * @param {NextRequest} req - Corpo:
 *   `{ patternIds?: string[], rerunOfScanId?: string, mode?: "full" | "failed", profileId?: string | null }`.
 * @returns {Promise<NextResponse>} Resultado do scan.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireSession();
    if (auth.ok === false) return auth.response;

    await connectToDatabase();
    const dbUser = await User.findOne({ sub: auth.user.sub });

    let tenant = null;
    const tenantIdCandidate = dbUser?.tenantId;

    if (
      !tenant &&
      tenantIdCandidate &&
      mongoose.Types.ObjectId.isValid(tenantIdCandidate)
    ) {
      tenant = await Tenant.findById(tenantIdCandidate);
    }

    if (!tenant || !tenant.azureSettings) {
      return NextResponse.json(
        { error: "Azure settings not configured." },
        { status: 400 },
      );
    }

    const body = await req.json().catch(() => ({}));

    const rawPatternIds: unknown = body?.patternIds;
    const explicitPatternIds: string[] | null =
      Array.isArray(rawPatternIds) &&
      rawPatternIds.length > 0 &&
      rawPatternIds.every((id) => typeof id === "string" && id.length > 0)
        ? (rawPatternIds as string[])
        : null;

    const rawRerunOfScanId: unknown = body?.rerunOfScanId;
    const rerunOfScanId =
      typeof rawRerunOfScanId === "string" ? rawRerunOfScanId : null;

    const rawMode: unknown = body?.mode;
    const mode: "full" | "failed" = rawMode === "failed" ? "failed" : "full";

    const rawProfileId: unknown = body?.profileId;
    const profileId = typeof rawProfileId === "string" ? rawProfileId : null;

    let scopeTeamId = typeof body?.teamId === "string" ? body.teamId : null;
    let scopeProjectId =
      typeof body?.projectId === "string" ? body.projectId : null;
    let scopeRepositoryId =
      typeof body?.repositoryId === "string" ? body.repositoryId : null;

    // ============================================================
    // SELEÇÃO DE PATTERNS
    // Prioridade: patternIds > rerunOfScanId > profileId > todos.
    // ============================================================
    const baseSastCriteria: Record<string, unknown> = {
      enabled: true,
      deprecated: { $ne: true },
      origin: "debit-board",
      category: { $ne: "DAST" },
      dbId: { $not: /^ZAP-/i },
      queryPattern: { $exists: true, $nin: ["", null] },
    };

    let patternFilter: Record<string, unknown> = { ...baseSastCriteria };
    let profileName: string | null = null;
    let requestedPatternIds: string[] | null = null;
    let selectionSource: "explicit" | "rerun" | "profile" | "default" =
      "default";

    if (explicitPatternIds) {
      requestedPatternIds = explicitPatternIds;
      patternFilter = {
        ...baseSastCriteria,
        _id: { $in: explicitPatternIds },
      };
      selectionSource = "explicit";
    } else if (rerunOfScanId) {
      const scanObjId = toObjectId(rerunOfScanId);
      if (!scanObjId) {
        return NextResponse.json(
          { error: "rerunOfScanId inválido." },
          { status: 400 },
        );
      }

      const [priorResult, priorScan] = await Promise.all([
        SASTScanResult.findOne({
          scanId: scanObjId,
          tenantId: tenant._id,
        }).lean(),
        Scan.findOne({ _id: scanObjId, tenantId: tenant._id })
          .select("teamId projectId repositoryId")
          .lean(),
      ]);

      if (!scopeRepositoryId && !scopeProjectId && !scopeTeamId && priorScan) {
        scopeTeamId = priorScan.teamId ? String(priorScan.teamId) : null;
        scopeProjectId = priorScan.projectId
          ? String(priorScan.projectId)
          : null;
        scopeRepositoryId = priorScan.repositoryId
          ? String(priorScan.repositoryId)
          : null;
      }

      if (!priorResult) {
        return NextResponse.json(
          { error: "Resultado do scan anterior não encontrado." },
          { status: 404 },
        );
      }

      requestedPatternIds = priorResult.patterns
        .filter((p) => (mode === "failed" ? Boolean(p.error) : true))
        .map((p) => p.patternId.toString());

      if (requestedPatternIds.length === 0) {
        return NextResponse.json(
          {
            error:
              mode === "failed"
                ? "Nenhum pattern com falha no scan anterior."
                : "Scan anterior não possui patterns registrados.",
          },
          { status: 400 },
        );
      }

      patternFilter = {
        _id: { $in: requestedPatternIds },
        enabled: true,
        deprecated: { $ne: true },
      };
      selectionSource = "rerun";
    } else if (profileId) {
      const profileObjectId = toObjectId(profileId);
      if (!profileObjectId) {
        return NextResponse.json(
          { error: "Perfil inválido." },
          { status: 400 },
        );
      }

      const profile = await ScanProfile.findOne({
        _id: profileObjectId,
        sub: auth.user.sub,
      }).lean<IScanProfile>();

      if (!profile) {
        return NextResponse.json(
          { error: "Perfil não encontrado." },
          { status: 404 },
        );
      }

      requestedPatternIds = profile.patternIds.map((id) => id.toString());
      patternFilter = {
        _id: { $in: profile.patternIds },
        enabled: true,
        deprecated: { $ne: true },
      };
      profileName = profile.name;
      selectionSource = "profile";
    }

    const settings = tenant.azureSettings;
    const ignoreTls = settings.ignoreTlsErrors || false;
    const tenantId = tenant._id.toString();

    const patterns = await VulnerabilityPattern.find(patternFilter).lean();
    if (!patterns.length) {
      return NextResponse.json(
        {
          error:
            requestedPatternIds !== null
              ? "Nenhum pattern ativo correspondente à seleção."
              : "Nenhum pattern SAST ativo.",
        },
        { status: 400 },
      );
    }

    const skippedDisabledCount = requestedPatternIds
      ? requestedPatternIds.length - patterns.length
      : 0;

    const activePatternIds = patterns.map((p) => p._id.toString());

    let scope;
    try {
      scope = await resolveScanScope({
        tenantId: tenant._id,
        teamId: scopeTeamId,
        projectId: scopeProjectId,
        repositoryId: scopeRepositoryId,
      });
    } catch (scopeErr: any) {
      return NextResponse.json(
        { error: scopeErr?.message || "Escopo de repositório inválido." },
        { status: 404 },
      );
    }

    const searchScopeProjects = scope.projectName
      ? [scope.projectName]
      : scope.teamProjectNames && scope.teamProjectNames.length > 0
        ? scope.teamProjectNames
        : undefined;
    const searchScopeRepo = scope.repositoryName ?? undefined;

    if (
      !scope.projectName &&
      scope.teamProjectNames !== null &&
      scope.teamProjectNames.length === 0
    ) {
      return NextResponse.json(
        { error: "O time selecionado não possui projetos associados." },
        { status: 400 },
      );
    }

    const recentRunning = await Scan.findOne({
      tenantId,
      type: "sast",
      status: "running",
      repositoryId: scope.repositoryId ?? null,
      projectId: scope.projectId ?? null,
      scanDate: { $gte: new Date(Date.now() - 15_000) },
    }).lean();

    if (recentRunning) {
      return NextResponse.json(
        { error: "Já existe um scan SAST em execução para este alvo." },
        { status: 409 },
      );
    }

    const scanObjectId = new mongoose.Types.ObjectId();
    const scanDate = new Date();
    const newScan = new Scan({
      _id: scanObjectId,
      scanId: buildScanId(scanObjectId, scanDate),
      tenantId,
      type: "sast",
      origin: "azure-search-code", // fixo enquanto só há um motor
      scanDate,
      status: "running",
      patternCount: patterns.length,
      totalOccurrences: 0,
      failedPatterns: 0,
      summary: [],
      teamId: scope.teamId,
      teamName: scope.teamName,
      projectId: scope.projectId,
      projectName: scope.projectName,
      repositoryId: scope.repositoryId,
      repositoryName: scope.repositoryName,
      profileId: profileId ? toObjectId(profileId) : undefined,
      profileName: profileName ?? undefined,
      rerunOfScanId: rerunOfScanId ? toObjectId(rerunOfScanId) : undefined,
    });
    await newScan.save();
    await Scan.collection.updateOne(
      { _id: newScan._id },
      {
        $set: {
          teamId: scope.teamId,
          teamName: scope.teamName,
          projectId: scope.projectId,
          projectName: scope.projectName,
          repositoryId: scope.repositoryId,
          repositoryName: scope.repositoryName,
          progress: {
            completed: 0,
            total: patterns.length,
            stage: "searching",
            message: `Buscando 0/${patterns.length} patterns...`,
          },
        },
      },
    );

    // ================== PROCESSAMENTO ==================
    try {
      const existingObsQuery: Record<string, unknown> = {
        tenantId,
        patternId: { $in: activePatternIds },
      };
      if (scope.repositoryName) {
        existingObsQuery.repository = scope.repositoryName;
      }
      if (scope.projectName) {
        existingObsQuery.project = scope.projectName;
      } else if (scope.teamProjectNames && scope.teamProjectNames.length > 0) {
        existingObsQuery.project = { $in: scope.teamProjectNames };
      }

      const existingObservations = await Observation.find(existingObsQuery).lean();

      const observationMap = new Map<string, any>();
      // Duplicatas pré-existentes — resolvidas em bloco no fim do scan.
      // `observationMap` mantém apenas a sobrevivente por chave.
      const duplicateIds: string[] = [];

      for (const observation of existingObservations) {
        if (!observation.patternId) continue;
        const key = observationKey(
          observation.patternId.toString(),
          observation.project || "",
          observation.repository || "",
          observation.filePath || "",
        );

        const current = observationMap.get(key);
        if (!current) {
          observationMap.set(key, observation);
          continue;
        }

        if (pickSurvivor(current, observation)) {
          duplicateIds.push(String(observation._id));
        } else {
          duplicateIds.push(String(current._id));
          observationMap.set(key, observation);
        }
      }

      // ========================================================
      // FASE 1 — Fetch paralelo com concorrência limitada.
      // ========================================================
      const limit = createLimiter(SEARCH_CONCURRENCY);
      let completedSearches = 0;
      let lastProgressUpdateAt = 0;

      const reportSearchProgress = () => {
        completedSearches++;
        const nowMs = Date.now();
        if (
          completedSearches === patterns.length ||
          nowMs - lastProgressUpdateAt >= 800
        ) {
          lastProgressUpdateAt = nowMs;
          void Scan.collection
            .updateOne(
              { _id: newScan._id },
              {
                $set: {
                  "progress.completed": completedSearches,
                  "progress.total": patterns.length,
                  "progress.stage": "searching",
                  "progress.message": `Buscando ${completedSearches}/${patterns.length} patterns...`,
                },
              },
            )
            .catch(() => {});
        }
      };

      const aiPatternList = patterns.filter(
        (p) =>
          (p as any).engine === "ai_sast" || (p as any).origin === "ai-sast",
      );
      const aiPatternIdSet = new Set(
        aiPatternList.map((p) => p._id.toString()),
      );
      const searchPatternList = patterns.filter(
        (p) => !aiPatternIdSet.has(p._id.toString()),
      );

      const searchOutcomes: PatternFetchOutcome[] = await Promise.all(
        searchPatternList.map((pattern) =>
          limit(async (): Promise<PatternFetchOutcome> => {
            const patternIdStr = pattern._id.toString();
            const effectiveSearchQuery =
              (typeof pattern.queryPattern === "string"
                ? pattern.queryPattern.trim()
                : "") || deriveSearchFallback(pattern as Record<string, any>);
            const safeQuery =
              effectiveSearchQuery ||
              pattern.dbId ||
              (pattern as any).promptDomain ||
              pattern.name ||
              "sast-rule";
            const base: Omit<PatternFetchOutcome, "results" | "error"> = {
              patternIdStr,
              query: safeQuery,
              category: pattern.category,
              severity: pattern.severity,
              slaHours: pattern.slaHours,
              name: pattern.name,
            };

            if (!effectiveSearchQuery) {
              return {
                ...base,
                results: [],
                error: "Pattern sem queryPattern configurado.",
              };
            }

            try {
              const response = await executeSearch(
                effectiveSearchQuery,
                settings,
                ignoreTls,
                tenantId,
                searchScopeProjects || searchScopeRepo
                  ? {
                      projects: searchScopeProjects,
                      repository: searchScopeRepo,
                    }
                  : undefined,
              );

              if (response.error) {
                return { ...base, results: null, error: response.error };
              }

              const filtered = response.results.filter(
                (item: SearchItem) => {
                  if (!["main", "master"].includes(item.branch)) return false;
                  if (isExcludedPath(item.path)) return false;
                  if (
                    searchScopeProjects &&
                    !searchScopeProjects.includes(item.project)
                  ) {
                    return false;
                  }
                  if (searchScopeRepo && item.repository !== searchScopeRepo) {
                    return false;
                  }
                  return true;
                },
              );

              return { ...base, results: filtered, error: null };
            } catch (err: any) {
              return {
                ...base,
                results: null,
                error: err?.message || String(err),
              };
            } finally {
              reportSearchProgress();
            }
          }),
        ),
      );

      // Execução real dos patterns de IA (5 domínios + anti-falso positivo literal)
      const aiOutcomes: PatternFetchOutcome[] = [];
      if (aiPatternList.length > 0) {
        const aiDomains = Array.from(
          new Set(
            aiPatternList
              .map((p) => (p as any).promptDomain as AiSastDomain | undefined)
              .filter((d): d is AiSastDomain => Boolean(d)),
          ),
        );
        const domainsToRun: AiSastDomain[] =
          aiDomains.length > 0
            ? aiDomains
            : [
                "injection_access",
                "auth_access_control",
                "crypto_secrets_fips",
                "ssrf_deserialization_xss",
                "supply_chain_iac_cves",
              ];

        let aiSourceFiles: AiSastSourceFile[] = Array.isArray(body?.files)
          ? (body.files as AiSastSourceFile[])
          : [];

        if (aiSourceFiles.length === 0) {
          const candidateMap = new Map<string, SearchItem>();
          for (const dom of domainsToRun) {
            if (candidateMap.size >= 15) break;
            const term = AI_DOMAIN_SEARCH_TERMS[dom];
            const res = await executeSearch(
              term,
              settings,
              ignoreTls,
              tenantId,
              searchScopeProjects || searchScopeRepo
                ? {
                    projects: searchScopeProjects,
                    repository: searchScopeRepo,
                  }
                : undefined,
            ).catch(() => ({ results: [], hitCount: 0 }));

            for (const item of res.results || []) {
              if (!["main", "master"].includes(item.branch)) continue;
              if (isExcludedPath(item.path)) continue;
              if (
                searchScopeProjects &&
                !searchScopeProjects.includes(item.project)
              ) {
                continue;
              }
              if (searchScopeRepo && item.repository !== searchScopeRepo) {
                continue;
              }
              const key = `${item.project}|${item.repository}|${item.path}`;
              if (!candidateMap.has(key)) {
                candidateMap.set(key, item);
                if (candidateMap.size >= 15) break;
              }
            }
          }

          const collectionBase = buildAzureCollectionBaseUrl(settings);
          const authHeader = `Basic ${Buffer.from(`${settings.username || ""}:${settings.pat || ""}`).toString("base64")}`;
          const fetchedFiles = await Promise.all(
            Array.from(candidateMap.values()).map(async (item) => {
              const itemUrl = `${collectionBase}/${encodeURIComponent(item.project)}/_apis/git/repositories/${encodeURIComponent(item.repository)}/items?path=${encodeURIComponent(item.path)}&versionDescriptor.versionType=branch&versionDescriptor.version=${encodeURIComponent(item.branch || "main")}&includeContent=true&api-version=7.1`;
              try {
                const content = await fetchAzureFileText(
                  itemUrl,
                  authHeader,
                  ignoreTls,
                );
                return {
                  filePath: item.path,
                  content,
                  project: item.project,
                  repository: item.repository,
                } satisfies AiSastSourceFile;
              } catch {
                return null;
              }
            }),
          );
          aiSourceFiles = fetchedFiles.filter(
            (f): f is AiSastSourceFile => Boolean(f && f.content),
          );
        }

        try {
          const analysis =
            aiSourceFiles.length > 0
              ? await runAiSastAnalysis({
                  tenantId,
                  scope: searchScopeRepo ? "repository" : "project",
                  project:
                    searchScopeProjects?.[0] ??
                    aiSourceFiles[0]?.project ??
                    "default",
                  repository: searchScopeRepo ?? aiSourceFiles[0]?.repository,
                  files: aiSourceFiles,
                  domains: domainsToRun,
                })
              : null;

          for (const pattern of aiPatternList) {
            const patternIdStr = pattern._id.toString();
            const domain = (pattern as any).promptDomain as
              | AiSastDomain
              | undefined;
            const safeQuery =
              (typeof pattern.queryPattern === "string" &&
                pattern.queryPattern.trim()) ||
              (typeof (pattern as any).preFilterRegex === "string" &&
                (pattern as any).preFilterRegex.trim()) ||
              pattern.dbId ||
              domain ||
              pattern.name ||
              "ai-sast";

            const matchedFindings = (analysis?.findings ?? []).filter(
              (f) => !domain || f.domain === domain,
            );

            const mappedItems: SearchItem[] = matchedFindings.map((f) => ({
              patternId: patternIdStr,
              query: safeQuery,
              azureCollection: settings.azureCollection || "",
              fileName: f.file.split("/").pop() || f.file,
              path: f.file,
              project: f.project,
              repository: f.repository,
              branch: "main",
              hitCount: 1,
              hits: [
                {
                  charOffset: 0,
                  length: f.snippet.length,
                  line: f.line,
                  column: 1,
                  type: "code",
                  codeSnippet: f.snippet,
                },
              ],
            }));

            aiOutcomes.push({
              patternIdStr,
              query: safeQuery,
              category: pattern.category,
              severity: pattern.severity,
              slaHours: pattern.slaHours,
              name: pattern.name,
              results: mappedItems,
              error: null,
            });
            reportSearchProgress();
          }
        } catch (aiErr: any) {
          for (const pattern of aiPatternList) {
            const patternIdStr = pattern._id.toString();
            const domain = (pattern as any).promptDomain as
              | AiSastDomain
              | undefined;
            aiOutcomes.push({
              patternIdStr,
              query:
                pattern.queryPattern ||
                (pattern as any).preFilterRegex ||
                pattern.dbId ||
                domain ||
                pattern.name ||
                "ai-sast",
              category: pattern.category,
              severity: pattern.severity,
              slaHours: pattern.slaHours,
              name: pattern.name,
              results: null,
              error: aiErr?.message || String(aiErr),
            });
            reportSearchProgress();
          }
        }
      }

      const fetchOutcomes: PatternFetchOutcome[] = [
        ...searchOutcomes,
        ...aiOutcomes,
      ];

      await Scan.collection.updateOne(
        { _id: newScan._id },
        {
          $set: {
            progress: {
              completed: patterns.length,
              total: patterns.length,
              stage: "processing",
              message: "Consolidando ocorrências e risco...",
            },
          },
        },
      );

      // ========================================================
      // FASE 2 — Processamento serial.
      // ========================================================
      const foundKeys = new Set<string>();
      const patternResults = [];
      let totalOccurrences = 0;
      let failedPatterns = 0;
      const newObservations: any[] = [];
      const updates: any[] = [];
      const now = new Date();

      // Fontes de evento — resolvidas para ScanEventSource após os
      // bulkWrites, para já ter os `_id` definitivos de observations novas.
      const patternNameById = new Map(
        fetchOutcomes.map((o) => [o.patternIdStr, o.name]),
      );
      const detectedCandidates: Array<{ patternId: string; filePath: string }> =
        [];
      const reopenedSources: ScanEventSource[] = [];
      const resolvedSources: ScanEventSource[] = [];

      for (const outcome of fetchOutcomes) {
        const { patternIdStr, query, category, severity, slaHours } = outcome;

        if (outcome.error || !outcome.results) {
          console.error(
            `Erro ao buscar padrão ${patternIdStr}:`,
            outcome.error,
          );
          patternResults.push({
            patternId: patternIdStr,
            query,
            category,
            severity,
            slaHours,
            results: [],
            hitCount: 0,
            error: outcome.error,
          });
          failedPatterns++;
          continue;
        }

        const results = outcome.results;

        patternResults.push({
          patternId: patternIdStr,
          query,
          category,
          severity,
          slaHours,
          results,
          hitCount: results.length,
        });

        totalOccurrences += results.length;

        for (const item of results) {
          const key = observationKey(
            patternIdStr,
            item.project || "",
            item.repository || "",
            item.path,
          );
          if (foundKeys.has(key)) continue;
          foundKeys.add(key);

          const existingIssue = observationMap.get(key);
          if (existingIssue) {
            const wasResolved = existingIssue.status === "resolved";

            const setFields: Record<string, unknown> = {
              lastSeen: now,
              hitCount: item.hitCount || 0,
              patternId: patternIdStr,
              hits: item.hits,
              scanId: newScan._id,
              project: item.project || "",
              repository: item.repository || "",
            };

            const updateOp: Record<string, unknown> = { $set: setFields };

            if (wasResolved) {
              // Regressão: resolved → open. Histórico preservado em
              // `resolvedAt`/`resolvedReason` (última resolução que não
              // se sustentou); contador de ciclos incrementado.
              setFields.status = "open";
              setFields.reopenedAt = now;
              updateOp.$inc = { recurrenceCount: 1 };

              reopenedSources.push({
                type: "reopened",
                observationId: existingIssue._id,
                patternId: new mongoose.Types.ObjectId(patternIdStr),
                patternName: patternNameById.get(patternIdStr),
                filePath: item.path,
                reason: "regression",
              });
            }
            // `open` (sem mudança de status) e `wont_fix`/`expired`
            // (decisão do usuário preservada) só atualizam lastSeen/hits.

            updates.push({
              updateOne: {
                filter: { _id: existingIssue._id },
                update: updateOp,
              },
            });
          } else {
            const slaDueAt = new Date(
              now.getTime() + (slaHours || 72) * 3600 * 1000,
            );

            newObservations.push({
              tenantId,
              scanId: newScan._id,
              patternId: patternIdStr,
              query,
              category,
              severity,
              slaHours,
              fileName: item.fileName,
              filePath: item.path,
              project: item.project || "",
              repository: item.repository || "",
              branch: item.branch || "main",
              hitCount: item.hitCount || 0,
              hits: item.hits,
              status: "open",
              firstSeen: now,
              lastSeen: now,
              slaDueAt,
              snippet: null,
              lineNumber: 0,
            });

            detectedCandidates.push({
              patternId: patternIdStr,
              filePath: item.path,
            });
          }
        }
      }

      const resolvedUpdates: any[] = [];
      const resolvedNow = new Date();
      const failedPatternIdSet = new Set(
        fetchOutcomes.filter((o) => Boolean(o.error)).map((o) => o.patternIdStr),
      );

      observationMap.forEach((issue, key) => {
        if (foundKeys.has(key)) return;
        if (
          issue.patternId &&
          failedPatternIdSet.has(issue.patternId.toString())
        ) {
          return;
        }
        // Preserva decisões do usuário — wont_fix e expired não são
        // sobrescritos pelo scan.
        if (issue.status === "resolved") return;
        if (issue.status === "wont_fix") return;
        if (issue.status === "expired") return;

        // `auto-resolved`: o pattern já foi resolvido e voltou a sumir
        // (recurrenceCount > 0) → o histórico prova que o padrão consegue
        // sumir e voltar, logo a ausência atual é confiável.
        // `scan-not-found`: primeira ausência; sem histórico prévio.
        const resolvedReason =
          (issue.recurrenceCount ?? 0) > 0 ? "auto-resolved" : "scan-not-found";

        resolvedSources.push({
          type: "resolved",
          observationId: issue._id,
          patternId: issue.patternId,
          patternName: patternNameById.get(issue.patternId.toString()),
          filePath: issue.filePath,
          reason: resolvedReason,
        });

        resolvedUpdates.push({
          updateOne: {
            filter: { _id: issue._id },
            update: {
              $set: {
                status: "resolved",
                resolvedAt: resolvedNow,
                resolvedReason,
              },
            },
          },
        });
      });

      // Duplicatas pré-existentes — resolvidas em bloco para que a UI
      // mostre apenas a observação canônica (sobrevivente).
      for (const dupId of duplicateIds) {
        resolvedUpdates.push({
          updateOne: {
            filter: { _id: dupId },
            update: {
              $set: {
                status: "resolved",
                resolvedAt: resolvedNow,
                resolvedReason: "duplicate-merged",
              },
            },
          },
        });
      }

      // `insertMany` retorna os docs na mesma ordem do input — index
      // alinhado com `detectedCandidates`.
      const insertedDetected =
        newObservations.length > 0
          ? await insertManyBatched(Observation, newObservations)
          : [];
      if (updates.length > 0) await bulkWriteBatched(Observation, updates);
      if (resolvedUpdates.length > 0)
        await bulkWriteBatched(Observation, resolvedUpdates);

      const detectedSources: ScanEventSource[] = [];
      for (let i = 0; i < insertedDetected.length; i++) {
        const candidate = detectedCandidates[i];
        if (!candidate) continue;
        detectedSources.push({
          type: "detected",
          observationId: insertedDetected[i]._id,
          patternId: new mongoose.Types.ObjectId(candidate.patternId),
          patternName: patternNameById.get(candidate.patternId),
          filePath: candidate.filePath,
        });
      }

      await recordScanEvents({
        tenantId: new mongoose.Types.ObjectId(tenantId),
        scanId: newScan._id,
        scanDisplayName: newScan.scanId ?? String(newScan._id),
        at: now,
        sources: [...detectedSources, ...reopenedSources, ...resolvedSources],
      });

      const riskFindings: RiskFinding[] = [];
      for (const outcome of fetchOutcomes) {
        if (!outcome.results) continue;
        for (const item of outcome.results) {
          riskFindings.push({
            severity: outcome.severity as RiskSeverity,
            // Recem-detectado: tratamos como `open` (o scan não conhece o
            // estado anterior de cada observation sem uma query extra).
            status: "open",
            hitCount: item.hitCount ?? 0,
          });
        }
      }
      const risk = aggregateRisk(riskFindings);

      await SASTScanResult.create({
        scanId: newScan._id,
        tenantId,
        patterns: patternResults,
        totalOccurrences,
        failedPatterns,
      });

      const completedAt = new Date();
      await Scan.findByIdAndUpdate(newScan._id, {
        $set: {
          status: "completed",
          totalOccurrences,
          patternCount: patternResults.length,
          failedPatterns,
          completedAt,
          durationMs: completedAt.getTime() - newScan.scanDate.getTime(),
          riskScore: risk.score,
          riskBand: risk.band,
        },
      });
      await Scan.collection.updateOne(
        { _id: newScan._id },
        {
          $set: {
            progress: {
              completed: patternResults.length,
              total: patternResults.length,
              stage: "completed",
              message: "Concluído",
            },
          },
        },
      );

      return NextResponse.json({
        success: true,
        scanId: newScan._id,
        profileName,
        rerunOfScanId: rerunOfScanId ?? null,
        mode: rerunOfScanId ? mode : null,
        selectionSource,
        skippedDisabled: skippedDisabledCount,
        totalOccurrences,
        patternCount: patternResults.length,
        failedPatterns,
        risk,
      });
    } catch (scanError: any) {
      console.error("Erro fatal no SAST:", scanError.message);
      const failedAt = new Date();
      await Scan.findByIdAndUpdate(newScan._id, {
        $set: {
          status: "failed",
          failedPatterns: Math.max(1, patterns.length),
          errorMessage: scanError.message,
          completedAt: failedAt,
          durationMs: failedAt.getTime() - newScan.scanDate.getTime(),
        },
      });
      await Scan.collection.updateOne(
        { _id: newScan._id },
        {
          $set: {
            progress: {
              completed: 0,
              total: patterns.length,
              stage: "failed",
              message: scanError.message,
            },
          },
        },
      );
      return NextResponse.json(
        {
          error: `Falha interna no servidor durante o SAST: ${scanError.message}`,
        },
        { status: 500 },
      );
    }
  } catch (error: any) {
    console.error("Erro fatal no SAST:", error.message);
    return NextResponse.json(
      { error: `Falha interna no servidor durante o SAST: ${error.message}` },
      { status: 500 },
    );
  }
}
