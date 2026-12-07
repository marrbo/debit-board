import { NextResponse, type NextRequest } from "next/server";
import https from "node:https";
import { z } from "zod";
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

const AI_DOMAIN_SEARCH_TERMS: Record<AiSastDomain, string> = {
  injection_access: "eval OR exec OR query OR select",
  auth_access_control: "jwt OR auth OR role OR session",
  crypto_secrets_fips: "secret OR password OR apiKey OR md5",
  ssrf_deserialization_xss: "fetch OR axios OR innerHTML OR dangerouslySetInnerHTML",
  supply_chain_iac_cves: "FROM OR dependency OR dependencies OR version",
};

const AiScanFileSchema = z.object({
  filePath: z.string().min(1),
  content: z.string(),
  project: z.string().min(1).optional(),
  repository: z.string().min(1).optional(),
  changedLines: z.array(z.number().int().positive()).optional(),
});

const AiScanRequestSchema = z.object({
  scope: z.enum(["repository", "project"]).optional(),
  project: z.string().min(1).optional(),
  repository: z.string().optional(),
  teamId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  repositoryId: z.string().nullable().optional(),
  profileId: z.string().nullable().optional(),
  patternIds: z.array(z.string().min(1)).optional(),
  domains: z
    .array(
      z.enum([
        "injection_access",
        "auth_access_control",
        "crypto_secrets_fips",
        "ssrf_deserialization_xss",
        "supply_chain_iac_cves",
      ]),
    )
    .optional(),
  minConfidence: z.number().min(0).max(1).optional(),
  enableGlobalAdvisoryLookup: z.boolean().optional(),
  format: z.enum(["json", "sarif", "both"]).default("both"),
  files: z.array(AiScanFileSchema).optional(),
});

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

/**
 * POST /api/sast/ai-scan
 * Executa varredura SAST com IA local (6 GB RAM) aceitando `files[]` explícitos
 * ou escopo organizacional (`Tenant > Team > Project > Repository`) na tela de Scans.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  const tenantId = getAuthTenantObjectId(auth, req.headers.get("x-tenant-id"));
  if (!tenantId) {
    return NextResponse.json({ error: "tenantId é obrigatório" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Payload JSON inválido" }, { status: 400 });
  }

  const parsed = AiScanRequestSchema.safeParse(body);
  if (!parsed.success) {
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

  // Modo direto por payload `files[]` (preserva contrato original da API)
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

  // Modo Scans UI: resolve Tenant > Team > Project > Repository e persiste Scan
  await connectToDatabase();
  const tenant = await Tenant.findById(tenantId).lean();
  if (!tenant?.azureSettings?.instanceUrl || !tenant.azureSettings.pat) {
    return NextResponse.json(
      { error: "Configurações do Azure DevOps não encontradas para este Tenant." },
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
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Escopo organizacional inválido." },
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
              .map((p) => (p as any).promptDomain as AiSastDomain | undefined)
              .filter((d): d is AiSastDomain => Boolean(d)),
          ),
        );
  const activeDomains: AiSastDomain[] =
    domainsToRun.length > 0
      ? domainsToRun
      : [
          "injection_access",
          "auth_access_control",
          "crypto_secrets_fips",
          "ssrf_deserialization_xss",
          "supply_chain_iac_cves",
        ];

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
      : resolvedScope.teamProjectNames && resolvedScope.teamProjectNames.length > 0
        ? resolvedScope.teamProjectNames
        : undefined;
    const scopeRepo = resolvedScope.repositoryName ?? undefined;

    const candidateMap = new Map<string, { project: string; repository: string; path: string; branch: string }>();
    for (const dom of activeDomains) {
      if (candidateMap.size >= 15) break;
      const res = await executeSearch(
        AI_DOMAIN_SEARCH_TERMS[dom],
        settings as any,
        ignoreTls,
        tenantId,
        scopeProjects || scopeRepo
          ? { projects: scopeProjects, repository: scopeRepo }
          : undefined,
      ).catch(() => ({ results: [] as any[] }));

      for (const item of res.results || []) {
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
    const authHeader = `Basic ${Buffer.from(`${settings.username || ""}:${settings.pat || ""}`).toString("base64")}`;
    const fetchedFiles = await Promise.all(
      Array.from(candidateMap.values()).map(async (item) => {
        const itemUrl = `${collectionBase}/${encodeURIComponent(item.project)}/_apis/git/repositories/${encodeURIComponent(item.repository)}/items?path=${encodeURIComponent(item.path)}&versionDescriptor.versionType=branch&versionDescriptor.version=${encodeURIComponent(item.branch)}&includeContent=true&api-version=7.1`;
        try {
          const content = await fetchAzureFileText(itemUrl, authHeader, ignoreTls);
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
    const sourceFiles = fetchedFiles.filter(
      (f): f is AiSastSourceFile => Boolean(f && f.content),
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
    const obsDocs: any[] = [];
    const riskFindings: RiskFinding[] = [];
    const patternResults = aiPatterns.map((p) => {
      const dom = (p as any).promptDomain as AiSastDomain | undefined;
      const matched = analysis.findings.filter((f) => !dom || f.domain === dom);
      const safeQuery =
        (typeof p.queryPattern === "string" && p.queryPattern.trim()) ||
        (typeof (p as any).preFilterRegex === "string" &&
          (p as any).preFilterRegex.trim()) ||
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
    });
  } catch (err: any) {
    const errMsg = err?.message || String(err);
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
    }).catch(() => {});
    return NextResponse.json({ error: errMsg }, { status: 500 });
  }
}
