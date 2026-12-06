// app/api/scans/route.ts
// Endpoint unificado de Scan (SAST, DAST, SCA, Container).
// Permite escolher o tipo de scan e a origem (ferramenta) ao iniciar.
// Suporta re-run de scans anteriores e perfis de scan.

import { type NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { Scan } from "@/models/Scan";
import { Repository } from "@/models/Repository";
import { Observation } from "@/models/Observation";
import { requireSession } from "@/lib/api-auth";
import { toObjectId } from "@/lib/mongo-id";
import { ScanOrchestrator } from "@/lib/scanner/scan-orchestrator";
import type { ScannerType, ScannerOrigin } from "@/lib/scanner/scanner-interface";
import { attachScanTargets } from "@/lib/scan-context";

export const dynamic = "force-dynamic";

/**
 * GET /api/scans
 * Lista o histórico de scans do tenant, podendo filtrar por tipo e/ou origem.
 */
export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  await connectToDatabase();

  const { searchParams } = new URL(req.url);
  const tenantId = toObjectId(auth.user.tenantId);
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  const type = searchParams.get("type") as ScannerType | null;
  const origin = searchParams.get("origin") as ScannerOrigin | null;
  const statusParam = searchParams.get("status");
  const checkActive = searchParams.get("active") === "true";
  const isAll = searchParams.get("all") === "true";
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
  const limit = Math.max(1, parseInt(searchParams.get("limit") || "20", 10));
  const sortField = searchParams.get("sort") || "scanDate";
  const sortOrder = searchParams.get("order") === "asc" ? 1 : -1;

  if (checkActive) {
    const activeCount = await Scan.countDocuments({
      tenantId,
      ...(type ? { type } : {}),
      status: { $in: ["pending", "running"] },
    });
    return NextResponse.json({ hasActive: activeCount > 0 });
  }

  const match: Record<string, unknown> = { tenantId };
  if (type) match.type = type;
  if (origin) match.origin = origin;
  if (statusParam) match.status = statusParam;

  try {
    let query = Scan.find(match).sort({ [sortField]: sortOrder });

    if (!isAll) {
      query = query.skip((page - 1) * limit).limit(limit);
    }

    const [data, total, activeScans, validRepos, allDastScans, orphanDastObsCount] =
      await Promise.all([
        query.lean(),
        Scan.countDocuments(match),
        Scan.find({
          tenantId,
          ...(type ? { type } : {}),
          status: { $in: ["pending", "running"] },
        })
          .sort({ scanDate: -1 })
          .select(
            "_id scanId type origin status targetUrl profileName teamId teamName projectId projectName repositoryId repositoryName scanDate progress",
          )
          .limit(10)
          .lean(),
        Repository.find({ tenantId }).select("_id").lean(),
        Scan.find({ tenantId, type: "dast" })
          .select("_id repositoryId projectId repositoryName projectName")
          .lean(),
        Observation.countDocuments({
          tenantId,
          repository: { $in: ["DAST Scan", "Repositório não vinculado"] },
        }),
      ]);

    const validRepoIds = new Set(validRepos.map((r) => String(r._id)));
    const inconsistentDastScanCount = allDastScans.filter(
      (s) =>
        !s.repositoryId ||
        !s.projectId ||
        !s.repositoryName ||
        !s.projectName ||
        !validRepoIds.has(String(s.repositoryId)),
    ).length;

    await Promise.all([
      attachScanTargets(tenantId, data),
      attachScanTargets(tenantId, activeScans),
    ]);

    return NextResponse.json({
      data,
      total,
      page,
      limit,
      totalPages: isAll ? 1 : Math.ceil(total / limit),
      hasActive: activeScans.length > 0,
      activeScans,
      inconsistentDastCount: inconsistentDastScanCount + (orphanDastObsCount > 0 ? 1 : 0),
      inconsistentDastScanCount,
      orphanDastObservationCount: orphanDastObsCount,
    });
  } catch (error: any) {
    console.error("Erro ao listar scans:", error);
    return NextResponse.json(
      { error: "Erro interno ao listar scans" },
      { status: 500 },
    );
  }
}

/**
 * POST /api/scans
 * Executa um novo scan.
 *
 * Body:
 * {
 *   type: "sast" | "dast" | "sca" | "container",
 *   origin: "azure-search-code" | "sonarqube" | "trivy" | "dependency-track" | "snyk" | "zap",
 *   patternIds?: string[],
 *   rerunOfScanId?: string | null,
 *   mode?: "full" | "failed",
 *   profileId?: string | null,
 *   targetUrl?: string,
 *   settings?: { instanceUrl?, token?, username?, ignoreTls?, [key: string]: unknown }
 * }
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if (auth.ok === false) return auth.response;

  await connectToDatabase();

  const tenantId = auth.user.tenantId;
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant inválido." }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));

  const type = body?.type as ScannerType | undefined;
  const origin = body?.origin as ScannerOrigin | undefined;

  if (!type || !origin) {
    return NextResponse.json(
      { error: "Campos `type` e `origin` são obrigatórios." },
      { status: 400 },
    );
  }

  const { getScannerByOrigin } = await import("@/lib/scanner/scanner-registry");
  const scanner = getScannerByOrigin(origin);
  if (!scanner) {
    return NextResponse.json(
      { error: `Scanner não disponível para origem: ${origin}` },
      { status: 400 },
    );
  }

  const settings = body?.settings ?? {};
  const tenantSettings = await resolveTenantSettings(tenantId, origin);
  const mergedSettings = { ...tenantSettings, ...settings };

  try {
    const orchestrator = new ScanOrchestrator({
      tenantId,
      type,
      origin,
      settings: mergedSettings,
      patternIds: body?.patternIds,
      rerunOfScanId: body?.rerunOfScanId ?? null,
      mode: body?.mode,
      profileId: body?.profileId ?? null,
      targetUrl: body?.targetUrl,
    });

    const result = await orchestrator.run();

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error: any) {
    console.error("Erro ao executar scan:", error);
    return NextResponse.json(
      { error: `Falha ao executar scan: ${error.message}` },
      { status: 500 },
    );
  }
}

/**
 * Resolve as configurações do tenant para a origem informada.
 */
async function resolveTenantSettings(
  tenantId: string,
  origin: ScannerOrigin,
): Promise<Record<string, unknown>> {
  const { Tenant } = await import("@/models/Tenant");
  const tenantObjectId = toObjectId(tenantId);
  if (!tenantObjectId) return {};

  const tenant = await Tenant.findById(tenantObjectId).lean();
  if (!tenant) return {};

  const azureSettings = (tenant as any).azureSettings;
  if (!azureSettings) return {};

  switch (origin) {
    case "azure-search-code":
      return {
        instanceUrl: azureSettings.instanceUrl,
        token: azureSettings.pat,
        username: azureSettings.username,
        ignoreTls: azureSettings.ignoreTlsErrors,
      };
    case "sonarqube":
    case "trivy":
    case "dependency-track":
    case "snyk":
    case "zap":
      return {};
    default:
      return {};
  }
}