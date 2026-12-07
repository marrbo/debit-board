import { NextResponse, type NextRequest } from "next/server";
import https from "node:https";
import { requireSession, getAuthTenantObjectId } from "@/lib/api-auth";
import { connectToDatabase, insertManyBatched } from "@/lib/mongodb";
import { Tenant } from "@/models/Tenant";
import { Scan, buildScanId } from "@/models/Scan";
import { SASTScanResult } from "@/models/SASTScanResult";
import { Observation } from "@/models/Observation";
import { VulnerabilityPattern } from "@/models/VulnerabilityPattern";
import { ScanProfile } from "@/models/ScanProfile";
import { executeSearch } from "@/lib/azureSearch";
import { buildAzureCollectionBaseUrl } from "@/lib/azure-url";
import { resolveScanScope } from "@/lib/scan-context";
import { aggregateRisk, type RiskFinding } from "@/lib/risk";
import { toObjectId } from "@/lib/mongo-id";
import { decryptSecret } from "@/lib/security/secret-box";
import { resolveAiProfileForTenant } from "@/lib/connectors/connector-config-service";
import {
  runAiSastAnalysis,
  type AiSastSourceFile,
} from "@/lib/sast/ai-sast-engine";
import type { AiSastDomain } from "@/types/IVulnerabilityPattern";
import type { IScanProfile } from "@/types/IScanProfile";
import {
  isRecord,
  isValidationFailure as isFail,
  validationFailure as fail,
  type ValidationIssue as Issue,
  type ValidationResult,
} from "@/lib/validation/validation";

const AI_DOMAIN_SEARCH_TERMS: Record<AiSastDomain, string> = {
  injection_access: "eval OR exec OR query OR select",
  auth_access_control: "jwt OR auth OR role OR session",
  crypto_secrets_fips: "secret OR password OR apiKey OR md5",
  ssrf_deserialization_xss:
    "fetch OR axios OR innerHTML OR dangerouslySetInnerHTML",
  supply_chain_iac_cves: "FROM OR dependency OR dependencies OR version",
};

const AI_SAST_DOMAINS_LIST: AiSastDomain[] = [
  "injection_access",
  "auth_access_control",
  "crypto_secrets_fips",
  "ssrf_deserialization_xss",
  "supply_chain_iac_cves",
];

interface AiScanFile {
  filePath: string;
  content: string;
  project?: string;
  repository?: string;
  changedLines?: number[];
}

interface AiScanRequest {
  scope?: "repository" | "project";
  project?: string;
  repository?: string;
  teamId?: string | null;
  projectId?: string | null;
  repositoryId?: string | null;
  profileId?: string | null;
  patternIds?: string[];
  domains?: AiSastDomain[];
  minConfidence?: number;
  enableGlobalAdvisoryLookup?: boolean;
  format: "json" | "sarif" | "both";
  files?: AiScanFile[];
}

function validateAiScanFile(
  raw: unknown,
  idx: number,
  issues: Issue[],
): AiScanFile | null {
  if (!isRecord(raw)) {
    issues.push({
      path: ["files", String(idx)],
      message: "arquivo deve ser um objeto",
    });
    return null;
  }
  const o = raw;

  if (typeof o.filePath !== "string" || o.filePath.length < 1) {
    issues.push({
      path: ["files", String(idx), "filePath"],
      message: "filePath é obrigatório (string não vazia)",
    });
  }
  if (typeof o.content !== "string") {
    issues.push({
      path: ["files", String(idx), "content"],
      message: "content deve ser string",
    });
  }
  if (o.project !== undefined) {
    if (typeof o.project !== "string" || o.project.length < 1) {
      issues.push({
        path: ["files", String(idx), "project"],
        message: "project deve ser string não vazia",
      });
    }
  }
  if (o.repository !== undefined) {
    if (typeof o.repository !== "string" || o.repository.length < 1) {
      issues.push({
        path: ["files", String(idx), "repository"],
        message: "repository deve ser string não vazia",
      });
    }
  }
  let changedLines: number[] | undefined;
  if (o.changedLines !== undefined) {
    if (
      !Array.isArray(o.changedLines) ||
      !o.changedLines.every(
        (n) => typeof n === "number" && Number.isInteger(n) && n > 0,
      )
    ) {
      issues.push({
        path: ["files", String(idx), "changedLines"],
        message: "changedLines deve ser array de inteiros positivos",
      });
    } else {
      changedLines = o.changedLines.filter(
        (line): line is number => typeof line === "number",
      );
    }
  }

  const result: AiScanFile = {
    filePath: typeof o.filePath === "string" ? o.filePath : "",
    content: typeof o.content === "string" ? o.content : "",
  };
  if (typeof o.project === "string") result.project = o.project;
  if (typeof o.repository === "string") result.repository = o.repository;
  if (changedLines) result.changedLines = changedLines;
  return result;
}

function validateAiScanRequest(
  input: unknown,
): ValidationResult<AiScanRequest> {
  if (!isRecord(input)) {
    return fail([{ path: [], message: "Payload inválido" }]);
  }
  const o = input;
  const issues: Issue[] = [];

  const data: Partial<AiScanRequest> = {};

  if (o.scope !== undefined) {
    if (o.scope === "repository" || o.scope === "project") data.scope = o.scope;
    else
      issues.push({
        path: ["scope"],
        message: "scope deve ser 'repository' ou 'project'",
      });
  }

  if (o.project !== undefined) {
    if (typeof o.project === "string" && o.project.length >= 1)
      data.project = o.project;
    else
      issues.push({
        path: ["project"],
        message: "project deve ser string não vazia",
      });
  }

  if (o.repository !== undefined) {
    if (typeof o.repository === "string") data.repository = o.repository;
    else
      issues.push({
        path: ["repository"],
        message: "repository deve ser string",
      });
  }

  for (const key of [
    "teamId",
    "projectId",
    "repositoryId",
    "profileId",
  ] as const) {
    if (o[key] !== undefined) {
      if (o[key] === null) data[key] = null;
      else if (typeof o[key] === "string") data[key] = o[key];
      else
        issues.push({ path: [key], message: `${key} deve ser string ou null` });
    }
  }

  if (o.patternIds !== undefined) {
    if (
      Array.isArray(o.patternIds) &&
      o.patternIds.length > 0 &&
      o.patternIds.every((p) => typeof p === "string" && p.length >= 1)
    ) {
      data.patternIds = o.patternIds.filter(
        (patternId): patternId is string => typeof patternId === "string",
      );
    } else {
      issues.push({
        path: ["patternIds"],
        message: "patternIds deve ser array de strings não vazias",
      });
    }
  }

  if (o.domains !== undefined) {
    const domains = Array.isArray(o.domains)
      ? o.domains.filter(
          (domain): domain is AiSastDomain =>
            typeof domain === "string" &&
            AI_SAST_DOMAINS_LIST.some((candidate) => candidate === domain),
        )
      : [];
    if (Array.isArray(o.domains) && domains.length === o.domains.length) {
      data.domains = domains;
    } else {
      issues.push({ path: ["domains"], message: "domains inválido(s)" });
    }
  }

  if (o.minConfidence !== undefined) {
    if (
      typeof o.minConfidence === "number" &&
      o.minConfidence >= 0 &&
      o.minConfidence <= 1
    ) {
      data.minConfidence = o.minConfidence;
    } else {
      issues.push({
        path: ["minConfidence"],
        message: "minConfidence deve estar entre 0 e 1",
      });
    }
  }

  if (o.enableGlobalAdvisoryLookup !== undefined) {
    if (typeof o.enableGlobalAdvisoryLookup === "boolean") {
      data.enableGlobalAdvisoryLookup = o.enableGlobalAdvisoryLookup;
    } else {
      issues.push({
        path: ["enableGlobalAdvisoryLookup"],
        message: "enableGlobalAdvisoryLookup deve ser booleano",
      });
    }
  }

  let format: AiScanRequest["format"] = "both";
  if (o.format !== undefined) {
    if (o.format === "json" || o.format === "sarif" || o.format === "both")
      format = o.format;
    else issues.push({ path: ["format"], message: "format inválido" });
  }
  data.format = format;

  if (o.files !== undefined) {
    if (!Array.isArray(o.files)) {
      issues.push({ path: ["files"], message: "files deve ser array" });
    } else {
      const files: AiScanFile[] = [];
      o.files.forEach((f, i) => {
        const v = validateAiScanFile(f, i, issues);
        if (v) files.push(v);
      });
      data.files = files;
    }
  }

  if (issues.length > 0) return fail(issues);
  return { success: true, data: { ...data, format } };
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

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json(
      { error: "tenantId é obrigatório" },
      { status: 400 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Payload JSON inválido" },
      { status: 400 },
    );
  }

  const parsed = validateAiScanRequest(body);
  if (isFail(parsed)) {
    return NextResponse.json(
      { error: "Dados inválidos", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const {
    scope: rawScope,
    project: rawProject,
    repository: rawRepository,
    teamId,
    projectId,
    repositoryId,
    profileId,
    patternIds,
    domains: explicitDomains,
    minConfidence,
    enableGlobalAdvisoryLookup,
    format,
    files: rawFiles,
  } = parsed.data;

  if (Array.isArray(rawFiles) && rawFiles.length > 0) {
    const project = rawProject || "default";
    const scope = rawScope ?? (rawRepository ? "repository" : "project");
    if (scope === "repository" && !rawRepository) {
      return NextResponse.json(
        { error: "repository é obrigatório quando scope='repository'" },
        { status: 400 },
      );
    }

    const result = await runAiSastAnalysis({
      tenantId: String(tenantId),
      scope,
      project,
      repository: rawRepository,
      domains: explicitDomains,
      minConfidence,
      enableGlobalAdvisoryLookup,
      files: rawFiles.map((f) => ({
        filePath: f.filePath,
        content: f.content,
        project: f.project ?? project,
        repository: f.repository ?? rawRepository ?? project,
        changedLines: f.changedLines,
      })),
    });

    if (format === "sarif") return NextResponse.json(result.sarif);
    if (format === "json") {
      return NextResponse.json({
        tenantId: result.tenantId,
        scope: result.scope,
        project: result.project,
        repository: result.repository,
        scannedFilesCount: result.scannedFilesCount,
        preFilteredCandidatesCount: result.preFilteredCandidatesCount,
        discardedWithoutLiteralEvidence: result.discardedWithoutLiteralEvidence,
        findings: result.findings,
      });
    }
    return NextResponse.json(result);
  }

  await connectToDatabase();
  const tenant = await Tenant.findById(tenantId).lean();
  if (!tenant?.azureSettings?.instanceUrl || !tenant.azureSettings.pat) {
    return NextResponse.json(
      {
        error:
          "Configurações do Azure DevOps não encontradas para este Tenant.",
      },
      { status: 400 },
    );
  }

  let resolvedScope;
  try {
    resolvedScope = await resolveScanScope({
      tenantId,
      teamId: teamId ?? null,
      projectId: projectId ?? null,
      repositoryId: repositoryId ?? null,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Escopo organizacional inválido.",
      },
      { status: 404 },
    );
  }

  let effectivePatternIds = patternIds;
  let profileName: string | null = null;
  if ((!effectivePatternIds || effectivePatternIds.length === 0) && profileId) {
    const profileOid = toObjectId(profileId);
    if (profileOid) {
      const profile = await ScanProfile.findOne({
        _id: profileOid,
        sub: auth.user.sub,
      }).lean<IScanProfile>();
      if (profile) {
        effectivePatternIds = profile.patternIds.map((id) => String(id));
        profileName = profile.name;
      }
    }
  }

  const patternFilter: Record<string, unknown> = {
    enabled: true,
    deprecated: { $ne: true },
    $or: [{ origin: "ai-sast" }, { engine: "ai_sast" }],
  };
  if (effectivePatternIds && effectivePatternIds.length > 0) {
    patternFilter._id = { $in: effectivePatternIds };
  }

  const aiPatterns = await VulnerabilityPattern.find(patternFilter).lean();
  if (aiPatterns.length === 0) {
    return NextResponse.json(
      { error: "Nenhum pattern SAST IA ativo encontrado para a seleção." },
      { status: 400 },
    );
  }

  const domainsToRun: AiSastDomain[] =
    explicitDomains && explicitDomains.length > 0
      ? explicitDomains
      : Array.from(
          new Set(
            aiPatterns
                .map((pattern) => pattern.promptDomain)
                .filter(
                  (domain): domain is AiSastDomain =>
                    typeof domain === "string" &&
                    AI_SAST_DOMAINS_LIST.some(
                      (candidate) => candidate === domain,
                    ),
                ),
          ),
        );
  const activeDomains: AiSastDomain[] =
    domainsToRun.length > 0 ? domainsToRun : AI_SAST_DOMAINS_LIST;

  const scanDate = new Date();
  const newScan = await Scan.create({
    scanId: buildScanId("sast", scanDate),
    tenantId,
    type: "sast",
    origin: "ai-sast",
    status: "running",
    scanDate,
    patternCount: aiPatterns.length,
    profileId: toObjectId(profileId),
    profileName: profileName ?? "SAST IA",
    teamId: resolvedScope.teamId,
    projectId: resolvedScope.projectId,
    repositoryId: resolvedScope.repositoryId,
    projectName: resolvedScope.projectName,
    repositoryName: resolvedScope.repositoryName,
    progress: {
      completed: 10,
      total: 100,
      stage: "searching",
      message: "Coletando arquivos candidatos para SAST IA...",
    },
  });

  try {
    const rawSettings = tenant.azureSettings;
    const decryptedPat = decryptSecret(rawSettings.pat);
    const settings = { ...rawSettings, pat: decryptedPat };
    const ignoreTls = Boolean(settings.ignoreTlsErrors);
    const aiProfile = await resolveAiProfileForTenant(tenantId, "sast");
    const scopeProjects = resolvedScope.projectName
      ? [resolvedScope.projectName]
      : resolvedScope.teamProjectNames &&
          resolvedScope.teamProjectNames.length > 0
        ? resolvedScope.teamProjectNames
        : undefined;
    const scopeRepo = resolvedScope.repositoryName ?? undefined;

    const candidateMap = new Map<
      string,
      { project: string; repository: string; path: string; branch: string }
    >();
    const searchErrors: string[] = [];
    for (const dom of activeDomains) {
      if (candidateMap.size >= 15) break;
      const res = await executeSearch(
        AI_DOMAIN_SEARCH_TERMS[dom],
        settings,
        ignoreTls,
        tenantId,
        scopeProjects || scopeRepo
          ? { projects: scopeProjects, repository: scopeRepo }
          : undefined,
      ).catch((error: unknown) => {
        searchErrors.push(
          error instanceof Error ? error.message : String(error),
        );
        return null;
      });

      for (const item of res?.results ?? []) {
        if (!["main", "master"].includes(item.branch)) continue;
        if (scopeProjects && !scopeProjects.includes(item.project)) continue;
        if (scopeRepo && item.repository !== scopeRepo) continue;
        const key = `${item.project}|${item.repository}|${item.path}`;
        if (!candidateMap.has(key)) {
          candidateMap.set(key, {
            project: item.project,
            repository: item.repository,
            path: item.path,
            branch: item.branch,
          });
          if (candidateMap.size >= 15) break;
        }
      }
    }

    const collectionBase = buildAzureCollectionBaseUrl(settings);
    const authHeader = `Basic ${Buffer.from(
      `${settings.username || ""}:${settings.pat || ""}`,
    ).toString("base64")}`;
    const fetchErrors: string[] = [];
    const fetchedFiles = await Promise.all(
      Array.from(candidateMap.values()).map(async (item) => {
        const itemUrl = `${collectionBase}/${encodeURIComponent(
          item.project,
        )}/_apis/git/repositories/${encodeURIComponent(item.repository)}/items?path=${encodeURIComponent(
          item.path,
        )}&versionDescriptor.versionType=branch&versionDescriptor.version=${encodeURIComponent(
          item.branch,
        )}&includeContent=true&api-version=7.1`;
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
        } catch (error: unknown) {
          fetchErrors.push(
            `${item.path}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          return null;
        }
      }),
    );
    const sourceFiles = fetchedFiles.filter((f): f is AiSastSourceFile =>
      Boolean(f && f.content),
    );

    await Scan.findByIdAndUpdate(newScan._id, {
      $set: {
        progress: {
          completed: 50,
          total: 100,
          stage: "processing",
          message: `Analisando ${sourceFiles.length} arquivo(s) com IA local...`,
        },
      },
    });

    const analysis =
      sourceFiles.length > 0
        ? await runAiSastAnalysis({
            tenantId: String(tenantId),
            scope: scopeRepo ? "repository" : "project",
            project:
              rawProject ??
              resolvedScope.projectName ??
              sourceFiles[0]?.project ??
              "default",
            repository:
              rawRepository ??
              resolvedScope.repositoryName ??
              sourceFiles[0]?.repository,
            domains: activeDomains,
            minConfidence,
            enableGlobalAdvisoryLookup,
            aiProfile,
            files: sourceFiles,
          })
        : {
            tenantId: String(tenantId),
            scope: scopeRepo ? ("repository" as const) : ("project" as const),
            project: resolvedScope.projectName ?? "default",
            repository: resolvedScope.repositoryName ?? undefined,
            scannedFilesCount: 0,
            preFilteredCandidatesCount: 0,
            discardedWithoutLiteralEvidence: 0,
            findings: [],
            sarif: { $schema: "", version: "2.1.0" as const, runs: [] },
          };

    const now = new Date();
    const obsDocs = [];
    const riskFindings: RiskFinding[] = [];
    const patternResults = aiPatterns.map((p) => {
      const rawDomain = p.promptDomain;
      const dom =
        typeof rawDomain === "string" &&
        AI_SAST_DOMAINS_LIST.some((candidate) => candidate === rawDomain)
          ? rawDomain
          : undefined;
      const matched = analysis.findings.filter((f) => !dom || f.domain === dom);
      const safeQuery =
        (typeof p.queryPattern === "string" && p.queryPattern.trim()) ||
        (typeof p.preFilterRegex === "string" && p.preFilterRegex.trim()) ||
        p.dbId ||
        dom ||
        p.name ||
        "ai-sast";

      for (const f of matched) {
        const sev = f.severity ?? p.severity ?? "medium";
        riskFindings.push({ severity: sev, status: "open", hitCount: 1 });
        obsDocs.push({
          tenantId,
          scanId: newScan._id,
          patternId: p._id,
          query: safeQuery,
          category: p.category,
          fileName: f.file.split("/").pop() || f.file,
          filePath: f.file,
          project: f.project,
          repository: f.repository,
          branch: "main",
          hitCount: 1,
          severity: sev,
          slaHours: p.slaHours ?? 72,
          status: "open",
          firstSeen: now,
          lastSeen: now,
          snippet: f.snippet,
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
        });
      }

      return {
        patternId: p._id,
        query: safeQuery,
        category: p.category,
        severity: p.severity,
        slaHours: p.slaHours ?? 72,
        results: matched,
        hitCount: matched.length,
      };
    });

    if (obsDocs.length > 0) {
      await insertManyBatched(Observation, obsDocs);
    }

    await SASTScanResult.create({
      scanId: newScan._id,
      tenantId,
      patterns: patternResults,
      totalOccurrences: analysis.findings.length,
      failedPatterns: 0,
    });

    const risk = aggregateRisk(riskFindings);
    const completedAt = new Date();
    await Scan.findByIdAndUpdate(newScan._id, {
      $set: {
        status: "completed",
        totalOccurrences: analysis.findings.length,
        patternCount: patternResults.length,
        failedPatterns: 0,
        completedAt,
        durationMs: completedAt.getTime() - scanDate.getTime(),
        riskScore: risk.score,
        riskBand: risk.band,
        progress: {
          completed: 100,
          total: 100,
          stage: "completed",
          message: "SAST IA concluído",
        },
      },
    });

    return NextResponse.json({
      scanId: String(newScan._id),
      ...analysis,
      warnings: [...searchErrors, ...fetchErrors],
    });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await Scan.findByIdAndUpdate(newScan._id, {
      $set: {
        status: "failed",
        errorMessage: errMsg,
        completedAt: new Date(),
        progress: {
          completed: 0,
          total: 100,
          stage: "failed",
          message: errMsg,
        },
      },
    });
    return NextResponse.json({ error: errMsg }, { status: 500 });
  }
}
